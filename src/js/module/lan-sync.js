// LAN 同期のページ側(YouTube Music のタブ)。
//
// 設定で有効な時だけ、いま表示中の曲・歌詞・再生位置・音量を
// background へ送る(LAN_SYNC_STATE)。background は同梱の
// scripts/lan-server.mjs に WebSocket で繋がっていて、同じ LAN の端末が
// 開くリモート UI へ配る。リモートからの操作は LAN_SYNC_COMMAND で戻ってくる。
//
// 状態には歌詞の本文が入るので、無効の時は何も送らない(既定は無効)。
(() => {
  'use strict';

  const api = globalThis.chrome;
  if (!api || !api.runtime || typeof api.runtime.sendMessage !== 'function' || !api.storage?.local) return;

  const ENABLED_KEY = 'ytm_lan_sync_enabled';
  const PORT_KEY = 'ytm_lan_sync_port';
  const DEFAULT_PORT = 17890;
  const TICK_MS = 1000;
  const PAUSED_HEARTBEAT_MS = 15000;

  let enabled = false;
  let port = DEFAULT_PORT;
  let tickTimer = null;
  let flushTimer = null;
  let lastSentAt = 0;

  const normalizePort = (value) => {
    const n = Number(value);
    return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : DEFAULT_PORT;
  };

  const safeCall = (fn, fallback) => {
    try { return typeof fn === 'function' ? fn() : fallback; } catch { return fallback; }
  };

  const getVideo = () => document.querySelector('video');

  const isPlayingNow = (video = getVideo()) => !!(video && !video.paused && !video.ended);

  const getMetadataSafe = () => {
    try {
      if (typeof getMetadata === 'function') {
        const meta = getMetadata();
        if (meta && typeof meta === 'object') return meta;
      }
    } catch { /* ignore */ }
    return {};
  };

  const getVideoIdSafe = () => {
    try {
      if (typeof getCurrentVideoId === 'function') return getCurrentVideoId() || '';
    } catch { /* ignore */ }
    return '';
  };

  const getOffsetSafe = (video) => {
    try {
      if (typeof effectivePlaybackOffset === 'function') return Number(effectivePlaybackOffset(video)) || 0;
    } catch { /* ignore */ }
    return 0;
  };

  // 拡張機能が曲ごとに保存している歌詞の遅延(ms)。config.syncOffset がまだ
  // 今の曲へ戻っていない時でも、保存マップから直接読んで LAN 側へ届ける。
  const getSyncOffsetMsSafe = (videoId) => {
    try {
      if (typeof lyricOffsetsByTrack === 'object' && lyricOffsetsByTrack) {
        let key = '';
        try {
          if (typeof getLyricOffsetTrackKey === 'function') key = String(getLyricOffsetTrackKey() || '');
        } catch { /* ignore */ }
        if (key && Object.prototype.hasOwnProperty.call(lyricOffsetsByTrack, key)) {
          const saved = Number(lyricOffsetsByTrack[key]);
          if (Number.isFinite(saved) && saved !== 0) return saved;
        }
        if (videoId) {
          const videoKey = `video:${videoId}`;
          if (Object.prototype.hasOwnProperty.call(lyricOffsetsByTrack, videoKey)) {
            const saved = Number(lyricOffsetsByTrack[videoKey]);
            if (Number.isFinite(saved) && saved !== 0) return saved;
          }
        }
      }
    } catch { /* ignore */ }
    try {
      if (typeof config !== 'undefined' && config && Number.isFinite(Number(config.syncOffset))) {
        return Number(config.syncOffset);
      }
    } catch { /* ignore */ }
    return 0;
  };

  const getPositionSafe = (video) => {
    try {
      if (typeof getCurrentPlaybackSeconds === 'function') {
        const t = Number(getCurrentPlaybackSeconds());
        if (Number.isFinite(t)) return Math.max(0, t);
      }
    } catch { /* ignore */ }
    if (!video) return 0;
    const off = getOffsetSafe(video);
    return Math.max(0, (Number(video.currentTime) || 0) - off);
  };

  const getDurationSafe = (video) => {
    try {
      if (typeof getCurrentPlaybackDuration === 'function') {
        const d = Number(getCurrentPlaybackDuration());
        // 曲別 duration がまだ分からない時に累積した video.duration へ
        // 落ちると、バーや外部へ誤った長さを送ってしまう。
        return Number.isFinite(d) && d > 0 ? d : 0;
      }
    } catch { /* ignore */ }
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return 0;
    return video.duration;
  };

  // TTML は大きいので、曲・同期オフセット・元の歌詞が変わった時だけ作る。
  let ttmlCacheKey = '';
  let ttmlCacheValue = '';
  const MAX_TTML_CHARS = 400000;
  const buildTtml = (videoId, offsetMs) => {
    try {
      const builder = globalThis.YTMImmersionBuildLanTtml;
      if (typeof builder !== 'function') return '';
      let rawLen = 0;
      let rawHead = '';
      try {
        if (typeof lastRawLyricsText === 'string') {
          rawLen = lastRawLyricsText.length;
          rawHead = lastRawLyricsText.slice(0, 80);
        }
      } catch { /* ignore */ }
      const offset = Number(offsetMs) || 0;
      let count = 0;
      let edge = '';
      try {
        if (Array.isArray(lyricsData) && lyricsData.length) {
          count = lyricsData.length;
          edge = `${lyricsData[0]?.text || ''}|${lyricsData[count - 1]?.text || ''}|${lyricsData[0]?.time ?? ''}`;
        }
      } catch { /* ignore */ }
      const key = `${videoId}|${offset}|${count}|${edge}|${rawLen}|${rawHead}`;
      if (key === ttmlCacheKey) return ttmlCacheValue;
      const ttml = String(builder() || '');
      ttmlCacheKey = key;
      ttmlCacheValue = ttml.length > 0 && ttml.length <= MAX_TTML_CHARS ? ttml : '';
      return ttmlCacheValue;
    } catch {
      return '';
    }
  };

  const buildLyricsState = (videoId = '', syncOffsetMs = 0) => {
    const lines = [];
    let synced = false;
    let source = [];
    try {
      if (typeof lyricsData !== 'undefined' && Array.isArray(lyricsData)) source = lyricsData;
    } catch { /* ignore */ }
    for (const line of source) {
      if (!line || typeof line !== 'object') continue;
      const text = String(line.text ?? line.rawLine ?? '').trim();
      if (!text) continue;
      const item = { text: text.slice(0, 1000) };
      const rawT = line.time;
      const tNum = typeof rawT === 'number'
        ? rawT
        : (typeof rawT === 'string' && rawT.trim() !== '' ? Number(rawT) : NaN);
      if (Number.isFinite(tNum)) {
        item.t = tNum;
        synced = true;
      }
      const tr = line.translation;
      if (typeof tr === 'string' && tr.trim()) item.tr = tr.trim().slice(0, 1000);
      if (line.duetSide === 'left' || line.duetSide === 'right') item.side = line.duetSide;
      lines.push(item);
      if (lines.length >= 2000) break;
    }
    return { synced, lines, ttml: buildTtml(videoId, syncOffsetMs) };
  };

  const buildState = () => {
    const video = getVideo();
    const meta = getMetadataSafe();
    const videoId = String(getVideoIdSafe() || '');
    let artwork = typeof meta.src === 'string' ? meta.src : '';
    if (!/^https?:\/\//i.test(artwork) && videoId) {
      artwork = `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
    }
    const syncOffsetMs = getSyncOffsetMsSafe(videoId);
    const volume = video && Number.isFinite(video.volume) ? Math.max(0, Math.min(1, video.volume)) : 1;
    const playbackRate = video && Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1;
    return {
      track: {
        id: videoId,
        title: String(meta.title || '').trim().slice(0, 300),
        artist: String(meta.artist || '').trim().slice(0, 300),
        album: String(meta.album || '').trim().slice(0, 300),
      },
      artwork,
      isPlaying: isPlayingNow(video),
      positionSec: Math.round(getPositionSafe(video) * 1000) / 1000,
      durationSec: Math.round(getDurationSafe(video) * 1000) / 1000,
      volume,
      muted: !!(video && video.muted),
      playbackRate,
      syncOffsetMs,
      lyrics: buildLyricsState(videoId, syncOffsetMs),
      updatedAt: Date.now(),
    };
  };

  const sendRuntime = (message, callback) => {
    try {
      let done = false;
      const finish = (arg) => {
        if (done) return;
        done = true;
        try { void api.runtime.lastError; } catch { /* ignore */ }
        if (typeof callback === 'function') callback(arg);
      };
      const maybe = api.runtime.sendMessage(message, finish);
      if (maybe && typeof maybe.then === 'function') {
        maybe.then(finish, () => finish(undefined));
      }
    } catch { /* 拡張の再読み込み直後などは無視 */ }
  };

  const sendState = () => {
    if (!enabled) return false;
    const state = buildState();
    lastSentAt = Date.now();
    sendRuntime({ type: 'LAN_SYNC_STATE', payload: state });
    return true;
  };

  const scheduleSend = (delay = 0) => {
    if (!enabled) return;
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      sendState();
    }, delay);
  };

  const startTimer = () => {
    if (tickTimer) return;
    tickTimer = setInterval(() => {
      if (!enabled) return;
      const video = getVideo();
      if (isPlayingNow(video)) sendState();
      else if (Date.now() - lastSentAt >= PAUSED_HEARTBEAT_MS) sendState();
    }, TICK_MS);
  };

  const stopTimer = () => {
    if (tickTimer) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  const applyEnabled = (next) => {
    const was = enabled;
    enabled = next === true;
    if (enabled) {
      startTimer();
      if (!was) scheduleSend(0);
      else scheduleSend(0);
    } else {
      stopTimer();
    }
  };

  const pressKey = (key, code) => {
    const target = document.body || document.documentElement;
    if (!target) return;
    for (const type of ['keydown', 'keyup']) {
      try {
        target.dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true }));
      } catch { /* ignore */ }
    }
  };

  const getControls = () => {
    try {
      if (typeof PlayerBar !== 'undefined' && PlayerBar && PlayerBar.controls) return PlayerBar.controls;
    } catch { /* ignore */ }
    return null;
  };

  const executeCommand = async (msg) => {
    if (!msg || typeof msg !== 'object') return false;
    const command = msg.command;
    const value = msg.value;
    const video = getVideo();
    const controls = getControls();

    if (command === 'next') {
      if (typeof controls?.next === 'function') controls.next();
      else pressKey('j', 'KeyJ');
      return true;
    }
    if (command === 'prev') {
      if (typeof controls?.prev === 'function') controls.prev();
      else pressKey('k', 'KeyK');
      return true;
    }
    if (command === 'shuffle') {
      if (typeof controls?.shuffle === 'function') controls.shuffle();
      else pressKey('s', 'KeyS');
      return true;
    }
    if (command === 'toggle') {
      if (!video) return false;
      if (video.paused) {
        try { await video.play(); } catch { /* ignore */ }
      } else {
        try { video.pause(); } catch { /* ignore */ }
      }
      return true;
    }
    if (command === 'play') {
      if (!video) return false;
      if (video.paused) {
        try { await video.play(); } catch { /* ignore */ }
      }
      return true;
    }
    if (command === 'pause') {
      if (!video) return false;
      try { video.pause(); } catch { /* ignore */ }
      return true;
    }
    if (command === 'seek') {
      if (!video) return false;
      const target = Number(value);
      if (!Number.isFinite(target)) return false;
      const off = getOffsetSafe(video);
      const duration = getDurationSafe(video);
      let local = Math.max(0, target);
      if (duration > 0) local = Math.min(duration, local);
      try { video.currentTime = local + off; } catch { return false; }
      return true;
    }
    if (command === 'volume') {
      const level = Number(value);
      if (!Number.isFinite(level)) return false;
      const clamped = Math.max(0, Math.min(1, level));
      if (typeof controls?.setVolumeLevel === 'function') {
        try { controls.setVolumeLevel(clamped); } catch { /* ignore */ }
      } else if (video) {
        try { video.volume = clamped; } catch { /* ignore */ }
      }
      if (video && clamped > 0 && video.muted) {
        if (typeof controls?.toggleMute === 'function') {
          try { controls.toggleMute(); } catch { /* ignore */ }
        } else {
          try { video.muted = false; } catch { /* ignore */ }
        }
      }
      return true;
    }
    if (command === 'mute') {
      if (!video && typeof controls?.toggleMute !== 'function') return false;
      const wantMuted = typeof value === 'boolean' ? value : !(video ? video.muted : false);
      if (video && video.muted === wantMuted) return true;
      if (typeof controls?.toggleMute === 'function') {
        try { controls.toggleMute(); } catch { /* ignore */ }
      } else if (video) {
        try { video.muted = wantMuted; } catch { return false; }
      }
      return true;
    }
    return false;
  };

  // ── 設定の読み込みと監視 ──────────────────────────────
  const loadSettings = () => new Promise(resolve => {
    let done = false;
    const finish = (items) => {
      if (done) return;
      done = true;
      const data = items && typeof items === 'object' ? items : {};
      enabled = data[ENABLED_KEY] === true;
      port = normalizePort(data[PORT_KEY]);
      resolve();
    };
    try {
      const maybe = api.storage.local.get([ENABLED_KEY, PORT_KEY], finish);
      if (maybe && typeof maybe.then === 'function') maybe.then(finish, () => finish({}));
    } catch {
      finish({});
    }
  });

  loadSettings().then(() => applyEnabled(enabled));

  try {
    api.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes) return;
      if (changes[ENABLED_KEY]) {
        applyEnabled(changes[ENABLED_KEY].newValue === true);
      }
      if (changes[PORT_KEY]) {
        port = normalizePort(changes[PORT_KEY].newValue);
      }
    });
  } catch { /* ignore */ }

  // ── 再生イベント ──────────────────────────────────────
  for (const type of [
    'play', 'playing', 'pause', 'ended', 'seeking', 'seeked',
    'loadedmetadata', 'durationchange', 'emptied', 'ratechange', 'volumechange',
  ]) {
    document.addEventListener(type, () => scheduleSend(60), true);
  }

  // 曲・歌詞の切り替わりは DOM の変化として現れることが多いので軽く拾う
  try {
    let domTimer = null;
    const observer = new MutationObserver(() => {
      if (!enabled || domTimer) return;
      domTimer = setTimeout(() => {
        domTimer = null;
        scheduleSend(0);
      }, 400);
    });
    const startObserver = () => {
      const target = document.querySelector('ytmusic-player-bar') || document.body;
      if (target) observer.observe(target, { childList: true, subtree: true, characterData: true });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startObserver, { once: true });
    else startObserver();
  } catch { /* ignore */ }

  // ── background からの要求・操作 ───────────────────────
  try {
    api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'LAN_SYNC_REQUEST_STATE') {
        if (!enabled) return;
        sendState();
        try { sendResponse?.({ ok: true }); } catch { /* ignore */ }
        return;
      }
      if (msg.type === 'LAN_SYNC_COMMAND') {
        if (!enabled) return;
        Promise.resolve(executeCommand(msg)).then((ok) => {
          try { sendResponse?.({ ok }); } catch { /* ignore */ }
          if (ok) {
            setTimeout(() => { if (enabled) sendState(); }, 80);
            setTimeout(() => { if (enabled) sendState(); }, 550);
          }
        }).catch(() => {
          try { sendResponse?.({ ok: false }); } catch { /* ignore */ }
        });
        return true;
      }
    });
  } catch { /* ignore */ }

  globalThis.YTMImmersionLanSync = {
    buildState,
    executeCommand,
    get enabled() { return enabled; },
    get port() { return port; },
  };
})();
