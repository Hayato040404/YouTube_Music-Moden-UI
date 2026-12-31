// LAN 同期のハブ(background service worker 側)。
//
// 拡張は待ち受けポートを開けないので、同じ PC で動かす同梱の Node サーバー
// (scripts/lan-server.mjs) にクライアントとして繋ぎに行く。サーバーが
// LAN 内の端末へリモート UI を配り、状態と操作を中継する。
//
//   YTM タブ --(LAN_SYNC_STATE)--> ここ --(WebSocket)--> lan-server --> 他端末
//   YTM タブ <--(LAN_SYNC_COMMAND)-- ここ <--(WebSocket)-- lan-server <-- 他端末
//
// API は注入できるようにしてある(テストで chrome / WebSocket / fetch を差し替える)。

export const LAN_SYNC_ENABLED_KEY = 'ytm_lan_sync_enabled';
export const LAN_SYNC_PORT_KEY = 'ytm_lan_sync_port';
export const DEFAULT_LAN_PORT = 17890;
export const ALLOWED_LAN_COMMANDS = Object.freeze([
  'next', 'prev', 'toggle', 'play', 'pause', 'seek', 'volume', 'mute', 'shuffle',
]);
const ALLOWED = new Set(ALLOWED_LAN_COMMANDS);
const RECONNECT_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 15000];

export const normalizeLanPort = (value) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) return DEFAULT_LAN_PORT;
  return n;
};

export const sanitizeLanCommandValue = (command, value) => {
  if (command === 'seek') {
    const n = Number(value);
    if (!Number.isFinite(n)) return undefined;
    return Math.max(0, Math.min(86400, n));
  }
  if (command === 'volume') {
    const n = Number(value);
    if (!Number.isFinite(n)) return undefined;
    return Math.max(0, Math.min(1, n));
  }
  if (command === 'mute') {
    return typeof value === 'boolean' ? value : undefined;
  }
  return undefined;
};

