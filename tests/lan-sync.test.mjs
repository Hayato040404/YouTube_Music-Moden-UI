import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  createLanServer,
  listLanUrls,
  DEFAULT_PORT,
  ALLOWED_COMMANDS,
} from '../scripts/lan-server.mjs';
import {
  createLanSyncHub,
  normalizeLanPort,
  sanitizeLanCommandValue,
  ALLOWED_LAN_COMMANDS,
  DEFAULT_LAN_PORT,
  LAN_SYNC_ENABLED_KEY,
  LAN_SYNC_PORT_KEY,
} from '../src/js/module/bg-lan-sync.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

class MockWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.sent = [];
    this.listeners = new Map();
    this.closed = false;
    MockWebSocket.instances.push(this);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  emit(type, event = {}) {
    for (const fn of this.listeners.get(type) || []) fn(event);
  }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() {
    this.closed = true;
    this.emit('close', {});
  }
}

const connectWs = (url) => new Promise((resolve, reject) => {
  const ws = new WebSocket(url);
  const messages = [];
  const waiters = [];
  const consume = (msg) => {
    for (let i = 0; i < waiters.length; i++) {
      if (waiters[i].predicate(msg)) {
        const w = waiters.splice(i, 1)[0];
        clearTimeout(w.timer);
        w.resolve(msg);
        return true;
      }
    }
    return false;
  };
  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(String(ev.data)); } catch { return; }
    messages.push(msg);
    consume(msg);
  });
  ws.addEventListener('open', () => {
    resolve({
      ws,
      messages,
      send: (obj) => ws.send(JSON.stringify(obj)),
      waitFor: (predicate, ms = 2500) => {
        const found = messages.find(predicate);
        if (found) return Promise.resolve(found);
        return new Promise((res, rej) => {
          const timer = setTimeout(() => {
            const idx = waiters.findIndex((w) => w.timer === timer);
            if (idx >= 0) waiters.splice(idx, 1);
            rej(new Error(`timed out waiting for WS message; got ${JSON.stringify(messages)}`));
          }, ms);
          waiters.push({ predicate, resolve: res, timer });
        });
      },
      close: () => new Promise((res) => {
        if (ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) { res(); return; }
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          res();
        };
        const timer = setTimeout(finish, 300);
        timer.unref?.();
        ws.addEventListener('close', finish, { once: true });
        try { ws.close(); } catch { finish(); }
      }),
    });
  });
  ws.addEventListener('error', () => reject(new Error('WebSocket connection failed')));
});

