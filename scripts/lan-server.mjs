#!/usr/bin/env node
// LAN 同期サーバー。拡張機能は Chrome MV3 の制約でポートを待ち受けられないため、
// 同じ PC 上でこの小さな Node サーバーを動かし、拡張機能が 127.0.0.1 へ
// 接続しにいく。同一ネットワークの端末は http://<PC の IP>:<port>/ を開く。
//
// 依存パッケージなし(Node 18+)。WebSocket は必要な範囲だけ自前で話す。
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STATIC_DIR = path.resolve(__dirname, '../src/lan');
export const DEFAULT_PORT = 17890;
export const DEFAULT_HOST = '0.0.0.0';
export const ALLOWED_COMMANDS = new Set([
  'next', 'prev', 'toggle', 'play', 'pause', 'seek', 'volume', 'mute', 'shuffle',
]);

const STATIC_FILES = {
  '/': ['remote.html', 'text/html; charset=utf-8'],
  '/remote': ['remote.html', 'text/html; charset=utf-8'],
  '/remote.html': ['remote.html', 'text/html; charset=utf-8'],
  '/remote.css': ['remote.css', 'text/css; charset=utf-8'],
  '/remote.js': ['remote.js', 'text/javascript; charset=utf-8'],
  '/fluid-bg.js': ['../js/module/fluid-bg.js', 'text/javascript; charset=utf-8'],
  '/am-lyrics.js': ['../js/vendor/am-lyrics.js', 'text/javascript; charset=utf-8'],
  '/fonts/sf-pro-display-regular.woff2': ['../assets/fonts/sf-pro-display-regular.woff2', 'font/woff2'],
  '/fonts/sf-pro-display-bold.woff2': ['../assets/fonts/sf-pro-display-bold.woff2', 'font/woff2'],
  '/fonts/dm-sans-latin.woff2': ['../assets/fonts/dm-sans-latin.woff2', 'font/woff2'],
  '/fonts/dm-sans-latin-ext.woff2': ['../assets/fonts/dm-sans-latin-ext.woff2', 'font/woff2'],
  '/fonts/InterVariable.woff2': ['../assets/fonts/InterVariable.woff2', 'font/woff2'],
  '/fonts/PretendardVariable.woff2': ['../assets/fonts/PretendardVariable.woff2', 'font/woff2'],
};

const MSG_MAX_BYTES = 1024 * 1024;
const MAX_BUFFERED_BYTES = 2 * MSG_MAX_BYTES;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const encodeFrame = (opcode, payload = Buffer.alloc(0)) => {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = buf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | (opcode & 0x0f);
  return Buffer.concat([header, buf]);
};

const sendFrame = (socket, opcode, payload) => {
  if (!socket || socket.destroyed || !socket.writable) return false;
  try {
    socket.write(encodeFrame(opcode, payload));
    return true;
  } catch {
    return false;
  }
};

const closeSocket = (socket, code = 1000, reason = '') => {
  if (!socket || socket.destroyed) return;
  const body = Buffer.alloc(2 + Buffer.byteLength(reason));
  body.writeUInt16BE(code, 0);
  body.write(reason, 2);
  sendFrame(socket, 0x8, body);
  try { socket.end(); } catch { /* ignore */ }
  setTimeout(() => { try { socket.destroy(); } catch { /* ignore */ } }, 200).unref?.();
};

const sanitizeCommand = (msg) => {
  const command = String(msg?.command || '');
  if (!ALLOWED_COMMANDS.has(command)) return null;
  let value;
  if (command === 'seek') {
    value = Number(msg.value);
    if (!Number.isFinite(value)) return null;
    value = Math.max(0, Math.min(86400, value));
  } else if (command === 'volume') {
    value = Number(msg.value);
    if (!Number.isFinite(value)) return null;
    value = Math.max(0, Math.min(1, value));
  } else if (command === 'mute') {
    if (typeof msg.value === 'boolean') value = msg.value;
  }
  return { command, value };
};

