/**
 * MAIN-world bridge for the isolated-world lyrics UI.
 *
 * YouTube Music ships Polymer's custom-elements-es5-adapter, which replaces the
 * page's HTMLElement/custom-element registry, and Chromium isolated content-script
 * worlds here expose a null customElements registry. <am-lyrics> can therefore
 * only be defined and constructed in the page's MAIN world, while lyrics-ui runs
 * in the isolated world and cannot set Lit properties on it.
 *
 * This bridge owns the element, pins it over #my-lyrics-container, and forwards
 * TTML/current-time updates over DOM events.
 */
(() => {
  const root = document.documentElement;
  if (root.dataset.ytmAmBridge === '1') return;
  root.dataset.ytmAmBridge = '1';

  // YouTube Music enforces Trusted Types. am-lyrics builds a TTML document with
  // DOMParser().parseFromString(string), which is blocked by the policy, so the
  // lyrics silently come back empty. Wrap the input in a policy of our own.
  let trustedHtml = null;
  try {
    if (window.trustedTypes?.createPolicy) {
      const policy = trustedTypes.createPolicy('ytm-immersion-am-lyrics', {
        createHTML: (value) => value,
      });
      trustedHtml = policy.createHTML.bind(policy);
      const nativeParseFromString = DOMParser.prototype.parseFromString;
      DOMParser.prototype.parseFromString = function (markup, type) {
        if (typeof markup === 'string' && /xml|html/i.test(type)) {
          try {
            return nativeParseFromString.call(this, trustedHtml(markup), type);
          } catch {
            // Fall through to the native call so unrelated parse failures keep
            // their original behaviour.
          }
        }
        return nativeParseFromString.call(this, markup, type);
      };
    }
  } catch (error) {
    console.warn('[YTM-Immersion] Trusted Types bridge unavailable', error);
  }

  const HIDE_FOOTER = '.lyrics-footer { visibility: hidden !important; pointer-events: none !important; }';
  const FAR_LINES =
    '.lyrics-line:not(.active):not(.pre-active):not(.lyrics-activest):not(.post-active-line):not(.next-active-line)' +
    ':not(.prev-2):not(.prev-3):not(.next-2):not(.next-3):not(.lyrics-gap) { opacity: 0.46; }';
  const FULL_SIZE =
    ':host([data-full]) .lyrics-container { --lyplus-font-size-base: var(--bitchord-lyric-size, 34px);' +
    ' --am-lyrics-line-height: 1.2; --am-lyrics-line-spacing: calc(var(--bitchord-lyric-size, 34px) * 0.7);' +
    ' --lyrics-scroll-padding-top: 30%; --am-lyrics-inline-padding: 0px; }';
  const MASK =
    'linear-gradient(180deg, transparent, #000 var(--lyrics-top-fade, 0px), #000 50%, transparent)';

  const hosts = new WeakMap();
  const hostList = [];
  let rafId = 0;
  let hiddenTimer = 0;
  let loopWarned = false;
  // Visibility/detail checks are expensive (offsetParent and
  // getComputedStyle can force style resolution), and hidden hosts do not
  // need a 60fps clock. Poll those at a low rate instead of every frame.
  const DETAIL_CHECK_MS = 250;
  const HIDDEN_POLL_MS = 250;
  // Layout queries force the browser to flush layout; hidden hosts already
  // skip them, and visible ones only need a fresh rect when layout can change.
  const RECT_REFRESH_MS = 250;
  let cachedVideo = null;
  const findVideo = () => {
    if (cachedVideo && cachedVideo.isConnected) return cachedVideo;
    cachedVideo = document.querySelector('video');
    return cachedVideo;
  };

  // The isolated lyrics UI is at the mercy of YouTube Music's own rAF loop,
  // which can be throttled or stop when an ad/track transition replaces the
  // video element. The bridge owns the overlay, so it also owns the clock:
  // it reads the media element itself and only uses the isolated world's sync
  // events to learn the offset between media time and lyric time.
  const syncPlayback = (host) => {
    if (!host.el.isConnected) return;
    const video = findVideo();
    if (!video) return;
    if (host.video !== video || host.videoSrc !== (video.currentSrc || '')) {
      host.video = video;
      host.videoSrc = video.currentSrc || '';
      host.offsetMs = 0;
      host.targetOffsetMs = 0;
      host.pausedMs = Number.NaN;
      host.lastRawMs = Number.NaN;
      host.lastMs = Number.NaN;
      host.seekGuardUntil = 0;
    }
    if (host.wasHidden) {
      host.wasHidden = false;
      host.pausedMs = Number.NaN;
      host.lastRawMs = Number.NaN;
      host.lastMs = Number.NaN;
      host.paused = null;
    }
    const rawMs = video.currentTime * 1000;
    const paused = video.paused || video.ended || video.readyState < 2;

    // A click on a lyric line makes am-lyrics jump to that line itself and
    // start a hard media seek. Until the seek lands, the isolated LyricClock
    // still reports the old position; applying its carrier offset here makes
    // the active line snap back for a few frames (the "shaking" click bug).
    // The sync handler ignores those stale events for a short guard window.
    // Here we must keep writing raw media time + the existing offset: freezing
    // the playhead made the lyrics visibly stall after every click, and
    // zeroing the offset broke per-track delay. The offset itself is stable
    // across a seek, so it can simply be carried through.
    if (Number.isFinite(host.targetOffsetMs)) {
      const delta = host.targetOffsetMs - host.offsetMs;
      // Small deltas are the normal resync jitter; ease them in. Large deltas
      // come from the user's per-track delay change or a track switch, so
      // applying them over seconds would look like the lyrics are drifting.
      host.offsetMs += Math.abs(delta) > 1500 ? delta : Math.max(-25, Math.min(25, delta));
    }

    let ms;
    if (paused) {
      const jumped = !Number.isFinite(host.lastRawMs) ||
        Math.abs(rawMs - host.lastRawMs) > 400;
      if (!host.paused || !Number.isFinite(host.pausedMs) || jumped) {
        host.pausedMs = rawMs + host.offsetMs;
      }
      ms = host.pausedMs;
    } else {
      ms = rawMs + host.offsetMs;
    }
    host.lastRawMs = rawMs;
    if (!Number.isFinite(ms)) return;
    if (paused !== host.paused) {
      host.paused = paused;
      try { host.el.paused = paused; } catch (error) { /* keep the frame alive */ }
    }
    if (!paused && Math.abs(ms - host.lastMs) < 15) return;
    if (ms === host.lastMs) return;
    host.lastMs = ms;
    try {
      host.el.currentTime = Math.round(ms);
    } catch (error) {
      if (!loopWarned) {
        loopWarned = true;
        console.warn('[YTM-Immersion] am-lyrics clock update failed', error);
      }
    }
  };

  const setHostDisplay = (host, display) => {
    if (host.styleDisplay !== display) {
      host.styleDisplay = display;
      host.el.style.display = display;
    }
  };

  const positionHost = (host, now = performance.now()) => {
    const { container, el } = host;
    if (!container.isConnected) {
      host.detailVisible = false;
      host.detailCheckedAt = -Infinity;
      host.rect = null;
      host.rectAt = -Infinity;
      setHostDisplay(host, 'none');
      return false;
    }
    let rect = host.rect;
    if (!rect || now - host.rectAt >= RECT_REFRESH_MS) {
      rect = container.getBoundingClientRect();
      host.rect = rect;
      host.rectAt = now;
      host.detailCheckedAt = -Infinity;
    }
    if (!(rect.width > 0 && rect.height > 0)) {
      host.detailVisible = false;
      host.detailCheckedAt = -Infinity;
      setHostDisplay(host, 'none');
      return false;
    }
    if (now - host.detailCheckedAt >= DETAIL_CHECK_MS) {
      host.detailCheckedAt = now;
      host.detailVisible =
        container.offsetParent !== null &&
        getComputedStyle(container).visibility !== 'hidden';
    }
    if (!host.detailVisible) {
      setHostDisplay(host, 'none');
      return false;
    }
    setHostDisplay(host, 'block');
    const left = `${rect.left}px`;
    const top = `${rect.top}px`;
    const width = `${rect.width}px`;
    const height = `${rect.height}px`;
    if (host.styleLeft !== left) {
      host.styleLeft = left;
      el.style.left = left;
    }
    if (host.styleTop !== top) {
      host.styleTop = top;
      el.style.top = top;
    }
    if (host.styleWidth !== width) {
      host.styleWidth = width;
      el.style.width = width;
    }
    if (host.styleHeight !== height) {
      host.styleHeight = height;
      el.style.height = height;
    }
    return true;
  };

  const tick = () => {
    const now = performance.now();
    try {
      for (const host of hostList.slice()) {
        if (!host.container.isConnected || !host.el.isConnected) {
          destroyHost(host.container);
          continue;
        }
        if (host.hidden) {
          if (now < host.hiddenCheckAt) continue;
          host.hiddenCheckAt = now + HIDDEN_POLL_MS;
        }
        const visible = positionHost(host, now);
        if (visible) {
          if (host.hidden) {
            host.hidden = false;
            host.wasHidden = true;
          }
          syncPlayback(host);
        } else if (!host.hidden) {
          host.hidden = true;
          host.hiddenCheckAt = now + HIDDEN_POLL_MS;
        }
      }
    } catch (error) {
      if (!loopWarned) {
        loopWarned = true;
        console.warn('[YTM-Immersion] am-lyrics bridge frame failed', error);
      }
    }
    if (!hostList.length) {
      rafId = 0;
    } else if (hostList.every((host) => host.hidden)) {
      // 全ホストが隠れている時は 60fps の rAF を回し続けず、
      // 250ms ごとのタイマで復帰だけ見張る。
      rafId = 0;
      hiddenTimer = setTimeout(() => {
        hiddenTimer = 0;
        if (hostList.length && !rafId) rafId = requestAnimationFrame(tick);
      }, HIDDEN_POLL_MS);
    } else {
      rafId = requestAnimationFrame(tick);
    }
  };

  const startTick = () => {
    if (hiddenTimer) {
      clearTimeout(hiddenTimer);
      hiddenTimer = 0;
    }
    if (!rafId && hostList.length) rafId = requestAnimationFrame(tick);
  };

  let bodyObserver = null;
  const wakeHosts = () => {
    for (const host of hostList) {
      host.hiddenCheckAt = 0;
      host.detailCheckedAt = -Infinity;
      host.rect = null;
      host.rectAt = -Infinity;
    }
    startTick();
  };
  window.addEventListener('resize', wakeHosts);

  const styleHost = async (host) => {
    await host.el.updateComplete;
    const shadow = host.el.shadowRoot;
    if (!shadow) return;
    if (!host.styled) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(HIDE_FOOTER + FAR_LINES + FULL_SIZE);
      shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
      host.styled = true;
    }
    if (!host.fadeBound) {
      const scroller = shadow.querySelector('.lyrics-container');
      if (scroller) {
        host.fadeBound = true;
        const fade = () => {
          host.el.style.setProperty('--lyrics-top-fade', `${Math.min(scroller.scrollTop, 80)}px`);
        };
        fade();
        scroller.addEventListener('scroll', fade, { passive: true });
      }
    }
  };

  const createHost = (container) => {
    const existing = hosts.get(container);
    if (existing) return existing;
    const el = document.createElement('am-lyrics');
    el.interpolate = true;
    el.autoScroll = true;
    el.highlightColor = '#ffffff';
    el.fontFamily = "'BitChord SF Pro Display', 'DM Sans', system-ui, sans-serif";
    el.className = 'bc-am-lyrics';
    el.setAttribute('data-full', '');
    el.style.maskImage = MASK;
    el.style.webkitMaskImage = MASK;
    el.style.position = 'fixed';
    el.style.zIndex = '1002';
    el.style.pointerEvents = 'auto';

    const host = {
      container,
      el,
      ttml: null,
      styled: false,
      fadeBound: false,
      video: null,
      videoSrc: '',
      offsetMs: 0,
      targetOffsetMs: 0,
      pausedMs: 0,
      lastMs: Number.NaN,
      lastRawMs: Number.NaN,
      seekGuardUntil: 0,
      paused: false,
      styleDisplay: '',
      styleLeft: '',
      styleTop: '',
      styleWidth: '',
      styleHeight: '',
      detailVisible: true,
      detailCheckedAt: -Infinity,
      rect: null,
      rectAt: -Infinity,
      resizeObserver: null,
      hidden: false,
      hiddenCheckAt: 0,
      wasHidden: false,
    };
    el.addEventListener('line-click', (event) => {
      const timestamp = event?.detail?.timestamp;
      if (typeof timestamp === 'number') {
        // am-lyrics has already scrolled to this line. Freeze the sync events
        // for a moment because the isolated LyricClock may still report the
        // pre-seek position; that stale offset is what pulled the active line
        // back after a click. The clock below keeps running from the media
        // element with the existing (still valid) offset, so nothing stalls.
        // Show the line that was actually pressed right now. am-lyrics only
        // assigns .active from currentTime on its next update, so waiting for
        // the media element alone would leave the old line highlighted until
        // the seek lands. The timestamp is lyric time, which is exactly what
        // am-lyrics' currentTime expects.
        host.pausedMs = timestamp;
        host.lastMs = timestamp;
        host.lastRawMs = Number.NaN;
        try { host.el.currentTime = Math.round(timestamp); } catch (_) {}
        host.seekGuardUntil = performance.now() + 900;
        container.dispatchEvent(new CustomEvent('ytm-am-line-click', { detail: timestamp }));
        // The isolated listener above has already written the media time, so
        // the carrier offset can be learned exactly here. Without this the
        // paused clock can land 1-2 ms before the clicked line's begin and
        // am-lyrics then shows no active line at all.
        const media = findVideo();
        if (media && Number.isFinite(media.currentTime)) {
          host.offsetMs = timestamp - media.currentTime * 1000;
          host.targetOffsetMs = host.offsetMs;
          host.pausedMs = timestamp;
        }
      }
    });
    // Mount inside the stage, not <body>: the stage's :hover is what reveals
    // the provider picker, and a body-level overlay would sit above the
    // wrapper's stacking context (or below it, depending on z-index) instead
    // of behaving as part of the lyrics panel. The stage is not transformed,
    // so its overflow:hidden does not clip this fixed-position child.
    (container.parentElement || document.body).appendChild(el);
    hosts.set(container, host);
    hostList.push(host);
    if (!bodyObserver && document.body) {
      try {
        const observer = new MutationObserver(wakeHosts);
        observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
        bodyObserver = observer;
      } catch (_) {
        bodyObserver = null; /* observer is only a wake-up hint */
      }
    }
    if (typeof ResizeObserver !== 'undefined') {
      try {
        const resizeObserver = new ResizeObserver(() => {
          host.rect = null;
          host.rectAt = -Infinity;
          host.detailCheckedAt = -Infinity;
          host.hiddenCheckAt = 0;
          startTick();
        });
        resizeObserver.observe(container);
        host.resizeObserver = resizeObserver;
      } catch (_) { /* resize observer is only a wake-up hint */ }
    }
    startTick();
    positionHost(host);
    styleHost(host);
    return host;
  };

  const destroyHost = (container) => {
    const host = hosts.get(container);
    if (!host) return;
    hosts.delete(container);
    const index = hostList.indexOf(host);
    if (index >= 0) hostList.splice(index, 1);
    if (host.resizeObserver) {
      try { host.resizeObserver.disconnect(); } catch (_) {}
      host.resizeObserver = null;
    }
    host.el.remove();
    host.video = null;
    host.ttml = null;
    host.rect = null;
    if (!hostList.length) {
      if (bodyObserver) {
        try { bodyObserver.disconnect(); } catch (_) {}
        bodyObserver = null;
      }
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (hiddenTimer) {
        clearTimeout(hiddenTimer);
        hiddenTimer = 0;
      }
    }
  };

  document.addEventListener(
    'ytm-am-create',
    (event) => {
      const container = event.target;
      if (!(container instanceof Element)) return;
      createHost(container);
      container.dispatchEvent(new CustomEvent('ytm-am-ready'));
    },
    true
  );

  document.addEventListener(
    'ytm-am-ttml',
    (event) => {
      const host = hosts.get(event.target);
      if (!host) return;
      const ttml = typeof event.detail === 'string' ? event.detail : '';
      if (host.ttml === ttml) return;
      host.ttml = ttml;
      host.el.ttml = ttml;
      styleHost(host);
      // The element starts its first fetch with an empty ttml as soon as it is
      // connected. If the TTML property lands while that fetch is in flight,
      // Lit's ttml change can be swallowed by the aborted run; parse explicitly
      // once the property is in place.
      setTimeout(() => {
        if (!host.el.isConnected || host.el.ttml !== ttml || host.el.lyrics) return;
        host.el.fetchLyrics?.();
      }, 0);
    },
    true
  );

  document.addEventListener(
    'ytm-am-sync',
    (event) => {
      const host = hosts.get(event.target);
      if (!host) return;
      let data;
      try {
        data = JSON.parse(event.detail);
      } catch {
        return;
      }
      if (!data || !Number.isFinite(data.ms)) return;
      // A line click owns the playhead until its seek settles. The isolated
      // loop may still be sampling the pre-click position, so do not let it
      // overwrite the clicked line during that window.
      if (performance.now() < (host.seekGuardUntil || 0)) {
        host.paused = !!data.paused;
        try { host.el.paused = host.paused; } catch (error) { /* keep the bridge alive */ }
        return;
      }
      const video = findVideo();
      if (!data.paused && video) {
        // Keep the offset, not the absolute reading: the media element keeps
        // advancing even when the isolated loop is throttled.
        host.targetOffsetMs = data.ms - video.currentTime * 1000;
        host.paused = false;
        return;
      }
      host.pausedMs = data.ms;
      host.paused = true;
      host.lastMs = data.ms;
      try {
        host.el.currentTime = Math.round(data.ms);
        host.el.paused = true;
      } catch (error) { /* keep the bridge alive */ }
    },
    true
  );

  document.addEventListener(
    'ytm-am-destroy',
    (event) => {
      destroyHost(event.target);
    },
    true
  );
})();