test('LAN サーバー: /health とリモート UI の静的ファイルを配る', async () => {
  const server = createLanServer({ port: 0, host: '127.0.0.1', quiet: true });
  try {
    const { port, urls } = await server.ready;
    assert.ok(port > 0);
    assert.ok(Array.isArray(urls) && urls.length >= 1);
    assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status, 200);
    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.app, 'ytm-immersion-lan');
    assert.equal(health.extensionOnline, false);
    assert.equal(health.remotes, 0);
    const html = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(html.status, 200);
    const htmlText = await html.text();
    assert.match(htmlText, /YTM Immersion/);
    assert.match(htmlText, /remote\.js/);
    for (const file of ['/remote.css', '/remote.js']) {
      const res = await fetch(`http://127.0.0.1:${port}${file}`);
      assert.equal(res.status, 200, file);
      assert.ok((await res.text()).length > 100, file);
    }
    assert.equal((await fetch(`http://127.0.0.1:${port}/nope`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/../manifest.json`)).status, 404);
  } finally {
    await server.close();
  }
});

test('LAN サーバー: 拡張の状態をリモートへ配り、操作を検証して転送する', async (t) => {
  if (typeof WebSocket !== 'function') { t.skip('global WebSocket unavailable'); return; }
  const server = createLanServer({ port: 0, host: '127.0.0.1', quiet: true });
  let ext;
  let remote;
  try {
    const { port } = await server.ready;
    const base = `ws://127.0.0.1:${port}/ws`;
    ext = await connectWs(`${base}?role=extension`);
    await ext.waitFor((m) => m.type === 'hello' && m.role === 'extension');
    await ext.waitFor((m) => m.type === 'request_state');

    remote = await connectWs(`${base}?role=remote`);
    await remote.waitFor((m) => m.type === 'hello' && m.role === 'remote');
    await remote.waitFor((m) => m.type === 'presence');

    const state = {
      track: { id: 'abc', title: 'Test Song', artist: 'Artist', album: 'Album' },
      isPlaying: true,
      positionSec: 12,
      durationSec: 200,
      lyrics: { synced: true, lines: [{ t: 0, text: 'line one' }] },
    };
    ext.send({ type: 'state', state });
    const received = await remote.waitFor((m) => m.type === 'state');
    assert.equal(received.state.track.title, 'Test Song');
    assert.equal(server.state.track.title, 'Test Song');

    remote.send({ type: 'command', command: 'next' });
    const cmd = await ext.waitFor((m) => m.type === 'command');
    assert.deepEqual(cmd, { type: 'command', command: 'next' });
    await remote.waitFor((m) => m.type === 'command-result' && m.ok === true && m.command === 'next');

    remote.send({ type: 'command', command: 'seek', value: 999999 });
    const seek = await ext.waitFor((m) => m.type === 'command' && m.command === 'seek');
    assert.equal(seek.value, 86400);
    remote.send({ type: 'command', command: 'volume', value: -2 });
    const vol = await ext.waitFor((m) => m.type === 'command' && m.command === 'volume');
    assert.equal(vol.value, 0);

    remote.send({ type: 'command', command: 'evil' });
    const bad = await remote.waitFor((m) => m.type === 'command-result' && m.ok === false);
    assert.equal(bad.error, 'invalid_command');

    const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
    assert.equal(health.extensionOnline, true);
    assert.equal(health.remotes, 1);
    assert.equal(health.hasState, true);

    // 拡張が切れたら、状態を要求しても hello を返し続けず snapshot を一度だけ返す
    await ext.close();
    await remote.waitFor((m) => m.type === 'presence' && m.extensionOnline === false);
    remote.messages.length = 0;
    remote.send({ type: 'request_state' });
    const snap = await remote.waitFor((m) => m.type === 'snapshot');
    assert.equal(snap.extensionOnline, false);
    assert.equal(snap.state.track.title, 'Test Song');
    await tick(80);
    assert.equal(remote.messages.filter((m) => m.type === 'snapshot').length, 1);

    remote.send({ type: 'command', command: 'next' });
    const offline = await remote.waitFor((m) => m.type === 'command-result' && m.ok === false);
    assert.equal(offline.error, 'extension_offline');
  } finally {
    if (ext) await ext.close();
    if (remote) await remote.close();
    await server.close();
  }
});

test('LAN URL 一覧とコマンド許可リスト', () => {
  assert.equal(DEFAULT_PORT, 17890);
  assert.deepEqual(listLanUrls(17890, '127.0.0.1'), ['http://localhost:17890/']);
  const urls = listLanUrls(17890, '0.0.0.0');
  assert.ok(urls.includes('http://localhost:17890/'));
  for (const command of ['next', 'prev', 'toggle', 'play', 'pause', 'seek', 'volume', 'mute', 'shuffle']) {
    assert.ok(ALLOWED_COMMANDS.has(command), command);
    assert.ok(ALLOWED_LAN_COMMANDS.includes(command), command);
  }
});

test('background LAN ハブ: 設定・接続・状態送信・操作転送・切断', async () => {
  MockWebSocket.instances = [];
  const settings = {
    [LAN_SYNC_ENABLED_KEY]: false,
    [LAN_SYNC_PORT_KEY]: 17890,
  };
  const sentToTabs = [];
  const api = {
    runtime: { lastError: undefined },
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          for (const key of keys) if (key in settings) out[key] = settings[key];
          cb(out);
        },
      },
    },
    tabs: {
      query(_info, cb) { cb([{ id: 7, active: true, url: 'https://music.youtube.com/watch?v=x' }]); },
      sendMessage(tabId, message, cb) {
        sentToTabs.push({ tabId, message });
        cb?.({ ok: true });
      },
    },
  };
  let healthData = {
    ok: true,
    urls: ['http://192.168.1.5:18000/'],
    remotes: 2,
  };
  const hub = createLanSyncHub({
    api,
    WebSocketImpl: MockWebSocket,
    fetchFn: async () => ({ ok: true, json: async () => healthData }),
    logger: { debug() {} },
    healthTimeoutMs: 200,
  });
  try {
    assert.equal(DEFAULT_LAN_PORT, 17890);
    assert.equal(normalizeLanPort(80), 17890);
    assert.equal(normalizeLanPort(18000), 18000);
    assert.equal(sanitizeLanCommandValue('seek', -5), 0);
    assert.equal(sanitizeLanCommandValue('seek', 1e9), 86400);
    assert.equal(sanitizeLanCommandValue('volume', 3), 1);
    assert.equal(sanitizeLanCommandValue('mute', true), true);
    assert.equal(sanitizeLanCommandValue('mute', 'yes'), undefined);
    assert.equal(sanitizeLanCommandValue('next', 1), undefined);

    await hub.restore();
    assert.equal(hub.enabled, false);
    assert.equal(MockWebSocket.instances.length, 0);

    settings[LAN_SYNC_ENABLED_KEY] = true;
    settings[LAN_SYNC_PORT_KEY] = 18000;
    hub.handleStorageChange({
      [LAN_SYNC_ENABLED_KEY]: { newValue: true },
      [LAN_SYNC_PORT_KEY]: { newValue: 18000 },
    }, 'local');
    assert.equal(MockWebSocket.instances.length, 1);
    const ws = MockWebSocket.instances[0];
    assert.match(ws.url, /^ws:\/\/127\.0\.0\.1:18000\/ws\?role=extension$/);

    ws.emit('open');
    await tick();
    // 接続時にタブへ最新状態を要求する
    assert.ok(sentToTabs.some((e) => e.tabId === 7 && e.message.type === 'LAN_SYNC_REQUEST_STATE'));

    const state = { track: { title: 'Song' }, isPlaying: true, positionSec: 5 };
    assert.equal(hub.publishState(state, 7), true);
    assert.deepEqual(ws.sent.at(-1), { type: 'state', state });
    assert.equal(hub.lastState.track.title, 'Song');

    // サーバーからの ping に pong を返す
    ws.emit('message', { data: JSON.stringify({ type: 'ping', t: 1 }) });
    assert.equal(ws.sent.at(-1).type, 'pong');

    // command は所有者タブへ転送
    ws.emit('message', { data: JSON.stringify({ type: 'command', command: 'seek', value: 42 }) });
    await tick();
    const forwarded = sentToTabs.at(-1);
    assert.equal(forwarded.tabId, 7);
    assert.deepEqual(forwarded.message, { type: 'LAN_SYNC_COMMAND', command: 'seek', value: 42 });

    ws.emit('message', { data: JSON.stringify({ type: 'command', command: 'evil' }) });
    ws.emit('message', { data: JSON.stringify({ type: 'command', command: 'volume', value: 2 }) });
    await tick();
    assert.deepEqual(sentToTabs.at(-1).message, { type: 'LAN_SYNC_COMMAND', command: 'volume', value: 1 });

    const status = await hub.getStatus();
    assert.equal(status.enabled, true);
    assert.equal(status.port, 18000);
    assert.equal(status.connected, true);
    assert.equal(status.serverRunning, true);
    assert.deepEqual(status.urls, ['http://192.168.1.5:18000/']);
    assert.equal(status.remotes, 2);

    // ポート変更で張り直す
    hub.handleStorageChange({ [LAN_SYNC_PORT_KEY]: { newValue: 18100 } }, 'local');
    assert.equal(ws.closed, true);
    assert.equal(MockWebSocket.instances.length, 2);
    assert.match(MockWebSocket.instances[1].url, /:18100\//);

    hub.removeTab(7);
    hub.handleStorageChange({ [LAN_SYNC_ENABLED_KEY]: { newValue: false } }, 'local');
    assert.equal(hub.enabled, false);
    assert.equal(MockWebSocket.instances[1].closed, true);
    assert.equal(hub.lastState, null);
  } finally {
    hub.dispose();
  }
});