export const listLanUrls = (port, host = DEFAULT_HOST) => {
  const urls = [];
  const seen = new Set();
  const add = (h) => {
    if (!h) return;
    const url = `http://${h}:${port}/`;
    if (seen.has(url)) return;
    seen.add(url);
    urls.push(url);
  };
  if (host && host !== '0.0.0.0' && host !== '::') {
    add(host === '127.0.0.1' ? 'localhost' : host);
    return urls;
  }
  add('localhost');
  try {
    for (const entries of Object.values(os.networkInterfaces())) {
      for (const info of entries || []) {
        if (info && info.family === 'IPv4' && !info.internal) add(info.address);
      }
    }
  } catch { /* ignore */ }
  return urls;
};

export const createLanServer = (options = {}) => {
  const host = options.host ?? DEFAULT_HOST;
  const requestedPort = Number.isFinite(Number(options.port)) ? Number(options.port) : DEFAULT_PORT;
  const staticDir = options.staticDir || DEFAULT_STATIC_DIR;
  const quiet = options.quiet === true;

  let port = requestedPort;
  let urls = [];
  const extensions = new Set();
  const remotes = new Set();
  let latestState = null;
  let stateUpdatedAt = 0;
  let pingTimer = null;

  const getHealth = () => ({
    ok: true,
    app: 'ytm-immersion-lan',
    port,
    urls,
    extensionOnline: extensions.size > 0,
    remotes: remotes.size,
    hasState: !!latestState,
    stateUpdatedAt: stateUpdatedAt || null,
  });

  const safeSendJson = (conn, obj) => {
    if (!conn?.open) return;
    sendFrame(conn.socket, 0x1, Buffer.from(JSON.stringify(obj), 'utf8'));
  };

  const broadcastRemotes = (obj) => {
    for (const conn of remotes) safeSendJson(conn, obj);
  };

  const sendExtensions = (obj) => {
    for (const conn of extensions) safeSendJson(conn, obj);
  };

  const broadcastPresence = () => {
    broadcastRemotes({
      type: 'presence',
      extensionOnline: extensions.size > 0,
      remotes: remotes.size,
      serverTime: Date.now(),
    });
  };

  const handleExtensionMessage = (conn, msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'state') {
      if (!msg.state || typeof msg.state !== 'object') return;
      latestState = msg.state;
      stateUpdatedAt = Date.now();
      broadcastRemotes({ type: 'state', state: latestState, serverTime: stateUpdatedAt });
      return;
    }
    if (msg.type === 'pong' || msg.type === 'hello') return;
  };

  const handleRemoteMessage = (conn, msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'command') {
      const command = sanitizeCommand(msg);
      if (!command) {
        safeSendJson(conn, { type: 'command-result', ok: false, error: 'invalid_command' });
        return;
      }
      if (!extensions.size) {
        safeSendJson(conn, { type: 'command-result', ok: false, error: 'extension_offline' });
        return;
      }
      sendExtensions({ type: 'command', command: command.command, value: command.value });
      safeSendJson(conn, { type: 'command-result', ok: true, command: command.command });
      return;
    }
    if (msg.type === 'request_state') {
      if (extensions.size) {
        sendExtensions({ type: 'request_state' });
      }
      // 拡張が居ない時も hello ではなく snapshot を返す。hello を返すと
      // リモート側が「接続直後」と誤認して request_state を再送し、ループする。
      safeSendJson(conn, {
        type: 'snapshot',
        extensionOnline: extensions.size > 0,
        state: latestState,
        serverTime: Date.now(),
      });
    }
  };

  const handleWsText = (conn, text) => {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (conn.role === 'extension') handleExtensionMessage(conn, msg);
    else handleRemoteMessage(conn, msg);
  };

  const handleUpgrade = (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }
    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const role = url.searchParams.get('role');
    if (role !== 'extension' && role !== 'remote') {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const origin = req.headers.origin;
    const reqHost = req.headers.host || '';
    // 拡張機能は service worker から接続する。LAN 端末のブラウザは同じ
    // ホストのページから接続する。別サイトのページから操作されるのを防ぐ。
    if (role === 'extension') {
      if (origin && !origin.startsWith('chrome-extension://')) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    } else if (origin) {
      let originHost = '';
      try { originHost = new URL(origin).host; } catch { /* invalid */ }
      if (originHost !== reqHost) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
    }
    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string' || !key) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    {
      if (socket.destroyed) return;
      const acceptKey = createHash('sha1').update(key + WS_GUID).digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
      );
      if (head && head.length) socket.unshift(head);

      const conn = {
        role,
        socket,
        open: true,
        lastSeen: Date.now(),
        buffer: Buffer.alloc(0),
        fragments: [],
        fragmentOpcode: null,
      };
      const set = role === 'extension' ? extensions : remotes;
      set.add(conn);

      socket.on('data', (chunk) => {
        conn.lastSeen = Date.now();
        conn.buffer = conn.buffer.length ? Buffer.concat([conn.buffer, chunk]) : chunk;
        if (conn.buffer.length > MAX_BUFFERED_BYTES) {
          closeSocket(socket, 1009, 'too big');
          return;
        }
        while (conn.buffer.length >= 2) {
          const b0 = conn.buffer[0];
          const b1 = conn.buffer[1];
          const fin = (b0 & 0x80) !== 0;
          const opcode = b0 & 0x0f;
          const masked = (b1 & 0x80) !== 0;
          let len = b1 & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (conn.buffer.length < offset + 2) return;
            len = conn.buffer.readUInt16BE(offset);
            offset += 2;
          } else if (len === 127) {
            if (conn.buffer.length < offset + 8) return;
            const big = conn.buffer.readBigUInt64BE(offset);
            offset += 8;
            if (big > BigInt(MSG_MAX_BYTES)) { closeSocket(socket, 1009, 'too big'); return; }
            len = Number(big);
          }
          if (len > MSG_MAX_BYTES) { closeSocket(socket, 1009, 'too big'); return; }
          if (!masked) { closeSocket(socket, 1002, 'unmasked'); return; }
          if (conn.buffer.length < offset + 4 + len) return;
          const mask = conn.buffer.subarray(offset, offset + 4);
          offset += 4;
          const payload = Buffer.from(conn.buffer.subarray(offset, offset + len));
          conn.buffer = conn.buffer.subarray(offset + len);
          for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];

          if (opcode === 0x8) {
            closeSocket(socket, 1000);
            return;
          }
          if (opcode === 0x9) {
            sendFrame(socket, 0xa, payload);
            continue;
          }
          if (opcode === 0xa) continue;
          if (opcode === 0x0) {
            if (!conn.fragmentOpcode) { closeSocket(socket, 1002); return; }
            conn.fragments.push(payload);
            const total = conn.fragments.reduce((n, b) => n + b.length, 0);
            if (total > MSG_MAX_BYTES) { closeSocket(socket, 1009); return; }
            if (fin) {
              const full = Buffer.concat(conn.fragments);
              const op = conn.fragmentOpcode;
              conn.fragments = [];
              conn.fragmentOpcode = null;
              if (op === 0x1) handleWsText(conn, full.toString('utf8'));
            }
            continue;
          }
          if (opcode === 0x1 || opcode === 0x2) {
            if (!fin) {
              conn.fragmentOpcode = opcode;
              conn.fragments = [payload];
              continue;
            }
            if (opcode === 0x1) handleWsText(conn, payload.toString('utf8'));
          }
        }
      });

      const cleanup = () => {
        if (!conn.open) return;
        conn.open = false;
        set.delete(conn);
        broadcastPresence();
      };
      socket.on('close', cleanup);
      socket.on('error', cleanup);

      if (role === 'extension') {
        // 拡張側は fetch(/health) が Local Network Access で止まる環境がある。
        // WebSocket が繋がった時点でサーバーは動いているので、URL も一緒に渡す。
        safeSendJson(conn, {
          type: 'hello',
          role: 'extension',
          port,
          urls: urls.length ? urls : listLanUrls(port, host),
          serverTime: Date.now(),
        });
        safeSendJson(conn, { type: 'request_state' });
        broadcastPresence();
      } else {
        safeSendJson(conn, {
          type: 'hello',
          role: 'remote',
          extensionOnline: extensions.size > 0,
          state: latestState,
          serverTime: Date.now(),
        });
        if (extensions.size) {
          // 接続直後に現在位置を更新してもらう(古い状態を掴まない)
          sendExtensions({ type: 'request_state' });
        }
        broadcastPresence();
      }
    }
  };

  const server = http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    // Chrome の Local Network Access は loopback への fetch に事前確認
    // (OPTIONS + Access-Control-Request-Private-Network)を送ることがある。
    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Allow-Local-Network': 'true',
        'Access-Control-Max-Age': '600',
      });
      res.end();
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }
    let url;
    try { url = new URL(req.url || '/', 'http://localhost'); } catch { url = new URL('http://localhost/'); }
    const sendJson = (status, obj) => {
      const body = Buffer.from(JSON.stringify(obj), 'utf8');
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Private-Network': 'true',
        'Access-Control-Allow-Local-Network': 'true',
        'Content-Length': body.length,
      });
      res.end(method === 'HEAD' ? undefined : body);
    };
    if (url.pathname === '/health') {
      sendJson(200, getHealth());
      return;
    }
    const staticMeta = STATIC_FILES[url.pathname];
    if (!staticMeta) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const [file, contentType] = staticMeta;
    try {
      const body = await fs.readFile(path.join(staticDir, file));
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'Content-Length': body.length,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      });
      res.end(method === 'HEAD' ? undefined : body);
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Static file missing');
    }
  });

  server.on('upgrade', (req, socket, head) => handleUpgrade(req, socket, head));

  server.on('listening', () => {
    const addr = server.address();
    if (addr && typeof addr === 'object') port = addr.port;
    urls = listLanUrls(port, host);
    pingTimer = setInterval(() => {
      const now = Date.now();
      for (const conn of [...extensions, ...remotes]) {
        if (!conn.open) continue;
        if (now - conn.lastSeen > 45000) {
          try { conn.socket.destroy(); } catch { /* ignore */ }
          continue;
        }
        safeSendJson(conn, { type: 'ping', t: now });
      }
    }, 15000);
    pingTimer.unref?.();
  });

  const ready = new Promise((resolve, reject) => {
    const onError = (err) => { server.off('listening', onListening); reject(err); };
    const onListening = () => { server.off('error', onError); resolve({ port, urls, host }); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(requestedPort, host);
  });

  const close = () => new Promise((resolve) => {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
    for (const conn of [...extensions, ...remotes]) {
      conn.open = false;
      try { conn.socket.destroy(); } catch { /* ignore */ }
    }
    extensions.clear();
    remotes.clear();
    let settled = false;
    let timer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve();
    };
    // HTTP keep-alive(fetch など)が残っていても close が待ち続けないようにする
    timer = setTimeout(finish, 1000);
    timer.unref?.();
    try {
      server.close(() => finish());
      server.closeAllConnections?.();
      server.closeIdleConnections?.();
    } catch {
      finish();
    }
  });

  return {
    server,
    ready,
    close,
    get port() { return port; },
    get urls() { return urls; },
    getHealth,
    // テスト用
    get extensionCount() { return extensions.size; },
    get remoteCount() { return remotes.size; },
    get state() { return latestState; },
    logUrls: () => {
      if (quiet) return;
      console.log('YTM-Immersion LAN 同期サーバーを起動しました');
      for (const url of urls) console.log(`  ${url}`);
      if (!urls.length) console.log(`  http://localhost:${port}/`);
      console.log('同一 Wi-Fi / LAN の端末で上の URL を開いてください(信頼できるネットワークだけで使ってください)');
      console.log('拡張機能の設定 →「連携」→「LAN 同期」を有効にすると接続します');
    },
  };
};

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const args = process.argv.slice(2);
  const readArg = (name, fallback) => {
    const i = args.indexOf(name);
    if (i >= 0 && args[i + 1]) return args[i + 1];
    const pref = args.find((a) => a.startsWith(`${name}=`));
    return pref ? pref.slice(name.length + 1) : fallback;
  };
  const port = Number(readArg('--port', process.env.PORT || DEFAULT_PORT));
  const host = readArg('--host', process.env.HOST || DEFAULT_HOST);
  const server = createLanServer({ port: Number.isFinite(port) ? port : DEFAULT_PORT, host });
  server.ready.then(() => {
    server.logUrls();
  }).catch((err) => {
    console.error('[LAN] サーバーを起動できませんでした:', err?.message || err);
    if (err && err.code === 'EADDRINUSE') {
      console.error(`ポート ${port} は既に使われています。--port で別のポートを指定してください。`);
    }
    process.exitCode = 1;
  });
  const stop = () => {
    server.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
