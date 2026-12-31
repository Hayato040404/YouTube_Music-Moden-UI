/* LAN 同期のリモート表示。拡張機能のフルスクリーン(BitChord / Apple Music 風)
   UI と同じレイアウトで描画し、操作をコマンドとして返す。
   サーバー由来の文字列は必ず textContent で入れる(innerHTML は使わない)。 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const el = {
    bg: $('ytm-custom-bg'),
    canvas: $('ytm-fluid-bg'),
    wrapper: $('ytm-custom-wrapper'),
    syncStatus: $('sync-status'),
    syncLabel: $('sync-label'),
    artContainer: $('ytm-artwork-container'),
    art: $('art'),
    artGlow: $('art-glow'),
    title: $('ytm-custom-title'),
    artist: $('ytm-custom-artist'),
    album: $('ytm-custom-album'),
    lyricsScroller: $('my-lyrics-container'),
    lyricsList: $('lyrics-list'),
    lyricsEmpty: $('lyrics-empty'),
    scrubber: $('scrubber'),
    progress: $('progress'),
    timeCurrent: $('time-current'),
    timeRemaining: $('time-remaining'),
    btnShuffle: $('btn-shuffle'),
    btnPrev: $('btn-prev'),
    btnToggle: $('btn-toggle'),
    btnNext: $('btn-next'),
    btnMute: $('btn-mute'),
    iconPlay: $('icon-play'),
    iconPause: $('icon-pause'),
    volumeWrap: $('volume-wrap'),
    volume: $('volume'),
    waves: Array.from(document.querySelectorAll('.bc-wave')),
    btnFullscreen: $('btn-fullscreen'),
    iconMaximize: $('icon-maximize'),
    iconMinimize: $('icon-minimize'),
    btnTranslate: $('btn-translate'),
    iconTranslateOn: $('icon-translate-on'),
    iconTranslateOff: $('icon-translate-off'),
    offlineBanner: $('offline-banner'),
    offlineText: $('offline-text'),
    toast: $('toast'),
  };

  let socket = null;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let wsOpen = false;
  let extensionOnline = false;
  let lastMessageAt = 0;

  let state = {
    track: { id: '', title: '', artist: '', album: '' },
    artwork: '',
    isPlaying: false,
    positionSec: 0,
    durationSec: 0,
    volume: 1,
    muted: false,
    playbackRate: 1,
    syncOffsetMs: 0,
    lyrics: { synced: false, lines: [] },
  };
  let baseAt = performance.now();
  let trackKey = '';

  let lyricLines = [];
  let lyricEls = [];
  let lyricSynced = false;
  let lyricSignature = '';
  let activeIndex = -1;
  let manualScrollUntil = 0;
  let needsResnap = false;

  let dragging = false;
  let dragFraction = 0;
  let volumeDebounce = null;
  let toastTimer = null;
  let translateVisible = true;

  const reducedMotion = () => {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
  };

  const formatTime = (sec) => {
    const n = Number(sec);
    if (!Number.isFinite(n) || n < 0) return '0:00';
    const total = Math.floor(n);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const showToast = (text) => {
    if (!text || !el.toast) return;
    el.toast.textContent = text;
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), 2200);
  };

  const setConnection = () => {
    let dataState = 'connecting';
    let label = '接続中…';
    if (wsOpen && extensionOnline) {
      dataState = 'online';
      label = '接続済み';
    } else if (wsOpen) {
      dataState = 'connecting';
      label = 'PC の拡張機能待ち';
    } else {
      dataState = 'offline';
      label = '再接続中…';
    }
    el.syncStatus.dataset.state = dataState;
    el.syncLabel.textContent = label;
    const showOffline = !wsOpen || !extensionOnline;
    el.offlineBanner.hidden = !showOffline;
    if (showOffline) {
      el.offlineBanner.dataset.state = dataState;
      el.offlineText.textContent = wsOpen
        ? 'PC の YTM-Immersion が LAN 同期に接続していません(設定 → 連携 → LAN 同期)。'
        : 'サーバーに接続できません。PC で node scripts/lan-server.mjs が動いているか確認してください。';
    }
  };

  const send = (obj) => {
    if (!socket || !wsOpen) return false;
    try {
      socket.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  };

  const sendCommand = (command, value) => {
    const payload = { type: 'command', command };
    if (value !== undefined && value !== null) payload.value = value;
    if (!send(payload)) {
      showToast('サーバーに接続していません');
      return false;
    }
    return true;
  };

  const getDuration = () => {
    const d = Number(state.durationSec);
    return Number.isFinite(d) && d > 0 ? d : 0;
  };

  const getPosition = () => {
    if (dragging) return dragFraction * getDuration();
    const duration = getDuration();
    let pos = Number(state.positionSec) || 0;
    if (state.isPlaying) {
      const rate = Number(state.playbackRate) || 1;
      pos += Math.max(0, (performance.now() - baseAt) / 1000) * rate;
    }
    if (duration > 0) pos = Math.min(pos, duration);
    return Math.max(0, pos);
  };

  // ── 背景のメッシュ(拡張の FluidBg と同じ考え方の簡易 2D 版) ──
  const MeshBg = (() => {
    const GRID = 4;
    const SIDE = GRID * 3;
    const FALLBACK = Array.from({ length: GRID * GRID }, () => [52, 52, 56]);
    const BLOBS = Array.from({ length: GRID * GRID }, (_, i) => {
      const row = Math.floor(i / GRID);
      const col = i % GRID;
      const spread = (n) => -0.1 + ((n + 0.5) / GRID) * 1.2;
      const seed = (n) => ((Math.sin(i * 12.9898 + n * 78.233) * 43758.5453) % 1 + 1) % 1;
      return {
        x: spread(GRID - 1 - row),
        y: spread(col),
        phase: [seed(1), seed(2), seed(3)].map((v) => v * Math.PI * 2),
        speed: [0.07 + seed(4) * 0.06, 0.06 + seed(5) * 0.06, 0.05 + seed(6) * 0.04],
      };
    });

    const canvas = el.canvas;
    const ctx = canvas ? canvas.getContext('2d') : null;
    let cells = FALLBACK;
    let fromCells = FALLBACK;
    let toCells = FALLBACK;
    let fadeStart = -Infinity;
    let hasPalette = false;
    let rafId = 0;
    let lastFrame = 0;
    let sampleToken = 0;
    let width = 0;
    let height = 0;
    let dpr = 1;

    const shape = ([r, g, b]) => {
      const gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const sat = [r, g, b].map((v) => gray + (v - gray) * 1.3);
      const lum = gray / 255;
      const k = lum > 0.38 ? 0.38 / lum : 1;
      return sat.map((v) => Math.round(Math.min(255, Math.max(0, v * k))));
    };

    const extractPalette = (img) => {
      const sample = document.createElement('canvas');
      sample.width = SIDE;
      sample.height = SIDE;
      const sctx = sample.getContext('2d', { willReadFrequently: true });
      if (!sctx) return null;
      sctx.drawImage(img, 0, 0, SIDE, SIDE);
      const data = sctx.getImageData(0, 0, SIDE, SIDE).data;
      const out = new Array(GRID * GRID);
      for (let row = 0; row < GRID; row++) {
        for (let col = 0; col < GRID; col++) {
          let r = 0; let g = 0; let b = 0; let n = 0;
          for (let dy = 0; dy < 3; dy++) {
            for (let dx = 0; dx < 3; dx++) {
              const x = col * 3 + dx;
              const y = row * 3 + dy;
              const o = (y * SIDE + x) * 4;
              r += data[o]; g += data[o + 1]; b += data[o + 2]; n += 1;
            }
          }
          // 4 分の 1 回転させて「ぼかした鏡」に見えないようにする
          out[col * GRID + (GRID - 1 - row)] = shape([r / n, g / n, b / n]);
        }
      }
      return out;
    };

    const resize = () => {
      if (!canvas || !ctx) return;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (now) => {
      if (!ctx || !width || !height) return;
      const t = now / 1000;
      const fade = Math.max(0, Math.min(1, (now - fadeStart) / 1200));
      const ease = 1 - Math.pow(1 - fade, 3);
      const current = cells.map((c, i) => {
        const a = fromCells[i] || FALLBACK[i];
        const b = toCells[i] || c;
        return [0, 1, 2].map((j) => a[j] + (b[j] - a[j]) * ease);
      });
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#343438';
      ctx.fillRect(0, 0, width, height);
      ctx.globalCompositeOperation = 'lighter';
      const side = Math.max(width, height);
      for (let i = 0; i < BLOBS.length; i++) {
        const blob = BLOBS[i];
        const x = (blob.x + 0.16 * Math.sin(t * blob.speed[0] + blob.phase[0])) * width;
        const y = (blob.y + 0.2 * Math.cos(t * blob.speed[1] + blob.phase[1])) * height;
        const z = 0.62 * (0.85 + 0.2 * Math.sin(t * blob.speed[2] + blob.phase[2]));
        const radius = Math.max(24, z * side);
        const [r, g, b] = current[i];
        const grad = ctx.createRadialGradient(x, y, 0, x, y, radius);
        grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.82)`);
        grad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, 0.34)`);
        grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
    };

    const loop = (now) => {
      rafId = 0;
      if (!hasPalette || document.hidden) return;
      if (now - lastFrame < 1000 / 30) {
        rafId = requestAnimationFrame(loop);
        return;
      }
      lastFrame = now;
      draw(now);
      rafId = requestAnimationFrame(loop);
    };

    const start = () => {
      if (!ctx || !canvas || !hasPalette) return;
      if (!width || !height) resize();
      if (reducedMotion()) {
        draw(performance.now());
        return;
      }
      if (!rafId) rafId = requestAnimationFrame(loop);
    };

    const clear = () => {
      sampleToken += 1;
      hasPalette = false;
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      el.bg.classList.remove('mesh-ready');
    };

    const sample = (artUrl) => {
      if (!ctx || !canvas || !artUrl) { clear(); return; }
      const token = ++sampleToken;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (token !== sampleToken) return;
        let next = null;
        try { next = extractPalette(img); } catch { next = null; }
        if (!next) { clear(); return; }
        fromCells = cells;
        toCells = next;
        cells = next;
        fadeStart = performance.now();
        hasPalette = true;
        resize();
        el.bg.classList.add('mesh-ready');
        start();
      };
      img.onerror = () => { if (token === sampleToken) clear(); };
      img.src = artUrl;
    };

    window.addEventListener('resize', () => {
      if (!hasPalette) return;
      resize();
      draw(performance.now());
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && hasPalette) start();
    });

    return { sample, clear };
  })();

  // ── 状態の描画 ──
  const updateTrack = (prevTrack) => {
    const t = state.track || {};
    const newKey = `${t.id}|${t.title}|${t.artist}|${t.album}`;
    if (newKey !== prevTrack) {
      el.title.textContent = t.title || '再生待ち';
      el.artist.textContent = t.artist || '';
      el.album.textContent = t.album ? `${t.artist ? ' — ' : ''}${t.album}` : '';
      trackKey = newKey;
      if ('mediaSession' in navigator && typeof MediaMetadata === 'function') {
        try {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: t.title || '',
            artist: t.artist || '',
            album: t.album || '',
            artwork: /^https?:\/\//i.test(state.artwork) ? [{ src: state.artwork }] : [],
          });
        } catch { /* ignore */ }
      }
    } else if (t.title && el.title.textContent !== t.title) {
      el.title.textContent = t.title;
    }

    const artUrl = state.artwork;
    const currentArt = el.art.dataset.src || '';
    if (artUrl !== currentArt) {
      el.art.dataset.src = artUrl;
      if (/^https?:\/\//i.test(artUrl)) {
        el.artContainer.classList.remove('no-art');
        el.art.src = artUrl;
        el.artGlow.src = artUrl;
        el.bg.classList.remove('no-art');
        el.bg.style.setProperty('--bg-art', `url(${JSON.stringify(artUrl)})`);
        el.art.onerror = () => {
          el.artContainer.classList.add('no-art');
          el.bg.classList.add('no-art');
          el.bg.style.setProperty('--bg-art', 'none');
          MeshBg.clear();
        };
        MeshBg.sample(artUrl);
      } else {
        el.art.removeAttribute('src');
        el.artGlow.removeAttribute('src');
        el.artContainer.classList.add('no-art');
        el.bg.classList.add('no-art');
        el.bg.style.setProperty('--bg-art', 'none');
        MeshBg.clear();
      }
    }
  };

  const updatePlayUi = () => {
    const playing = !!state.isPlaying;
    el.iconPlay.hidden = playing;
    el.iconPause.hidden = !playing;
    el.btnToggle.setAttribute('aria-label', playing ? '一時停止' : '再生');
    if (playing) el.wrapper.removeAttribute('data-paused');
    else el.wrapper.setAttribute('data-paused', '');
  };

  const updateVolumeUi = () => {
    const vol = Number.isFinite(state.volume) ? state.volume : 1;
    const clamped = Math.max(0, Math.min(1, vol));
    const pct = Math.round(clamped * 100);
    el.volume.value = String(clamped);
    el.volume.style.setProperty('--fill', `${pct}%`);
    const level = state.muted ? 0 : clamped;
    const shown = level === 0 ? 0 : level < 1 / 3 ? 1 : level < 2 / 3 ? 2 : 3;
    el.waves.forEach((wave, i) => {
      wave.style.opacity = i < shown ? '1' : '0.25';
    });
    el.btnMute.setAttribute('aria-label', state.muted ? 'ミュート解除' : 'ミュート');
    el.btnMute.setAttribute('aria-pressed', state.muted ? 'true' : 'false');
  };

  const updateProgress = () => {
    const duration = getDuration();
    const pos = getPosition();
    const frac = duration > 0 ? Math.max(0, Math.min(1, pos / duration)) : 0;
    el.scrubber.style.setProperty('--progress', frac.toFixed(4));
    el.timeCurrent.textContent = formatTime(pos);
    el.timeRemaining.textContent = `-${formatTime(Math.max(0, duration - pos))}`;
    el.progress.setAttribute('aria-valuemax', String(Math.round(duration)));
    el.progress.setAttribute('aria-valuenow', String(Math.round(pos)));
  };

  const buildLyrics = () => {
    const lines = state.lyrics && Array.isArray(state.lyrics.lines) ? state.lyrics.lines : [];
    const normalized = [];
    for (const raw of lines) {
      if (!raw || typeof raw !== 'object') continue;
      const text = String(raw.text || '').trim();
      if (!text) continue;
      const tNum = Number(raw.t);
      normalized.push({
        t: Number.isFinite(tNum) && raw.t !== null && raw.t !== '' ? tNum : null,
        text: text.slice(0, 1000),
        tr: raw.tr ? String(raw.tr).slice(0, 1000) : '',
        side: raw.side === 'right' ? 'right' : raw.side === 'left' ? 'left' : '',
      });
      if (normalized.length >= 2000) break;
    }
    return normalized;
  };

  const updateLyrics = () => {
    const lines = buildLyrics();
    const synced = !!(state.lyrics && state.lyrics.synced) || lines.some((l) => l.t !== null);
    const textSize = lines.reduce((n, l) => n + l.text.length + l.tr.length, 0);
    const signature = `${lines.length}:${textSize}:${lines[0]?.text || ''}:${lines[lines.length - 1]?.text || ''}:${synced ? 1 : 0}`;
    if (signature === lyricSignature) return;
    lyricSignature = signature;
    lyricLines = lines;
    lyricSynced = synced;
    activeIndex = -1;
    el.lyricsList.replaceChildren();
    lyricEls = [];
    el.lyricsEmpty.hidden = lines.length > 0;
    el.lyricsScroller.classList.toggle('is-empty', lines.length === 0);
    const frag = document.createDocumentFragment();
    lines.forEach((line, index) => {
      const row = document.createElement('div');
      row.className = 'lyric-line';
      if (!synced || line.t === null) row.classList.add('plain');
      if (line.side === 'right') row.classList.add('sub-vocal');
      else if (line.side === 'left') row.classList.add('main-vocal');
      const main = document.createElement('span');
      main.className = 'lyric-main';
      main.textContent = line.text;
      row.appendChild(main);
      if (line.tr) {
        const sub = document.createElement('span');
        sub.className = 'lyric-translation';
        sub.textContent = line.tr;
        row.appendChild(sub);
      }
      if (line.t !== null) {
        row.dataset.index = String(index);
        row.setAttribute('role', 'button');
        row.tabIndex = 0;
        row.setAttribute('aria-label', `${line.text} へ移動`);
      }
      frag.appendChild(row);
      lyricEls.push(row);
    });
    el.lyricsList.appendChild(frag);
    el.lyricsScroller.scrollTop = 0;
  };

  const applyState = (next) => {
    if (!next || typeof next !== 'object') return;
    const prevTrack = trackKey;
    state = {
      track: next.track && typeof next.track === 'object' ? {
        id: String(next.track.id || ''),
        title: String(next.track.title || ''),
        artist: String(next.track.artist || ''),
        album: String(next.track.album || ''),
      } : { id: '', title: '', artist: '', album: '' },
      artwork: typeof next.artwork === 'string' ? next.artwork : '',
      isPlaying: next.isPlaying === true,
      positionSec: Number.isFinite(Number(next.positionSec)) ? Math.max(0, Number(next.positionSec)) : 0,
      durationSec: Number.isFinite(Number(next.durationSec)) ? Math.max(0, Number(next.durationSec)) : 0,
      volume: Number.isFinite(Number(next.volume)) ? Math.max(0, Math.min(1, Number(next.volume))) : 1,
      muted: next.muted === true,
      playbackRate: Number.isFinite(Number(next.playbackRate)) && Number(next.playbackRate) > 0 ? Number(next.playbackRate) : 1,
      syncOffsetMs: Number.isFinite(Number(next.syncOffsetMs)) ? Number(next.syncOffsetMs) : 0,
      lyrics: next.lyrics && typeof next.lyrics === 'object' ? {
        synced: next.lyrics.synced === true,
        lines: Array.isArray(next.lyrics.lines) ? next.lyrics.lines : [],
      } : { synced: false, lines: [] },
    };
    baseAt = performance.now();
    if (!dragging) dragFraction = 0;
    updateTrack(prevTrack);
    updateLyrics();
    updateVolumeUi();
    updatePlayUi();
    updateProgress();
    updateLyricsActive(true);
  };

  const findActiveIndex = (pos) => {
    if (!lyricLines.length || !lyricSynced) return -1;
    const lyricPos = pos + (Number(state.syncOffsetMs) || 0) / 1000 + 0.05;
    let lo = 0;
    let hi = lyricLines.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = lyricLines[mid].t;
      if (t !== null && t <= lyricPos) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  };

  const scrollActiveIntoView = (index, instant = false) => {
    const row = lyricEls[index];
    if (!row) return;
    const scroller = el.lyricsScroller;
    const target = row.offsetTop - scroller.clientHeight / 2 + row.clientHeight / 2;
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const top = Math.max(0, Math.min(max, target));
    if (Math.abs(scroller.scrollTop - top) < 2) return;
    scroller.scrollTo({
      top,
      behavior: instant || reducedMotion() ? 'auto' : 'smooth',
    });
  };

  const updateLyricsActive = (force = false) => {
    const pos = getPosition();
    const idx = findActiveIndex(pos);
    if (idx === activeIndex) {
      if (!force && needsResnap && performance.now() >= manualScrollUntil && activeIndex >= 0) {
        needsResnap = false;
        scrollActiveIntoView(activeIndex);
      }
      return;
    }
    const old = activeIndex;
    if (old >= 0 && lyricEls[old]) lyricEls[old].classList.remove('active');
    if (idx >= 0) {
      if (idx > old) {
        for (let i = Math.max(0, old + 1); i < idx; i++) lyricEls[i]?.classList.add('past');
      } else {
        for (let i = idx + 1; i <= old; i++) lyricEls[i]?.classList.remove('past');
      }
      const row = lyricEls[idx];
      if (row) {
        row.classList.remove('past');
        row.classList.add('active');
      }
    } else if (old >= 0) {
      for (let i = 0; i <= old; i++) lyricEls[i]?.classList.remove('past');
    }
    activeIndex = idx;
    if (idx >= 0) {
      if (performance.now() < manualScrollUntil) {
        needsResnap = true;
      } else {
        scrollActiveIntoView(idx, force);
      }
    }
  };

  // ── 操作 ────────────────────────────────────────────────
  const togglePlay = () => {
    if (!wsOpen) { showToast('サーバーに接続していません'); return; }
    state.isPlaying = !state.isPlaying;
    baseAt = performance.now();
    updatePlayUi();
    sendCommand('toggle');
  };

  const seekTo = (seconds) => {
    const duration = getDuration();
    let target = Number(seconds);
    if (!Number.isFinite(target)) return;
    target = Math.max(0, duration > 0 ? Math.min(duration, target) : target);
    state.positionSec = target;
    baseAt = performance.now();
    updateProgress();
    updateLyricsActive();
    sendCommand('seek', Math.round(target * 100) / 100);
  };

  const seekBy = (delta) => {
    seekTo(getPosition() + delta);
  };

  const setVolumeBy = (delta) => {
    const next = Math.max(0, Math.min(1, (Number(state.volume) || 0) + delta));
    state.volume = next;
    state.muted = false;
    updateVolumeUi();
    clearTimeout(volumeDebounce);
    volumeDebounce = setTimeout(() => sendCommand('volume', Number(next.toFixed(3))), 70);
  };

  el.btnToggle.addEventListener('click', togglePlay);
  el.btnNext.addEventListener('click', () => sendCommand('next'));
  el.btnPrev.addEventListener('click', () => sendCommand('prev'));
  el.btnShuffle.addEventListener('click', () => {
    const next = el.btnShuffle.getAttribute('aria-pressed') !== 'true';
    el.btnShuffle.setAttribute('aria-pressed', next ? 'true' : 'false');
    sendCommand('shuffle');
  });
  el.btnMute.addEventListener('click', () => {
    state.muted = !state.muted;
    updateVolumeUi();
    sendCommand('mute', state.muted);
  });
  el.artContainer.addEventListener('click', togglePlay);

  el.volume.addEventListener('input', () => {
    const value = Math.max(0, Math.min(1, Number(el.volume.value) || 0));
    state.volume = value;
    state.muted = false;
    updateVolumeUi();
    clearTimeout(volumeDebounce);
    volumeDebounce = setTimeout(() => sendCommand('volume', Number(value.toFixed(3))), 70);
  });

  el.lyricsList.addEventListener('click', (ev) => {
    const row = ev.target.closest?.('.lyric-line[data-index]');
    if (!row) return;
    const idx = Number(row.dataset.index);
    const line = lyricLines[idx];
    if (!line || line.t === null) return;
    const offsetSec = (Number(state.syncOffsetMs) || 0) / 1000;
    seekTo(line.t - offsetSec);
  });
  el.lyricsList.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const row = ev.target.closest?.('.lyric-line[data-index]');
    if (!row) return;
    ev.preventDefault();
    row.click();
  });

  const scrollerManualInterrupt = () => {
    manualScrollUntil = performance.now() + 4200;
    needsResnap = true;
  };
  el.lyricsScroller.addEventListener('wheel', scrollerManualInterrupt, { passive: true });
  el.lyricsScroller.addEventListener('touchstart', scrollerManualInterrupt, { passive: true });
  el.lyricsScroller.addEventListener('keydown', (ev) => {
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(ev.key)) {
      scrollerManualInterrupt();
    }
  });

  // 進行バー(ドラッグ・クリック・キーボード)
  const fractionFromPointer = (ev) => {
    const rect = el.progress.getBoundingClientRect();
    if (!rect.width) return 0;
    return Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  };

  el.progress.addEventListener('pointerdown', (ev) => {
    if (ev.button !== undefined && ev.button !== 0) return;
    if (getDuration() <= 0) return;
    dragging = true;
    dragFraction = fractionFromPointer(ev);
    el.scrubber.dataset.dragging = '';
    try { el.progress.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
    updateProgress();
    ev.preventDefault();
  });
  el.progress.addEventListener('pointermove', (ev) => {
    if (!dragging) return;
    dragFraction = fractionFromPointer(ev);
    updateProgress();
  });
  const finishDrag = (ev, commit) => {
    if (!dragging) return;
    dragging = false;
    delete el.scrubber.dataset.dragging;
    try { el.progress.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
    if (commit) seekTo(dragFraction * getDuration());
    else updateProgress();
  };
  el.progress.addEventListener('pointerup', (ev) => finishDrag(ev, true));
  el.progress.addEventListener('pointercancel', (ev) => finishDrag(ev, false));
  el.progress.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowLeft') { ev.preventDefault(); ev.stopPropagation(); seekBy(-5); }
    else if (ev.key === 'ArrowRight') { ev.preventDefault(); ev.stopPropagation(); seekBy(5); }
    else if (ev.key === 'Home') { ev.preventDefault(); ev.stopPropagation(); seekTo(0); }
    else if (ev.key === 'End') { ev.preventDefault(); ev.stopPropagation(); seekTo(getDuration()); }
    else if (ev.key === ' ' || ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); togglePlay(); }
  });

  window.addEventListener('keydown', (ev) => {
    const target = ev.target;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
    if (target && target.closest && target.closest('#progress')) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (ev.code === 'Space') {
      if (target && target.closest && target.closest('button')) return;
      ev.preventDefault();
      togglePlay();
    } else if (ev.key === 'ArrowRight') { ev.preventDefault(); seekBy(5); }
    else if (ev.key === 'ArrowLeft') { ev.preventDefault(); seekBy(-5); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); setVolumeBy(0.05); }
    else if (ev.key === 'ArrowDown') { ev.preventDefault(); setVolumeBy(-0.05); }
    else if (ev.key === 'n' || ev.key === 'N') { sendCommand('next'); }
    else if (ev.key === 'p' || ev.key === 'P') { sendCommand('prev'); }
    else if (ev.key === 'm' || ev.key === 'M') { el.btnMute.click(); }
    else if (ev.key === 's' || ev.key === 'S') { el.btnShuffle.click(); }
    else if (ev.key === 'f' || ev.key === 'F') { el.btnFullscreen.click(); }
    else if (ev.key === 't' || ev.key === 'T') { el.btnTranslate.click(); }
  });

  // ── 角のボタン(全画面 / 翻訳) ──
  const updateFullscreenUi = () => {
    const active = !!(document.fullscreenElement || document.webkitFullscreenElement);
    el.iconMaximize.hidden = active;
    el.iconMinimize.hidden = !active;
    el.btnFullscreen.setAttribute('aria-label', active ? '全画面を終了' : '全画面');
    el.btnFullscreen.title = active ? '全画面を終了' : '全画面';
  };
  if (el.btnFullscreen) {
    if (typeof document.documentElement.requestFullscreen !== 'function') {
      el.btnFullscreen.hidden = true;
    } else {
      el.btnFullscreen.addEventListener('click', () => {
        try {
          if (document.fullscreenElement) {
            void document.exitFullscreen?.();
          } else {
            void document.documentElement.requestFullscreen?.().catch(() => {});
          }
        } catch { /* ignore */ }
      });
      document.addEventListener('fullscreenchange', updateFullscreenUi);
      updateFullscreenUi();
    }
  }
  if (el.btnTranslate) {
    const updateTranslateUi = () => {
      el.btnTranslate.setAttribute('aria-pressed', translateVisible ? 'true' : 'false');
      el.iconTranslateOn.hidden = !translateVisible;
      el.iconTranslateOff.hidden = translateVisible;
      el.wrapper.classList.toggle('hide-translation', !translateVisible);
    };
    el.btnTranslate.addEventListener('click', () => {
      translateVisible = !translateVisible;
      updateTranslateUi();
    });
    updateTranslateUi();
  }

  // メディアセッション(対応端末ではロック画面の操作も LAN 側へ送る)
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.setActionHandler('play', () => sendCommand('play'));
      navigator.mediaSession.setActionHandler('pause', () => sendCommand('pause'));
      navigator.mediaSession.setActionHandler('nexttrack', () => sendCommand('next'));
      navigator.mediaSession.setActionHandler('previoustrack', () => sendCommand('prev'));
      navigator.mediaSession.setActionHandler('seekto', (d) => { if (d && Number.isFinite(d.seekTime)) seekTo(d.seekTime); });
    } catch { /* 未対応 */ }
  }

  // ── WebSocket ───────────────────────────────────────────
  const scheduleReconnect = () => {
    if (reconnectTimer) return;
    const delays = [400, 1000, 2000, 4000, 8000, 15000];
    const delay = delays[Math.min(reconnectAttempt, delays.length - 1)];
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  };

  const connect = () => {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    try {
      if (socket) {
        socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
        try { socket.close(); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws;
    try {
      ws = new WebSocket(`${proto}://${location.host}/ws?role=remote`);
    } catch {
      scheduleReconnect();
      return;
    }
    socket = ws;
    setConnection();
    ws.onopen = () => {
      if (socket !== ws) return;
      wsOpen = true;
      reconnectAttempt = 0;
      lastMessageAt = Date.now();
      setConnection();
    };
    ws.onmessage = (ev) => {
      if (socket !== ws) return;
      lastMessageAt = Date.now();
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'ping') {
        send({ type: 'pong', t: msg.t || Date.now() });
      } else if (msg.type === 'hello') {
        extensionOnline = msg.extensionOnline === true;
        if (msg.state) applyState(msg.state);
        setConnection();
      } else if (msg.type === 'snapshot') {
        extensionOnline = msg.extensionOnline === true;
        if (msg.state) applyState(msg.state);
        setConnection();
      } else if (msg.type === 'presence') {
        extensionOnline = msg.extensionOnline === true;
        setConnection();
      } else if (msg.type === 'state') {
        extensionOnline = true;
        applyState(msg.state);
        setConnection();
      } else if (msg.type === 'command-result' && msg.ok === false) {
        if (msg.error === 'extension_offline') showToast('PC の拡張機能に接続していません');
        else if (msg.error === 'invalid_command') showToast('この操作には対応していません');
      }
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      wsOpen = false;
      setConnection();
      scheduleReconnect();
    };
    ws.onerror = () => {
      try { ws.close(); } catch { /* ignore */ }
    };
  };

  // 見た目の更新ループ(100ms)と、接続が黙って死んだ時の再接続
  setInterval(() => {
    updateProgress();
    updateLyricsActive();
    if (wsOpen && lastMessageAt && Date.now() - lastMessageAt > 45000) {
      try { socket.close(); } catch { /* ignore */ }
    }
  }, 100);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (wsOpen) send({ type: 'request_state' });
      else if (!reconnectTimer) connect();
    }
  });

  setConnection();
  updateTrack('');
  updateVolumeUi();
  updatePlayUi();
  connect();
})();