test('background LAN ハブ: nudge / hello から取得したサーバーURLをstatusへ反映 / fetch失敗時でもWS接続ならonline', async () => {
  MockWebSocket.instances = [];
  const settings = {
    [LAN_SYNC_ENABLED_KEY]: false,
    [LAN_SYNC_PORT_KEY]: 17890,
  };
  const sentToTabs = [];
  const api = {
    runtime: { lastError: undefined },
    storage: {
      local: {
        get(keys, cb) {
          const out = {};
          for (const key of keys) if (key in settings) out[key] = settings[key];
          cb(out);
        },
      },
    },
    tabs: {
      query(_info, cb) { cb([{ id: 7, active: true, url: 'https://music.youtube.com/watch?v=x' }]); },
      sendMessage(tabId, message, cb) { sentToTabs.push({ tabId, message }); cb?.({ ok: true }); },
    },
  };

  // fetch は全て失敗（ブラウザがループバックをブロックした想定）
  const failingFetchFn = async () => { throw new Error('net::ERR_BLOCKED_BY_CLIENT'); };

  // WS hello に urls を含む
  const hub = createLanSyncHub({
    api,
    WebSocketImpl: MockWebSocket,
    fetchFn: failingFetchFn,
    logger: { debug() {} },
    healthTimeoutMs: 100,
  });
  try {
    // 無効の時は nudge でもソケットを開かない
    hub.nudge();
    assert.equal(MockWebSocket.instances.length, 0);

    settings[LAN_SYNC_ENABLED_KEY] = true;
    settings[LAN_SYNC_PORT_KEY] = 18000;
    hub.handleStorageChange({
      [LAN_SYNC_ENABLED_KEY]: { newValue: true },
      [LAN_SYNC_PORT_KEY]: { newValue: 18000 },
    }, 'local');
    assert.equal(MockWebSocket.instances.length, 1);

    const ws = MockWebSocket.instances[0];
    // open -> hello はサーバーからの実際の流れ
    ws.emit('open');
    await tick();
    // hello を受信：サーバー側から urls を貰った扱い
    ws.emit('message', { data: JSON.stringify({
      type: 'hello',
      role: 'extension',
      port: 18000,
      urls: ['http://127.0.0.1:18000/', 'http://localhost:18000/'],
      serverTime: Date.now(),
    }) });

    const status = await hub.getStatus();
    assert.equal(status.enabled, true);
    assert.equal(status.connected, true);
    assert.equal(status.wsConnected, true);
    // fetch は失敗しているが WS 接続済みなので serverRunning は true
    assert.equal(status.serverRunning, true);
    assert.deepEqual(status.urls, ['http://127.0.0.1:18000/', 'http://localhost:18000/']);
    // fetch 失敗は lastError/fetchError に記録
    assert.ok(status.fetchError);

    // nudge は既に接続済みなら再接続しない
    const beforeInstances = MockWebSocket.instances.length;
    hub.nudge();
    assert.equal(MockWebSocket.instances.length, beforeInstances);
  } finally {
    hub.dispose();
  }
});