export function createLanSyncHub(options = {}) {
  const api = options.api || (typeof chrome !== 'undefined' ? chrome : null);
  const fetchFn = options.fetchFn !== undefined ? options.fetchFn : (typeof fetch === 'function' ? fetch : null);
  const getWebSocket = () => (
    options.WebSocketImpl !== undefined
      ? options.WebSocketImpl
      : (options.WebSocketImpl = typeof globalThis.WebSocket === 'function' ? globalThis.WebSocket : null)
  );
  const logger = options.logger || console;
  const healthTimeoutMs = Number(options.healthTimeoutMs) > 0 ? Number(options.healthTimeoutMs) : 1500;

  let enabled = false;
  let port = DEFAULT_LAN_PORT;
  let socket = null;
  let socketPort = null;
  let connecting = false;
  let connected = false;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let disposed = false;
  let loaded = false;
  let loadPromise = null;

  let lastState = null;
  let stateUpdatedAt = 0;
  let ownerTabId = null;
  let lastError = null;
  let serverUrls = [];
  let lastFetchError = null;

  const debugLog = (...args) => {
    try { logger.debug?.('[LAN]', ...args); } catch { /* ignore */ }
  };

  const readSettings = () => new Promise(resolve => {
    if (!api?.storage?.local?.get) { resolve({}); return; }
    let done = false;
    const finish = (items) => {
      if (done) return;
      done = true;
      resolve(items && typeof items === 'object' ? items : {});
    };
    try {
      const maybe = api.storage.local.get([LAN_SYNC_ENABLED_KEY, LAN_SYNC_PORT_KEY], finish);
      if (maybe && typeof maybe.then === 'function') maybe.then(finish, () => finish({}));
    } catch {
      finish({});
    }
  });

  const queryTabs = (queryInfo) => new Promise(resolve => {
    if (!api?.tabs?.query) { resolve([]); return; }
    let done = false;
    const finish = (tabs) => {
      if (done) return;
      done = true;
      resolve(Array.isArray(tabs) ? tabs : []);
    };
    try {
      const maybe = api.tabs.query(queryInfo, finish);
      if (maybe && typeof maybe.then === 'function') maybe.then(finish, () => finish([]));
    } catch {
      finish([]);
    }
  });

  const sendTabMessage = (tabId, message) => new Promise(resolve => {
    if (tabId == null || !api?.tabs?.sendMessage) { resolve(false); return; }
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      resolve(!!ok);
    };
    try {
      const maybe = api.tabs.sendMessage(tabId, message, () => {
        const err = api.runtime?.lastError;
        finish(!err);
      });
      if (maybe && typeof maybe.then === 'function') {
        maybe.then(() => finish(true), () => finish(false));
      }
    } catch {
      finish(false);
    }
  });

  const pickTargetTabId = async (excludeId = null) => {
    if (ownerTabId != null && ownerTabId !== excludeId) return ownerTabId;
    const tabs = await queryTabs({ url: 'https://music.youtube.com/*' });
    const usable = tabs.filter(tab => tab && tab.id != null && tab.id !== excludeId);
    if (!usable.length) return null;
    const active = usable.find(tab => tab.active);
    return (active || usable[0]).id;
  };

  const requestTabsState = async () => {
    const tabId = await pickTargetTabId();
    if (tabId == null) return;
    await sendTabMessage(tabId, { type: 'LAN_SYNC_REQUEST_STATE' });
  };

  const sendRaw = (obj) => {
    if (!socket || !connected) return false;
    try {
      socket.send(JSON.stringify(obj));
      return true;
    } catch (e) {
      lastError = String(e);
      return false;
    }
  };

  const scheduleReconnect = () => {
    if (disposed || !enabled || reconnectTimer) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  };

  const clearReconnect = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const closeSocket = () => {
    const old = socket;
    socket = null;
    socketPort = null;
    connecting = false;
    connected = false;
    serverUrls = [];
    if (old) {
      try { old.close(); } catch { /* ignore */ }
    }
  };

  const forwardCommand = async (msg) => {
    if (!msg || typeof msg !== 'object' || !ALLOWED.has(msg.command)) return false;
    const command = msg.command;
    const payload = { type: 'LAN_SYNC_COMMAND', command };
    const value = sanitizeLanCommandValue(command, msg.value);
    if (value !== undefined) payload.value = value;

    const primary = ownerTabId != null ? ownerTabId : await pickTargetTabId();
    if (primary == null) return false;
    let ok = await sendTabMessage(primary, payload);
    if (!ok) {
      // 所有タブが閉じられた・読み込み中などの時に備えて別タブも試す
      const fallback = await pickTargetTabId(primary);
      if (fallback != null) ok = await sendTabMessage(fallback, payload);
    }
    return ok;
  };

  const handleWsMessage = (event) => {
    let msg;
    try {
      const raw = typeof event?.data === 'string' ? event.data : String(event?.data || '');
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'hello' && msg.role === 'extension') {
      // サーバーが生きていれば WS の hello に LAN URL が入っている。
      // fetch(/health) が Local Network Access 等で止まる環境でも、
      // 接続できている事実と URL はここから拾える。
      if (Array.isArray(msg.urls)) {
        serverUrls = msg.urls.filter(u => typeof u === 'string' && /^https?:\/\//.test(u));
      }
      return;
    }
    if (msg.type === 'ping') {
      sendRaw({ type: 'pong', t: Date.now() });
    } else if (msg.type === 'request_state') {
      if (lastState) sendRaw({ type: 'state', state: lastState });
      void requestTabsState();
    } else if (msg.type === 'command') {
      void forwardCommand(msg).catch(e => debugLog('command failed', e));
    }
  };

  const connect = () => {
    clearReconnect();
    if (disposed || !enabled) return;
    if (socket && (connecting || connected)) return;
    const WebSocketImpl = getWebSocket();
    if (typeof WebSocketImpl !== 'function') {
      lastError = 'WebSocket unavailable';
      return;
    }
    const targetPort = port;
    // 127.0.0.1 が環境依存で塞がれている場合に備え、失敗したら localhost も試す。
    const host = reconnectAttempt % 2 === 0 ? '127.0.0.1' : 'localhost';
    let ws;
    try {
      ws = new WebSocketImpl(`ws://${host}:${targetPort}/ws?role=extension`);
    } catch (e) {
      lastError = String(e);
      scheduleReconnect();
      return;
    }
    socket = ws;
    socketPort = targetPort;
    connecting = true;
    connected = false;

    const addListener = (type, fn) => {
      if (typeof ws.addEventListener === 'function') ws.addEventListener(type, fn);
      else ws[`on${type}`] = fn;
    };

    addListener('open', () => {
      if (socket !== ws) return;
      connecting = false;
      connected = true;
      reconnectAttempt = 0;
      lastError = null;
      if (lastState) sendRaw({ type: 'state', state: lastState });
      void requestTabsState();
    });
    addListener('message', (event) => {
      if (socket !== ws) return;
      handleWsMessage(event);
    });
    addListener('close', () => {
      if (socket !== ws) return;
      socket = null;
      socketPort = null;
      connecting = false;
      connected = false;
      serverUrls = [];
      scheduleReconnect();
    });
    addListener('error', (e) => {
      if (socket !== ws) return;
      lastError = e?.message || 'WebSocket error';
      // close は続けて発火する。閉じない実装でも再接続できるようにする
      try { ws.close(); } catch { /* ignore */ }
    });
  };

  const disconnect = () => {
    clearReconnect();
    closeSocket();
  };

  const applyConnection = () => {
    if (disposed) return;
    if (!enabled) {
      disconnect();
      return;
    }
    if (connected && socket && socketPort === port) return;
    clearReconnect();
    closeSocket();
    reconnectAttempt = 0;
    connect();
  };

  const loadSettings = async () => {
    const items = await readSettings();
    enabled = items[LAN_SYNC_ENABLED_KEY] === true;
    port = normalizeLanPort(items[LAN_SYNC_PORT_KEY]);
    loaded = true;
    applyConnection();
    if (!enabled) {
      lastState = null;
      stateUpdatedAt = 0;
      ownerTabId = null;
    }
    return { enabled, port };
  };

  const ensureLoaded = () => {
    if (loaded) return Promise.resolve({ enabled, port });
    if (!loadPromise) loadPromise = loadSettings().catch(() => ({ enabled, port }));
    return loadPromise;
  };

  const restore = async () => {
    disposed = false;
    loadPromise = loadSettings().catch(e => {
      lastError = String(e);
      return { enabled, port };
    });
    return loadPromise;
  };

  const handleStorageChange = (changes, area = 'local') => {
    if (area !== 'local' || !changes || typeof changes !== 'object') return;
    let touched = false;
    if (Object.prototype.hasOwnProperty.call(changes, LAN_SYNC_ENABLED_KEY)) {
      enabled = changes[LAN_SYNC_ENABLED_KEY]?.newValue === true;
      touched = true;
    }
    if (Object.prototype.hasOwnProperty.call(changes, LAN_SYNC_PORT_KEY)) {
      port = normalizeLanPort(changes[LAN_SYNC_PORT_KEY]?.newValue);
      touched = true;
    }
    if (!touched) return;
    loaded = true;
    applyConnection();
    if (!enabled) {
      lastState = null;
      stateUpdatedAt = 0;
      ownerTabId = null;
    }
  };

  const publishState = (state, tabId = null) => {
    if (!state || typeof state !== 'object') return false;
    if (tabId != null) ownerTabId = tabId;
    lastState = state;
    stateUpdatedAt = Date.now();
    return sendRaw({ type: 'state', state: lastState });
  };

  const removeTab = (tabId) => {
    if (ownerTabId != null && ownerTabId === tabId) ownerTabId = null;
  };

  const fetchHealthFrom = async (base) => {
    let timer = null;
    let controller = null;
    try {
      if (typeof AbortController === 'function') controller = new AbortController();
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          try { controller?.abort(); } catch { /* ignore */ }
          reject(new Error('timeout'));
        }, healthTimeoutMs);
      });
      const request = fetchFn.call(globalThis, `${base}/health`, {
        cache: 'no-store',
        ...(controller ? { signal: controller.signal } : {}),
      });
      const res = await Promise.race([request, timeout]);
      if (!res || !res.ok) return { ok: false, error: `http_${res ? res.status : 'error'}` };
      const data = await res.json();
      if (!data || data.ok !== true) return { ok: false, error: 'invalid_health' };
      const urls = Array.isArray(data.urls)
        ? data.urls.filter(u => typeof u === 'string' && /^https?:\/\//.test(u))
        : [];
      return {
        ok: true,
        serverRunning: true,
        urls: urls.length ? urls : [`${base}/`],
        remotes: Number(data.remotes) > 0 ? Number(data.remotes) : 0,
        health: data,
      };
    } catch (e) {
      return { ok: false, error: String(e?.message || e) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const fetchHealth = async () => {
    const empty = { serverRunning: false, urls: [], remotes: 0, health: null, error: null };
    if (typeof fetchFn !== 'function') return { ...empty, error: 'fetch_unavailable' };
    // 127.0.0.1 が Local Network Access / IPv6 設定などで失敗したら localhost も試す。
    const bases = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
    let last = { ...empty };
    for (const base of bases) {
      const result = await fetchHealthFrom(base);
      if (result.ok) {
        lastFetchError = null;
        return {
          serverRunning: true,
          urls: result.urls,
          remotes: result.remotes,
          health: result.health,
          error: null,
        };
      }
      last = { ...empty, error: result.error };
    }
    lastFetchError = last.error;
    return last;
  };

  const nudge = () => {
    if (disposed || !enabled) return;
    if (connected && socket) return;
    if (connecting) return;
    clearReconnect();
    reconnectAttempt = 0;
    closeSocket();
    connect();
  };

  const getStatus = async () => {
    await ensureLoaded();
    // 設定画面を開いた時点でサーバーが起動していれば、待たずに繋ぎ直す。
    nudge();
    const health = await fetchHealth();
    const wsConnected = connected;
    const serverRunning = health.serverRunning || wsConnected;
    let urls = [];
    if (health.serverRunning && health.urls.length) urls = health.urls;
    else if (serverUrls.length) urls = serverUrls;
    else if (serverRunning) urls = [`http://localhost:${port}/`];
    return {
      enabled,
      port,
      connected,
      connecting,
      wsConnected,
      serverRunning,
      urls,
      remotes: health.remotes,
      lastError: lastError || (serverRunning ? null : lastFetchError),
      fetchError: lastFetchError,
      ownerTabId: ownerTabId ?? null,
      hasState: !!lastState,
      stateUpdatedAt,
    };
  };

  const dispose = () => {
    disposed = true;
    disconnect();
  };

  return {
    restore,
    loadSettings,
    handleStorageChange,
    publishState,
    removeTab,
    getStatus,
    fetchHealth,
    nudge,
    dispose,
    get connected() { return connected; },
    get enabled() { return enabled; },
    get port() { return port; },
    get lastState() { return lastState; },
  };
}
