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
    lyrics: { synced: false, lines: [], ttml: '' },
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

  // ── 背景(拡張機能と同じ FluidBg / MeshBackdrop をそのまま使う) ──
  // fluid-bg.js が #ytm-fluid-bg canvas を作って el.bg の先頭に置く。
  // HTML にあるプレースホルダは同じ ID が二重にならないよう外す。
  if (el.canvas) el.canvas.remove();

  const syncFluidBg = () => {
    if (typeof FluidBg === 'undefined' || !el.bg) return;
    FluidBg.update({
      show: true,
      animate: state.isPlaying && !document.hidden,
      host: el.bg,
    });
  };

  const sampleArtwork = (artUrl) => {
    if (typeof FluidBg === 'undefined' || !artUrl) return;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if ((el.art.dataset.src || '') !== artUrl) return;
      try { FluidBg.setArtwork(img); } catch { /* ignore */ }
    };
    img.src = artUrl;
  };

  // ── 歌詞(拡張の BitChord 表示と同じ <am-lyrics> を使う) ──
  const LYRIC_FONT = "'BitChord SF Pro Display', 'DM Sans', system-ui, sans-serif";
  const AM_HIDE_FOOTER = '.lyrics-footer { visibility: hidden !important; pointer-events: none !important; }';
  const AM_FAR_LINES =
    '.lyrics-line:not(.active):not(.pre-active):not(.lyrics-activest):not(.post-active-line):not(.next-active-line)' +
    ':not(.prev-2):not(.prev-3):not(.next-2):not(.next-3):not(.lyrics-gap) { opacity: 0.46; }';
  const AM_FULL_SIZE =
    ':host([data-full]) .lyrics-container { --lyplus-font-size-base: var(--bitchord-lyric-size, 34px);' +
    ' --am-lyrics-line-height: 1.2; --am-lyrics-line-spacing: calc(var(--bitchord-lyric-size, 34px) * 0.7);' +
    ' --lyrics-scroll-padding-top: 30%; --am-lyrics-inline-padding: 0px; }';

  let amHost = null;
  let amTtml = '';
  let amFadeBound = false;
  let syncTranslateUi = null;

  const applyAmShadowStyles = () => {
    if (!amHost) return;
    Promise.resolve(amHost.updateComplete).then(() => {
      const root = amHost.shadowRoot;
      if (!root) return;
      if (!root._bcStyled) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(AM_HIDE_FOOTER + AM_FAR_LINES + AM_FULL_SIZE);
        root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
        root._bcStyled = true;
      }
      if (!amFadeBound) {
        const scroller = root.querySelector('.lyrics-container');
        if (scroller) {
          amFadeBound = true;
          const fade = () => {
            el.lyricsScroller.style.setProperty('--lyrics-top-fade', `${Math.min(scroller.scrollTop, 80)}px`);
          };
          fade();
          scroller.addEventListener('scroll', fade, { passive: true });
        }
      }
    });
  };

  const ensureAmHost = () => {
    if (typeof customElements === 'undefined' || !customElements.get('am-lyrics')) return null;
    if (amHost) return amHost;
    const host = document.createElement('am-lyrics');
    host.interpolate = true;
    host.autoScroll = true;
    host.highlightColor = '#ffffff';
    host.fontFamily = LYRIC_FONT;
    host.className = 'bc-am-lyrics';
    host.setAttribute('data-full', '');
    host.addEventListener('line-click', (event) => {
      const detail = event?.detail;
      const ts = typeof detail === 'number' ? detail : detail?.timestamp;
      if (typeof ts === 'number') {
        const offsetSec = (Number(state.syncOffsetMs) || 0) / 1000;
        seekTo(ts / 1000 - offsetSec);
      }
    });
    el.lyricsScroller.appendChild(host);
    amHost = host;
    applyAmShadowStyles();
    return amHost;
  };

  const updateAmLyrics = (ttml) => {
    if (ttml) {
      const host = ensureAmHost();
      if (host) {
        if (amTtml !== ttml) {
          amTtml = ttml;
          host.ttml = ttml;
          applyAmShadowStyles();
          // 接続直後の空 TTML 取得と競合して読み込みが止まる時があるので、
          // 拡張のブリッジと同じく、プロパティが入ったのを見て一度だけやり直す。
          setTimeout(() => {
            if (!host.isConnected || host.ttml !== ttml || host.lyrics) return;
            try { host.fetchLyrics?.(); } catch { /* ignore */ }
          }, 0);
        }
        el.lyricsScroller.classList.add('am-mode');
        el.lyricsScroller.classList.remove('is-empty');
        el.lyricsEmpty.hidden = true;
        syncTranslateUi?.();
        return true;
      }
    }
    if (amHost) {
      try { amHost.remove(); } catch { /* ignore */ }
      amHost = null;
      amFadeBound = false;
    }
    amTtml = '';
    el.lyricsScroller.classList.remove('am-mode');
    return false;
  };

  const syncAm = () => {
    if (!amHost) return;
    const pos = getPosition() + (Number(state.syncOffsetMs) || 0) / 1000;
    const ms = Math.max(0, Math.round(pos * 1000));
    const paused = !state.isPlaying || document.hidden;
    try {
      amHost.paused = paused;
      amHost.currentTime = ms;
    } catch { /* ignore */ }
  };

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
        el.art.onerror = () => {
          el.artContainer.classList.add('no-art');
        };
        sampleArtwork(artUrl);
      } else {
        el.art.removeAttribute('src');
        el.artGlow.removeAttribute('src');
        el.artContainer.classList.add('no-art');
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
    syncFluidBg();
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
    const ttml = state.lyrics && typeof state.lyrics.ttml === 'string' ? state.lyrics.ttml : '';
    const useAm = updateAmLyrics(ttml);
    const lines = buildLyrics();
    const synced = !!(state.lyrics && state.lyrics.synced) || lines.some((l) => l.t !== null);
    const textSize = lines.reduce((n, l) => n + l.text.length + l.tr.length, 0);
    const signature = `${lines.length}:${textSize}:${lines[0]?.text || ''}:${lines[lines.length - 1]?.text || ''}:${synced ? 1 : 0}`;
    if (signature === lyricSignature) {
      syncAm();
      return;
    }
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
    if (useAm) {
      el.lyricsEmpty.hidden = true;
      el.lyricsScroller.classList.add('am-mode');
    }
    syncAm();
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
        ttml: typeof next.lyrics.ttml === 'string' ? next.lyrics.ttml : '',
      } : { synced: false, lines: [], ttml: '' },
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
    if (el.lyricsScroller.classList.contains('am-mode')) {
      syncAm();
      return;
    }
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
  const updateLyricsTopFade = () => {
    el.lyricsScroller.style.setProperty('--lyrics-top-fade', `${Math.min(el.lyricsScroller.scrollTop, 80)}px`);
  };
  el.lyricsScroller.addEventListener('scroll', updateLyricsTopFade, { passive: true });
  updateLyricsTopFade();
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
      const on = amHost && typeof amHost.showTranslation === 'boolean' ? amHost.showTranslation : translateVisible;
      el.btnTranslate.setAttribute('aria-pressed', on ? 'true' : 'false');
      el.iconTranslateOn.hidden = !on;
      el.iconTranslateOff.hidden = on;
      el.wrapper.classList.toggle('hide-translation', !on);
    };
    syncTranslateUi = updateTranslateUi;
    el.btnTranslate.addEventListener('click', () => {
      if (amHost) {
        if (typeof amHost.toggleTranslation === 'function') void amHost.toggleTranslation();
        else amHost.showTranslation = !amHost.showTranslation;
        translateVisible = !!amHost.showTranslation;
        updateTranslateUi();
        return;
      }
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
    syncAm();
    updateLyricsActive();
    if (wsOpen && lastMessageAt && Date.now() - lastMessageAt > 45000) {
      try { socket.close(); } catch { /* ignore */ }
    }
  }, 100);

  document.addEventListener('visibilitychange', () => {
    syncFluidBg();
    if (document.visibilityState === 'visible') {
      if (wsOpen) send({ type: 'request_state' });
      else if (!reconnectTimer) connect();
    }
  });

  setConnection();
  updateTrack('');
  updateVolumeUi();
  updatePlayUi();
  syncFluidBg();
  connect();
})();