test('LAN サーバー: フォントルートは woff2 を配信する', async () => {
  const server = createLanServer({ port: 0, host: '127.0.0.1', quiet: true });
  try {
    const { port } = await server.ready;
    const fonts = [
      '/fonts/sf-pro-display-regular.woff2',
      '/fonts/sf-pro-display-bold.woff2',
      '/fonts/dm-sans-latin.woff2',
      '/fonts/InterVariable.woff2',
      '/fonts/PretendardVariable.woff2',
    ];
    for (const file of fonts) {
      const res = await fetch(`http://127.0.0.1:${port}${file}`);
      assert.equal(res.status, 200, file);
      assert.equal(res.headers.get('content-type'), 'font/woff2', file);
      const body = await res.arrayBuffer();
      assert.ok(body.byteLength > 1000, `${file} body too small`);
    }
    // 存在しないパスは 404
    assert.equal((await fetch(`http://127.0.0.1:${port}/fonts/nope.woff2`)).status, 404);
  } finally {
    await server.close();
  }
});

test('リモートUI: 拡張と同じApple Music風DOM構造とID/クラスが存在する', () => {
  const html = read('src/lan/remote.html');
  const css = read('src/lan/remote.css');
  const remote = read('src/lan/remote.js');

  for (const id of [
    'ytm-custom-bg', 'ytm-fluid-bg', 'ytm-custom-wrapper', 'ytm-custom-left-col',
    'ytm-artwork-container', 'art-glow', 'art', 'ytm-custom-title', 'ytm-custom-artist',
    'ytm-custom-album', 'my-lyrics-container', 'lyrics-list', 'lyrics-empty',
    'scrubber', 'progress', 'progress-fill', 'time-current', 'time-remaining',
    'btn-shuffle', 'btn-prev', 'btn-toggle', 'btn-next', 'btn-mute',
    'icon-play', 'icon-pause', 'volume-wrap', 'volume',
    'btn-fullscreen', 'btn-translate',
    'sync-status', 'sync-label', 'offline-banner', 'offline-text', 'toast',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `html: ${id}`);
  }
  for (const cls of [
    'ytm-artwork-glow', 'ytm-artwork-main', 'bc-scrubber', 'bc-scrubber-hit',
    'bc-scrubber-track', 'bc-scrubber-fill', 'bc-transport', 'bc-transport-toggle',
    'bc-transport-skip', 'bc-transport-play', 'bc-corner', 'bc-corner-btn',
    'bc-volume-slider', 'bc-lyrics-empty', 'bc-lyrics-empty-title', 'bc-toast',
    'bc-lan-status', 'bc-lan-dot', 'lan-offline', 'bc-wave',
  ]) {
    assert.ok(html.includes(`class="${cls}`) || html.includes(`class="${cls}`) || css.includes(`.${cls}`), `css/html: ${cls}`);
  }
  // テキストは必ず textContent 経由（innerHTML は使わない）
  assert.doesNotMatch(remote, /\.innerHTML\s*=/);
  // WS スナップショット処理を保持し、hello -> request_state ループを作らない
  assert.match(remote, /msg\.type === 'snapshot'/);
  assert.doesNotMatch(remote, /msg\.type === 'hello'[\s\S]{0,300}request_state/);
});

test('コンテンツ側 LAN 同期: 累積 duration を補正した状態と操作', async () => {
  const source = read('src/js/module/lan-sync.js');
  let runtimeListener = null;
  let sent = [];
  const video = {
    paused: false,
    ended: false,
    currentTime: 210,
    duration: 420,
    volume: 0.5,
    muted: false,
    playbackRate: 1,
    plays: 0,
    pauses: 0,
    async play() { this.paused = false; this.plays += 1; },
    pause() { this.paused = true; this.pauses += 1; },
  };
  const controlsCalls = [];
  const controls = {
    next: () => controlsCalls.push('next'),
    prev: () => controlsCalls.push('prev'),
    shuffle: () => controlsCalls.push('shuffle'),
    toggleMute: () => { video.muted = !video.muted; controlsCalls.push('mute'); },
    setVolumeLevel: (v) => controlsCalls.push(`volume:${v}`),
  };
  const context = {
    console,
    setTimeout,
    clearTimeout,
    // コンテンツ側は有効時に 1 秒間隔のタイマーを回す。テストのプロセスを
    // 生かしたままにしないよう unref する。
    setInterval: (fn, ms) => {
      const id = setInterval(fn, ms);
      id.unref?.();
      return id;
    },
    clearInterval,
    MutationObserver: class { observe() {} disconnect() {} },
    KeyboardEvent: class { constructor(type, init) { this.type = type; this.init = init; } },
    document: {
      body: { dispatchEvent() {} },
      documentElement: { dispatchEvent() {} },
      readyState: 'complete',
      querySelector(sel) { return sel === 'video' ? video : null; },
      querySelectorAll() { return []; },
      addEventListener() {},
    },
    chrome: {
      runtime: {
        lastError: undefined,
        sendMessage(msg, cb) { sent.push(msg); cb?.({ ok: true }); },
        onMessage: { addListener(fn) { runtimeListener = fn; } },
      },
      storage: {
        local: {
          get(_keys, cb) { cb({ ytm_lan_sync_enabled: true, ytm_lan_sync_port: 17890 }); },
        },
        onChanged: { addListener() {} },
      },
    },
    getMetadata: () => ({ title: '曲名', artist: '歌手', album: 'アルバム', src: 'https://example.com/a.jpg' }),
    getCurrentVideoId: () => 'vid12345678',
    getCurrentPlaybackSeconds: () => Math.max(0, video.currentTime - effectiveOffset()),
    getCurrentPlaybackDuration: () => Math.max(0, video.duration - effectiveOffset()),
    effectivePlaybackOffset: () => effectiveOffset(),
    lyricsData: [
      { time: 10, text: '一行目', translation: 'first line', duetSide: 'left' },
      { time: 20, text: '二行目', rawLine: '二行目' },
    ],
    config: { syncOffset: 250 },
    PlayerBar: { controls },
  };
  function effectiveOffset() { return 180; }
  vm.createContext(context);
  vm.runInContext(source, context, { filename: 'lan-sync.js' });
  await tick(10);
  const sync = context.YTMImmersionLanSync;
  assert.ok(sync, 'global API exposed');
  assert.equal(sync.enabled, true);

  const state = sync.buildState();
  assert.equal(state.track.title, '曲名');
  assert.equal(state.track.id, 'vid12345678');
  assert.equal(state.artwork, 'https://example.com/a.jpg');
  assert.equal(state.isPlaying, true);
  // 連続再生の累積 duration(420) から曲頭 180 を引いた 240 秒
  assert.equal(state.positionSec, 30);
  assert.equal(state.durationSec, 240);
  assert.equal(state.syncOffsetMs, 250);
  assert.equal(state.lyrics.synced, true);
  assert.deepEqual(JSON.parse(JSON.stringify(state.lyrics.lines)), [
    { text: '一行目', t: 10, tr: 'first line', side: 'left' },
    { text: '二行目', t: 20 },
  ]);

  assert.equal(await sync.executeCommand({ command: 'seek', value: 12 }), true);
  assert.equal(video.currentTime, 192);
  assert.equal(await sync.executeCommand({ command: 'seek', value: 9999 }), true);
  assert.equal(video.currentTime, 420); // 曲内 240 + offset 180
  assert.equal(await sync.executeCommand({ command: 'volume', value: 0.3 }), true);
  assert.ok(controlsCalls.includes('volume:0.3'));
  assert.equal(await sync.executeCommand({ command: 'mute', value: true }), true);
  assert.equal(video.muted, true);
  assert.equal(await sync.executeCommand({ command: 'next' }), true);
  assert.ok(controlsCalls.includes('next'));
  assert.equal(await sync.executeCommand({ command: 'unknown' }), false);

  assert.equal(typeof runtimeListener, 'function');
  runtimeListener({ type: 'LAN_SYNC_REQUEST_STATE' }, {}, () => {});
  assert.ok(sent.some((m) => m.type === 'LAN_SYNC_STATE' && m.payload.track.title === '曲名'));
});

test('LAN 同期の組み込み: manifest / background / 設定 / ドキュメント', () => {
  const manifest = JSON.parse(read('manifest.json'));
  const hosts = manifest.host_permissions || [];
  assert.ok(hosts.includes('http://127.0.0.1/*'));
  assert.ok(hosts.includes('http://localhost/*'));
  const scripts = manifest.content_scripts[0].js;
  const lanIdx = scripts.indexOf('src/js/module/lan-sync.js');
  assert.ok(lanIdx > scripts.indexOf('src/js/module/lyrics-ui.js'));
  assert.ok(lanIdx > scripts.indexOf('src/js/module/now-playing.js'));
  assert.ok(lanIdx < scripts.indexOf('src/js/content.js'));

  const background = read('src/js/background.js');
  assert.match(background, /createLanSyncHub/);
  assert.match(background, /req\.type === 'LAN_SYNC_STATE'/);
  assert.match(background, /req\.type === 'LAN_SYNC_GET_STATUS'/);
  assert.match(background, /lanSyncHub\.handleStorageChange/);
  assert.match(background, /lanSyncHub\.removeTab/);

  const namespace = read('src/js/module/namespace.js');
  assert.match(namespace, /lanSyncEnabled:\s*false/);
  assert.match(namespace, /lanSyncPort:\s*17890/);
  for (const key of ['settings_sec_lan', 'settings_lan_enabled', 'settings_lan_status_no_server', 'settings_lan_setup_cmd_value']) {
    const count = (namespace.match(new RegExp(`${key}:`, 'g')) || []).length;
    assert.ok(count >= 4, `${key} should exist in all 4 languages (got ${count})`);
  }

  const ui = read('src/js/module/lyrics-ui.js');
  for (const id of ['lan-sync-enabled-toggle', 'lan-sync-port-input', 'lan-sync-status', 'lan-sync-urls', 'lan-sync-status-btn']) {
    assert.ok(ui.includes(id), id);
  }
  assert.match(ui, /ytm_lan_sync_enabled/);
  assert.match(ui, /ytm_lan_sync_port/);
  assert.match(ui, /LAN_SYNC_GET_STATUS/);

  const server = read('scripts/lan-server.mjs');
  assert.match(server, /258EAFA5-E914-47DA-95CA-C5AB0DC85B11/);
  assert.match(server, /type: 'snapshot'/);
  const remote = read('src/lan/remote.js');
  assert.match(remote, /msg\.type === 'snapshot'/);
  assert.doesNotMatch(remote, /msg\.type === 'hello'[\s\S]{0,300}request_state/);
});
