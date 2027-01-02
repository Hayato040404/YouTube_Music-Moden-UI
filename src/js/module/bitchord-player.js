/**
 * BitChord/web FullScreenPlayer + LyricsPanel + VolumeControl UI & <am-lyrics> host
 * ported to Vanilla JS for YTM_Immersion.
 */
const BitChordPlayer = (() => {
  let moreMenuSeq = 0;
  const bridgeClickHandlers = new WeakMap();
  const LYRIC_FONT = "'BitChord SF Pro Display', 'DM Sans', system-ui, sans-serif";
  const tr = (key, fallback) => {
    try {
      if (typeof t === 'function') {
        const value = t(key);
        if (value && value !== key) return value;
      }
    } catch {}
    return fallback;
  };

  const HIDE_FOOTER = '.lyrics-footer { visibility: hidden !important; pointer-events: none !important; }';
  const FAR_LINES =
    '.lyrics-line:not(.active):not(.pre-active):not(.lyrics-activest):not(.post-active-line):not(.next-active-line)' +
    ':not(.prev-2):not(.prev-3):not(.next-2):not(.next-3):not(.lyrics-gap) { opacity: 0.46; }';
  const FULL_SIZE =
    ':host([data-full]) .lyrics-container { --lyplus-font-size-base: var(--bitchord-lyric-size, 34px);' +
    ' --am-lyrics-line-height: 1.2; --am-lyrics-line-spacing: calc(var(--bitchord-lyric-size, 34px) * 0.7);' +
    ' --lyrics-scroll-padding-top: 30%; --am-lyrics-inline-padding: 0px; }';

  const svgIcon = (viewBox, paths, size = 24, extra = '') =>
    `<svg width="${size}" height="${size}" viewBox="${viewBox}" fill="currentColor" aria-hidden="true" ${extra}>${paths
      .map((d) => `<path d="${d}"/>`)
      .join('')}</svg>`;

  const strokeIcon = (paths, size = 18, strokeWidth = 2) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

  const TRANSPORT = '2 0 28 28';
  const SPEAKER = 'm23.477 39.911c1.4129 0 2.431-1.0389 2.431-2.431v-33.141c0-1.3921-1.0181-2.5349-2.4726-2.5349-1.0181 0-1.7038 0.43634-2.805 1.4752l-9.2046 8.6644c-0.14545 0.12464-0.31166 0.18698-0.51945 0.18698h-6.2126c-2.9297 0-4.5088 1.5999-4.5088 4.7374v8.0411c0 3.1167 1.5791 4.7166 4.5088 4.7166h6.2126c0.20779 0 0.374 0.06234 0.51945 0.18698l9.2046 8.7475c0.99732 0.93501 1.8285 1.3506 2.8466 1.3506z';
  const WAVES = [
    'm34.864 29.959c0.70647 0.49868 1.7246 0.35323 2.3271-0.47787 1.6205-2.1817 2.5971-5.3815 2.5971-8.6436 0-3.2621-0.9766-6.4411-2.5971-8.6436-0.60255-0.83111-1.5999-0.97655-2.3271-0.49868-0.89345 0.62336-1.0181 1.683-0.35319 2.5765 1.2051 1.6207 1.9323 4.0932 1.9323 6.5658 0 2.4726-0.76881 4.9451-1.9531 6.5866-0.62332 0.89345-0.51945 1.9116 0.374 2.5349z',
    'm43.154 35.569c0.81021 0.54023 1.8077 0.33245 2.3894-0.49867 2.7426-3.8231 4.3426-8.9137 4.3426-14.233 0-5.3399-1.5583-10.451-4.3426-14.254-0.60255-0.81034-1.5791-1.0181-2.3894-0.47787-0.78979 0.54021-0.91447 1.5583-0.29106 2.4518 2.2647 3.3245 3.6779 7.6878 3.6779 12.28s-1.3923 8.9969-3.6779 12.28c-0.60255 0.89345-0.49872 1.9116 0.29106 2.4518z',
    'm51.527 41.241c0.76894 0.51945 1.7872 0.31166 2.3898-0.54021 3.8438-5.423 6.0255-12.446 6.0255-19.864s-2.2443-14.42-6.0255-19.864c-0.60255-0.87268-1.6209-1.0805-2.3898-0.54021-0.78936 0.56098-0.91404 1.5791-0.31149 2.4518 3.3451 4.9244 5.423 11.241 5.423 17.952 0 6.7113-1.9945 13.132-5.423 17.952-0.60255 0.87268-0.47787 1.8908 0.31149 2.4518z',
  ];

  const ICONS = {
    play: (size = 48) => svgIcon(TRANSPORT, ['M10.345 23.287c.415 0 .763-.15 1.22-.407l12.742-7.404c.838-.481 1.178-.855 1.178-1.46 0-.599-.34-.972-1.178-1.462L11.565 5.158c-.457-.265-.805-.407-1.22-.407-.789 0-1.345.606-1.345 1.57V21.71c0 .971.556 1.577 1.345 1.577z'], size),
    pause: (size = 48) => svgIcon(TRANSPORT, ['M13.293 22.772c.955 0 1.436-.481 1.436-1.436V6.677c0-.98-.481-1.427-1.436-1.427h-2.457c-.954 0-1.436.473-1.436 1.427v14.66c-.008.954.473 1.435 1.436 1.435h2.457zm7.87 0c.954 0 1.427-.481 1.427-1.436V6.677c0-.98-.473-1.427-1.428-1.427h-2.465c-.955 0-1.428.473-1.428 1.427v14.66c0 .954.473 1.435 1.428 1.435h2.465z'], size),
    forward: (size = 40) => svgIcon(TRANSPORT, ['M18.14 20.68c.365 0 .672-.107 1.038-.323l8.508-4.997c.623-.365.938-.814.938-1.37 0-.564-.307-.988-.938-1.361l-8.508-4.997c-.366-.216-.68-.324-1.046-.324-.73 0-1.337.556-1.337 1.569v4.773c-.108-.399-.406-.73-.904-1.021L7.382 7.632c-.357-.216-.672-.324-1.037-.324-.73 0-1.345.556-1.345 1.569v10.235c0 1.013.614 1.569 1.345 1.569.365 0 .68-.108 1.037-.324l8.509-4.997c.49-.29.796-.631.904-1.038v4.79c0 1.013.615 1.569 1.345 1.569z'], size),
    backward: (size = 40) => svgIcon(TRANSPORT, ['M18.14 20.68c.365 0 .672-.107 1.038-.323l8.508-4.997c.623-.365.938-.814.938-1.37 0-.564-.307-.988-.938-1.361l-8.508-4.997c-.366-.216-.68-.324-1.046-.324-.73 0-1.337.556-1.337 1.569v4.773c-.108-.399-.406-.73-.904-1.021L7.382 7.632c-.357-.216-.672-.324-1.037-.324-.73 0-1.345.556-1.345 1.569v10.235c0 1.013.614 1.569 1.345 1.569.365 0 .68-.108 1.037-.324l8.509-4.997c.49-.29.796-.631.904-1.038v4.79c0 1.013.615 1.569 1.345 1.569z'], size, 'style="transform:scaleX(-1)"'),
    shuffle: (size = 30) => svgIcon(TRANSPORT, ['M20.767 20.44a.81.81 0 00.49-.183l2.58-2.174c.316-.266.316-.681 0-.955l-2.58-2.183a.81.81 0 00-.49-.183c-.415 0-.673.258-.673.673v1.245h-1.162c-.739 0-1.195-.233-1.718-.847l-1.527-1.801 1.527-1.81c.54-.63.946-.847 1.677-.847h1.203v1.279c0 .407.258.664.673.664a.801.801 0 00.49-.174l2.58-2.175c.316-.266.316-.69 0-.955l-2.58-2.183a.761.761 0 00-.49-.183c-.415 0-.673.258-.673.665v1.386h-1.212c-1.228 0-1.992.34-2.863 1.386l-1.412 1.668-1.469-1.751c-.805-.946-1.569-1.303-2.747-1.303H8.896c-.53 0-.896.348-.896.838s.365.838.896.838h1.437c.697 0 1.162.225 1.685.847l1.519 1.801-1.52 1.81c-.53.623-.954.847-1.643.847H8.896c-.53 0-.896.348-.896.838s.365.838.896.838h1.536c1.179 0 1.901-.356 2.706-1.303l1.478-1.751 1.444 1.718c.822.98 1.627 1.336 2.822 1.336h1.212v1.412c0 .415.258.672.673.672z'], size),
    repeat: (size = 30) => svgIcon(TRANSPORT, ['M9.545 14.272a.856.856 0 00.863-.855v-.448c0-1.004.706-1.677 1.785-1.677h5.005v1.362c0 .407.258.664.673.664a.745.745 0 00.49-.183l2.581-2.166c.316-.266.316-.69 0-.955l-2.581-2.183a.745.745 0 00-.49-.183c-.415 0-.672.258-.672.665v1.294h-4.881c-2.217 0-3.628 1.254-3.628 3.213v.597c0 .474.382.855.855.855zm4.864 5.952c.407 0 .664-.257.664-.664v-1.303h4.881c2.225 0 3.628-1.254 3.628-3.213v-.597a.854.854 0 10-1.71 0v.448c0 1.004-.714 1.677-1.793 1.677h-5.006v-1.353c0-.407-.257-.664-.664-.664a.767.767 0 00-.498.182l-2.573 2.175c-.324.257-.315.68 0 .946l2.573 2.192a.807.807 0 00.498.174z'], size),
    repeatOne: (size = 30) => svgIcon(TRANSPORT, ['M22.752 12.313c.473 0 .747-.257.747-.771V8.503c0-.54-.357-.904-.888-.904-.44 0-.698.14-1.038.398l-.838.656c-.2.15-.266.299-.266.473 0 .257.19.465.498.465.133 0 .24-.042.349-.125l.614-.514h.058v2.59c0 .514.274.771.764.771zm-13.207 1.96a.84.84 0 00.863-.856v-.448c0-1.004.706-1.677 1.785-1.677h3.403v1.362c0 .407.258.664.673.664a.745.745 0 00.49-.183l2.581-2.166c.316-.266.316-.69 0-.955L16.76 7.831a.745.745 0 00-.49-.183c-.415 0-.673.258-.673.665v1.294h-3.278c-2.217 0-3.628 1.254-3.628 3.213v.597c0 .49.374.855.855.855zm4.864 5.951c.407 0 .664-.257.664-.664v-1.303h4.881c2.225 0 3.628-1.254 3.628-3.213v-.597a.838.838 0 00-.855-.855.833.833 0 00-.855.855v.448c0 1.004-.714 1.677-1.793 1.677h-5.006v-1.353c0-.407-.257-.664-.664-.664a.767.767 0 00-.498.182l-2.573 2.175c-.324.257-.315.68 0 .946l2.573 2.192a.807.807 0 00.498.174z'], size),
    upNext: (size = 18) => svgIcon('0 0 18 18', ['M2.634 5.537a.906.906 0 1 0 0-1.813.906.906 0 1 0 0 1.813m3.192-.325h9.865a.576.576 0 0 0 .585-.578.58.58 0 0 0-.585-.585H5.826a.574.574 0 0 0-.585.585c0 .325.253.578.585.578M2.634 9.906c.506 0 .91-.404.91-.91a.906.906 0 0 0-.91-.91.906.906 0 0 0-.91.91c0 .506.405.91.91.91m3.192-.325h9.865a.582.582 0 1 0 0-1.162H5.826a.57.57 0 0 0-.585.577c0 .325.253.585.585.585m-3.192 4.694a.91.91 0 1 0-.001-1.82.91.91 0 0 0 0 1.82zm3.192-.332h9.865a.576.576 0 0 0 .585-.577.58.58 0 0 0-.585-.585H5.826a.574.574 0 0 0-.585.585c0 .324.253.577.585.577'], size),
    lyrics: (size = 18) => svgIcon('0 0 64 64', ['M18.53 62.724c1.764 0 3.115-.81 5.257-2.707l9.816-8.638h16.62c8.72 0 13.777-5.152 13.777-13.777V15.053c0-8.625-5.056-13.777-13.777-13.777H13.777C5.057 1.276 0 6.42 0 15.053v22.549c0 8.633 5.27 13.777 13.456 13.777h1.016v6.793c0 2.812 1.511 4.552 4.057 4.552zm1.57-7.16v-8.11c0-1.81-.805-2.485-2.486-2.485h-3.55c-5.165 0-7.654-2.603-7.654-7.654V15.34c0-5.033 2.489-7.632 7.654-7.632h35.872c5.149 0 7.654 2.599 7.654 7.632v21.975c0 5.051-2.505 7.654-7.654 7.654H33.188c-1.835 0-2.702.33-4.012 1.65zm-2.212-32.177c0 3.398 2.156 5.936 5.388 5.936 1.361 0 2.592-.302 3.372-1.263h.385c-.868 2.231-3 3.845-5.303 4.4-.95.243-1.327.737-1.327 1.425 0 .8.658 1.36 1.51 1.36 3.174 0 8.8-3.775 8.8-10.6 0-4.138-2.602-7.336-6.588-7.336-3.576 0-6.237 2.518-6.237 6.078m15.663 0c0 3.398 2.134 5.936 5.387 5.936 1.34 0 2.593-.302 3.373-1.263h.39c-.865 2.231-3.023 3.845-5.308 4.4-.947.243-1.327.737-1.327 1.425 0 .8.636 1.36 1.51 1.36 3.178 0 8.779-3.775 8.779-10.6 0-4.138-2.577-7.336-6.567-7.336-3.577 0-6.237 2.518-6.237 6.078'], size),
    lyricsActive: (size = 18) => svgIcon('0 0 64 64', ['M17.347 62.821c1.254 0 2.21-.572 3.705-1.933L31.78 51.26h18.443C58.943 51.26 64 46.13 64 37.504V14.956C64 6.33 58.944 1.179 50.223 1.179H13.777C5.057 1.179 0 6.322 0 14.956v22.548C0 46.137 5.27 51.26 13.456 51.26h.994v8.327c0 1.97 1.095 3.235 2.897 3.235zm-.108-39.64c0-3.71 2.79-6.37 6.53-6.37 4.18 0 6.89 3.383 6.89 7.694 0 7.102-5.871 11.086-9.19 11.086-.917 0-1.596-.593-1.596-1.43 0-.742.387-1.242 1.403-1.474 2.4-.587 4.629-2.31 5.53-4.606h-.407c-.823.983-2.108 1.318-3.512 1.318-3.417 0-5.648-2.669-5.648-6.217zm16.387 0c0-3.71 2.77-6.37 6.508-6.37 4.18 0 6.912 3.383 6.912 7.694 0 7.102-5.871 11.086-9.179 11.086-.928 0-1.617-.593-1.617-1.43 0-.742.39-1.242 1.392-1.474 2.436-.587 4.654-2.31 5.551-4.606h-.407c-.823.983-2.108 1.318-3.523 1.318-3.405 0-5.637-2.669-5.637-6.217z'], size),
    star: (size = 18) => svgIcon('0 0 64 64', ['M13.559 60.051c1.102.86 2.5.565 4.166-.645l14.218-10.455L46.19 59.406c1.666 1.21 3.037 1.505 4.166.645 1.102-.833 1.344-2.204.672-4.166l-5.618-16.718 14.353-10.32c1.666-1.183 2.338-2.42 1.908-3.764-.43-1.29-1.693-1.935-3.763-1.908l-17.605.108-5.348-16.8C34.308 4.496 33.34 3.5 31.944 3.5c-1.372 0-2.34.995-2.984 2.984L23.61 23.283l-17.605-.108c-2.07-.027-3.333.618-3.763 1.908-.457 1.344.242 2.58 1.909 3.763l14.352 10.321-5.617 16.718c-.672 1.962-.43 3.333.672 4.166Zm3.87-5.321c-.054-.054-.027-.081 0-.242l5.349-15.374c.376-1.049.161-1.882-.78-2.527L8.613 27.341c-.134-.08-.161-.134-.134-.215.027-.08.08-.08.242-.08l16.26.295c1.103.027 1.802-.43 2.151-1.532l4.677-15.562c.027-.162.08-.215.134-.215.08 0 .135.053.162.215l4.676 15.562c.35 1.102 1.048 1.559 2.15 1.532l16.261-.296c.162 0 .216 0 .243.081.027.08-.027.134-.135.215l-13.385 9.246c-.94.645-1.156 1.478-.78 2.527l5.35 15.374c.026.161.053.188 0 .242-.055.08-.135.026-.243-.054l-12.928-9.864c-.86-.672-1.855-.672-2.715 0l-12.928 9.864c-.107.08-.188.134-.242.054Z'], size),
    starFilled: (size = 18) => svgIcon('0 0 64 64', ['M13.559 60.051c1.102.86 2.5.565 4.166-.645l14.218-10.455L46.19 59.406c1.666 1.21 3.037 1.505 4.166.645 1.102-.833 1.344-2.204.672-4.166l-5.618-16.718 14.353-10.32c1.666-1.183 2.338-2.42 1.908-3.764-.43-1.29-1.693-1.935-3.763-1.908l-17.605.108-5.348-16.8C34.308 4.496 33.34 3.5 31.944 3.5c-1.372 0-2.34.995-2.984 2.984L23.61 23.283l-17.605-.108c-2.07-.027-3.333.618-3.763 1.908-.457 1.344.242 2.58 1.909 3.763l14.352 10.321-5.617 16.718c-.672 1.962-.43 3.333.672 4.166Z'], size),
    volume: (level, size = 18) => {
      const shown = level === 0 ? 0 : level < 1 / 3 ? 1 : level < 2 / 3 ? 2 : 3;
      return `<svg width="${size}" height="${size}" viewBox="0 0 64 64" fill="currentColor" aria-hidden="true"><path transform="translate(2,11.149)" d="${SPEAKER}"/>${WAVES.map(
        (d, i) => `<path transform="translate(2,11.149)" d="${d}" opacity="${i < shown ? 1 : 0.25}"/>`
      ).join('')}</svg>`;
    },
    close: (size = 20) => strokeIcon('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>', size),
    maximize: (size = 18) => strokeIcon('<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>', size),
    minimize: (size = 18) => strokeIcon('<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>', size),
    chevronDown: (size = 14) => strokeIcon('<path d="m6 9 6 6 6-6"/>', size),
    settings: (size = 16) => strokeIcon('<path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>', size),
    upload: (size = 16) => strokeIcon('<path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3"/>', size),
    pip: (size = 16) => strokeIcon('<path d="M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h4"/><rect width="10" height="7" x="12" y="13" rx="2"/>', size),
    more: (size = 16) => strokeIcon('<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>', size),
  };

  const formatClock = (seconds) => {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const s = Math.floor(seconds);
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  const createEl = (tag, cls = '', html = '') => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (html) el.innerHTML = html;
    return el;
  };

  /**
   * Mounts and manages the <am-lyrics> Web Component inside `container`.
   */
  const createAmLyricsHost = (container, { onSeek } = {}) => {
    // On YouTube Music, <am-lyrics> can only live in the MAIN world (see
    // src/js/vendor/am-lyrics-bridge.js); elsewhere create it directly.
    const useBridge = document.documentElement.dataset.ytmAmBridge === '1';
    let clock = new LyricClock(0);
    let lastPaused = true;
    let lastDiscontinuity = 0;
    let currentTtml = '';
    let fadeBound = false;
    let el = null;

    const onLineClick = (event) => {
      const detail = event?.detail;
      const ts = typeof detail === 'number' ? detail : detail?.timestamp;
      if (typeof ts === 'number' && typeof onSeek === 'function') {
        onSeek(ts / 1000);
      }
    };

    if (useBridge) {
      const previousHandler = bridgeClickHandlers.get(container);
      if (previousHandler) container.removeEventListener('ytm-am-line-click', previousHandler);
      container.addEventListener('ytm-am-line-click', onLineClick);
      bridgeClickHandlers.set(container, onLineClick);
      const findBridgeHost = () => {
        const scope = container.parentElement || document;
        return scope.querySelector('am-lyrics.bc-am-lyrics') || document.querySelector('am-lyrics.bc-am-lyrics');
      };
      el = findBridgeHost();
      if (!el) {
        container.dispatchEvent(new CustomEvent('ytm-am-create', { bubbles: true }));
        el = findBridgeHost();
      }
    } else {
      el = document.createElement('am-lyrics');
      el.interpolate = true;
      el.autoScroll = true;
      el.highlightColor = '#ffffff';
      el.fontFamily = LYRIC_FONT;
      el.className = 'bc-am-lyrics';
      el.setAttribute('data-full', '');
      el.addEventListener('line-click', onLineClick);
      container.replaceChildren(el);
    }

    const applyShadowStyles = () => {
      if (useBridge || !el) return;
      Promise.resolve(el.updateComplete).then(() => {
        const root = el.shadowRoot;
        if (!root) return;
        if (!root._bcStyled) {
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(HIDE_FOOTER + FAR_LINES + FULL_SIZE);
          root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
          root._bcStyled = true;
        }
        if (!fadeBound) {
          const scroller = root.querySelector('.lyrics-container');
          if (scroller) {
            fadeBound = true;
            const fade = () => {
              container.style.setProperty('--lyrics-top-fade', `${Math.min(scroller.scrollTop, 80)}px`);
            };
            fade();
            scroller.addEventListener('scroll', fade, { passive: true });
          }
        }
      });
    };
    applyShadowStyles();

    // The bridge reads the media element and runs its own 60fps clock; sync
    // events only need to teach it the carrier offset. Sending a serialized
    // event every frame was redundant, so playing updates are throttled to
    // ~10Hz while pauses and large jumps still go through immediately.
    const BRIDGE_SYNC_MIN_MS = 100;
    const BRIDGE_PAUSED_SYNC_MIN_MS = 500;
    let lastBridgePushAt = -Infinity;
    let lastBridgePushMs = Number.NaN;
    let lastBridgePushPaused = null;
    const pushSync = (ms, paused) => {
      if (useBridge) {
        const now = performance.now();
        if (!paused) {
          if (now - lastBridgePushAt < BRIDGE_SYNC_MIN_MS && Math.abs(ms - lastBridgePushMs) <= 250) return;
        } else if (lastBridgePushPaused === true && ms === lastBridgePushMs && now - lastBridgePushAt < BRIDGE_PAUSED_SYNC_MIN_MS) {
          return;
        }
        lastBridgePushAt = now;
        lastBridgePushMs = ms;
        lastBridgePushPaused = !!paused;
        container.dispatchEvent(
          new CustomEvent('ytm-am-sync', { detail: JSON.stringify({ ms, paused }) })
        );
      } else if (el) {
        el.currentTime = ms;
        el.paused = !!paused;
      }
    };

    return {
      element: el,
      setTtml(ttml) {
        if (currentTtml === ttml) return;
        currentTtml = ttml || '';
        if (useBridge) {
          container.dispatchEvent(new CustomEvent('ytm-am-ttml', { detail: currentTtml }));
        } else if (el) {
          el.ttml = currentTtml;
          applyShadowStyles();
        }
      },
      sync(timeSec, isPlaying, discontinuity = 0) {
        const ms = Math.max(0, Math.round((Number.isFinite(timeSec) ? timeSec : 0) * 1000));
        const now = performance.now();
        if (!isPlaying) {
          if (!lastPaused) {
            clock.hold(ms, now);
            lastPaused = true;
          } else {
            clock.displayedMs = ms;
          }
          pushSync(ms, true);
          return;
        }
        if (lastPaused) {
          clock.restart();
          lastPaused = false;
        }
        if (discontinuity !== lastDiscontinuity) {
          lastDiscontinuity = discontinuity;
        }
        pushSync(clock.frame(now, ms, now, discontinuity), false);
      },
      resetClock(startSec = 0) {
        clock = new LyricClock(Math.max(0, startSec * 1000));
        lastPaused = true;
        lastBridgePushAt = -Infinity;
        lastBridgePushMs = Number.NaN;
        lastBridgePushPaused = null;
      },
      destroy() {
        if (useBridge) {
          if (bridgeClickHandlers.get(container) === onLineClick) {
            container.removeEventListener('ytm-am-line-click', onLineClick);
            bridgeClickHandlers.delete(container);
          }
          container.dispatchEvent(new CustomEvent('ytm-am-destroy', { bubbles: true }));
        } else if (el) {
          el.removeEventListener('line-click', onLineClick);
          el.remove();
        }
      },
    };
  };

  /**
   * Builds and wires BitChord/web's FullScreenPlayer chrome inside `wrapper`:
   * - Four corner buttons (Close, Fullscreen, Lyrics toggle, UpNext + Volume)
   * - Scrubber + Transport inside `leftCol`
   * - ProviderPicker header above lyrics in `lyricsStage`
   * - Up Next column in `wrapper`
   */
  const attachFullScreenChrome = ({
    wrapper,
    leftCol,
    metaRow,
    lyricsStage,
    onClose,
    onOpenSourceMenu,
    onTogglePip,
    onUploadLyrics,
    onOpenSettings,
    onOpenLyricsCard,
    onOpenSwitchVersion,
    onOpenSummary,
    onOpenReplay,
    onSyncQueue,
    getPlaybackOffset,
    getPlaybackDuration,
  }) => {
    let panel = 'lyrics'; // 'lyrics' | 'queue' | null
    let draggingFraction = null;
    let volumeOpen = false;
    let rafId = 0;

    // YTM の連続再生では曲が変わっても video.currentTime が 0 に戻らず、
    // そのまま進み続けることがある。また video.duration は曲ごとの長さでは
    // なく、先読みした次の曲の分まで伸びる。歌詞側と同じ「この曲が始まった
    // video 時刻」を引くのは経過時間だけで、曲の長さは歌詞側の曲別 duration
    // (getPlaybackDuration)を使う。
    const playbackOffset = (v) => {
      const wanted = Number(typeof getPlaybackOffset === 'function' ? getPlaybackOffset() : 0) || 0;
      return (v && wanted > 0 && v.currentTime < wanted) ? 0 : wanted;
    };
    const localDuration = (v) => {
      if (typeof getPlaybackDuration === 'function') {
        const bridged = Number(getPlaybackDuration());
        return Number.isFinite(bridged) && bridged > 0 ? bridged : 0;
      }
      if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return 0;
      return v.duration;
    };

    wrapper.setAttribute('data-full-screen', '');
    wrapper.setAttribute('data-panel', panel);

    // ---- Corner buttons ---------------------------------------------------
    const closeBtn = createEl('button', 'bc-corner bc-corner-tl', ICONS.close(20));
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', tr('bc_close', 'Close'));
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClose?.();
    });

    const fsBtn = createEl('button', 'bc-corner bc-corner-tr', ICONS.maximize(18));
    fsBtn.type = 'button';
    const fsLabel = (active) => (active ? tr('bc_fullscreen_exit', 'Exit full screen') : tr('bc_fullscreen_enter', 'Enter full screen'));
    fsBtn.setAttribute('aria-label', fsLabel(false));
    if (!document.fullscreenEnabled) fsBtn.style.display = 'none';
    let lastFsActive = null;
    const syncFsIcon = () => {
      const active = document.fullscreenElement !== null;
      if (active === lastFsActive) return;
      lastFsActive = active;
      fsBtn.innerHTML = active ? ICONS.minimize(18) : ICONS.maximize(18);
      fsBtn.setAttribute('aria-label', fsLabel(active));
    };
    fsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      } else {
        document.documentElement.requestFullscreen().catch(() => {});
      }
    });
    document.addEventListener('fullscreenchange', syncFsIcon);
    syncFsIcon();

    const lyricsToggleBtn = createEl('button', 'bc-corner bc-corner-bl', ICONS.lyricsActive(18));
    lyricsToggleBtn.type = 'button';
    lyricsToggleBtn.setAttribute('aria-label', tr('bc_lyrics', 'Lyrics'));
    lyricsToggleBtn.setAttribute('aria-pressed', 'true');

    // Bottom-right: Up Next + VolumeControl
    const brGroup = createEl('div', 'bc-corner-br');
    const upNextBtn = createEl('button', 'bc-chrome-btn bc-fade-for-volume', ICONS.upNext(18));
    upNextBtn.type = 'button';
    upNextBtn.setAttribute('aria-label', tr('bc_up_next', 'Up Next'));
    upNextBtn.setAttribute('aria-pressed', 'false');

    const volWrap = createEl('span', 'bc-volume-wrap');
    const volSlider = document.createElement('input');
    volSlider.type = 'range';
    volSlider.className = 'bc-volume-slider';
    volSlider.min = '0';
    volSlider.max = '1';
    volSlider.step = '0.01';
    volSlider.setAttribute('aria-label', tr('fb_volume', 'Volume'));
    volSlider.tabIndex = -1;

    const volBtn = createEl('button', 'bc-chrome-btn', ICONS.volume(1, 18));
    volBtn.type = 'button';
    volBtn.setAttribute('aria-label', tr('fb_mute', 'Mute'));
    volWrap.append(volSlider, volBtn);
    brGroup.append(upNextBtn, volWrap);

    const setVolumeOpen = (open) => {
      volumeOpen = !!open;
      brGroup.toggleAttribute('data-volume-open', volumeOpen);
      volSlider.toggleAttribute('data-open', volumeOpen);
      volSlider.tabIndex = volumeOpen ? 0 : -1;
    };
    volBtn.addEventListener('pointerenter', () => setVolumeOpen(true));
    volBtn.addEventListener('focus', () => setVolumeOpen(true));
    brGroup.addEventListener('pointerleave', () => setVolumeOpen(false));
    brGroup.addEventListener('focusout', (e) => {
      if (!brGroup.contains(e.relatedTarget)) setVolumeOpen(false);
    });

    let lastVolumeLevel = null;
    let lastVolumeMuted = null;
    let lastVolumeIconBin = -1;
    const syncVolumeUi = (v = document.querySelector('video')) => {
      const muted = v ? v.muted : false;
      const level = v && typeof PlayerBar?.controls?.volumeToLevel === 'function'
        ? (muted ? 0 : PlayerBar.controls.volumeToLevel(v.volume))
        : (v && !muted ? v.volume : 0);
      if (level !== lastVolumeLevel) {
        lastVolumeLevel = level;
        volSlider.value = String(level);
        volSlider.style.setProperty('--fill', `${Math.round(level * 100)}%`);
        const iconBin = level === 0 ? 0 : level < 1 / 3 ? 1 : level < 2 / 3 ? 2 : 3;
        if (iconBin !== lastVolumeIconBin) {
          lastVolumeIconBin = iconBin;
          volBtn.innerHTML = ICONS.volume(level, 18);
        }
      }
      if (muted !== lastVolumeMuted) {
        lastVolumeMuted = muted;
        volBtn.setAttribute('aria-pressed', String(muted));
        volBtn.setAttribute('aria-label', muted ? tr('fb_unmute', 'Unmute') : tr('fb_mute', 'Mute'));
      }
    };

    volSlider.addEventListener('input', () => {
      const lvl = Number(volSlider.value);
      if (typeof PlayerBar?.controls?.setVolumeLevel === 'function') {
        PlayerBar.controls.setVolumeLevel(lvl);
      } else {
        const v = document.querySelector('video');
        if (v) {
          v.muted = lvl <= 0.01;
          v.volume = lvl;
        }
      }
      syncVolumeUi();
    });
    volBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof PlayerBar?.controls?.toggleMute === 'function') {
        PlayerBar.controls.toggleMute();
      } else {
        const v = document.querySelector('video');
        if (v) v.muted = !v.muted;
      }
      syncVolumeUi();
    });
    volWrap.addEventListener('wheel', (e) => {
      const v = document.querySelector('video');
      if (!v) return;
      const cur = v.muted ? 0 : (PlayerBar?.controls?.volumeToLevel ? PlayerBar.controls.volumeToLevel(v.volume) : v.volume);
      const step = e.deltaY < 0 ? 0.05 : -0.05;
      const next = Math.min(1, Math.max(0, cur + step));
      if (next === cur) return;
      e.preventDefault();
      setVolumeOpen(true);
      if (typeof PlayerBar?.controls?.setVolumeLevel === 'function') {
        PlayerBar.controls.setVolumeLevel(next);
      } else {
        v.muted = next <= 0.01;
        v.volume = next;
      }
      syncVolumeUi();
    }, { passive: false });

    // ---- Meta action buttons (Like + More menu for YTM_Immersion tools) --
    const metaActions = createEl('div', 'bc-meta-actions');
    const likeBtn = createEl('button', 'bc-action-circle', ICONS.star(18));
    likeBtn.type = 'button';
    likeBtn.setAttribute('aria-label', tr('bc_favorite', 'Favorite'));
    likeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      // PlayerBar は新しいバー(like-button-view-model)も含めて、いま使って
      // いるバーから ☆ を探す。旧バーが残っている作りで、更新の止まった
      // 方を押してしまわないように、まずこちらへ任せる。
      if (typeof PlayerBar !== 'undefined' && typeof PlayerBar.toggleLike === 'function' && PlayerBar.toggleLike()) {
        return;
      }
      const ytmLike = document.querySelector('ytmusic-player-bar ytmusic-like-button-renderer #button-shape-like button, ytmusic-like-button-renderer button[aria-label*="Like"], ytmusic-like-button-renderer button[aria-label*="高評価"]');
      if (ytmLike) ytmLike.click();
    });

    const moreBtn = createEl('button', 'bc-action-circle', ICONS.more(16));
    moreBtn.type = 'button';
    moreBtn.setAttribute('aria-label', tr('bc_more', 'More'));
    moreBtn.setAttribute('aria-haspopup', 'menu');
    moreBtn.setAttribute('aria-expanded', 'false');

    const moreMenu = createEl('div', 'bc-popover-menu');
    moreMenu.setAttribute('role', 'menu');
    moreMenu.hidden = true;
    moreMenuSeq += 1;
    moreMenu.id = `bc-more-menu-${moreMenuSeq}`;
    moreBtn.setAttribute('aria-controls', moreMenu.id);
    const setMoreMenuOpen = (open) => {
      moreMenu.hidden = !open;
      moreBtn.setAttribute('aria-expanded', String(!moreMenu.hidden));
    };
    const addMenuItem = (label, fn) => {
      const item = createEl('button', 'bc-popover-item');
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.textContent = label;
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        setMoreMenuOpen(false);
        fn?.(e);
      });
      moreMenu.appendChild(item);
      return item;
    };
    const cardItem = addMenuItem(tr('bc_lyric_card', 'Lyric Card'), () => onOpenLyricsCard?.());
    const switchItem = addMenuItem(tr('bc_switch_version', 'Switch Version'), () => onOpenSwitchVersion?.(moreBtn));
    const summaryItem = addMenuItem(tr('bc_track_summary', 'Track Summary'), () => onOpenSummary?.());
    const replayItem = addMenuItem(tr('btn_replay', 'Daily Replay'), () => onOpenReplay?.());
    addMenuItem(tr('settings_title', 'Settings'), () => onOpenSettings?.());

    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setMoreMenuOpen(moreMenu.hidden);
    });
    const onDocumentClick = (e) => {
      if (!moreMenu.hidden && !moreMenu.contains(e.target) && !moreBtn.contains(e.target)) {
        setMoreMenuOpen(false);
      }
    };
    document.addEventListener('click', onDocumentClick);
    const getMenuItems = () =>
      Array.from(moreMenu.querySelectorAll('.bc-popover-item:not([hidden])'));
    const onMoreMenuKeydown = (e) => {
      if (e.key === 'Escape' && !moreMenu.hidden) {
        e.preventDefault();
        e.stopPropagation();
        setMoreMenuOpen(false);
        moreBtn.focus();
        return;
      }
      const items = getMenuItems();
      if (!moreMenu.hidden) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
          if (!items.length) return;
          e.preventDefault();
          e.stopPropagation();
          const current = items.indexOf(document.activeElement);
          let nextIndex;
          if (e.key === 'Home') nextIndex = 0;
          else if (e.key === 'End') nextIndex = items.length - 1;
          else if (current === -1) nextIndex = e.key === 'ArrowDown' ? 0 : items.length - 1;
          else nextIndex = (current + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
          items[nextIndex].focus();
        } else if (e.key === 'Tab') {
          setMoreMenuOpen(false);
        }
        return;
      }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.target === moreBtn) {
        if (!items.length) return;
        e.preventDefault();
        e.stopPropagation();
        setMoreMenuOpen(true);
        (e.key === 'ArrowDown' ? items[0] : items[items.length - 1]).focus();
      }
    };
    metaActions.addEventListener('keydown', onMoreMenuKeydown);
    metaActions.append(likeBtn, moreBtn, moreMenu);
    metaRow.appendChild(metaActions);

    // ---- Scrubber ---------------------------------------------------------
    const scrubber = createEl('div', 'bc-scrubber');
    const hitArea = createEl('div', 'bc-scrubber-hit');
    hitArea.setAttribute('role', 'slider');
    hitArea.tabIndex = 0;
    hitArea.setAttribute('aria-label', tr('fb_seek', 'Seek'));
    hitArea.setAttribute('aria-valuemin', '0');
    hitArea.setAttribute('aria-valuemax', '100');
    hitArea.setAttribute('aria-valuenow', '0');
    const trackBg = createEl('div', 'bc-scrubber-track');
    const barFill = createEl('div', 'bc-scrubber-fill');
    trackBg.appendChild(barFill);
    hitArea.appendChild(trackBg);
    const timesRow = createEl('div', 'bc-scrubber-times');
    const elapsedEl = createEl('span', 'bc-time-elapsed');
    elapsedEl.textContent = '0:00';
    const remainingEl = createEl('span', 'bc-time-remaining');
    remainingEl.textContent = '-0:00';
    timesRow.append(elapsedEl, remainingEl);
    scrubber.append(hitArea, timesRow);

    const fractionAt = (ev) => {
      const rect = hitArea.getBoundingClientRect();
      if (!rect.width) return 0;
      return Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
    };
    hitArea.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      hitArea.setPointerCapture(e.pointerId);
      draggingFraction = fractionAt(e);
      scrubber.setAttribute('data-dragging', '');
    });
    hitArea.addEventListener('pointermove', (e) => {
      if (draggingFraction === null) return;
      draggingFraction = fractionAt(e);
    });
    const seekToFraction = (frac) => {
      const v = document.querySelector('video');
      if (!v) return;
      // 曲内の長さは曲別 duration。曲内の位置へ直してから
      // この曲が始まった video 時刻を足す。
      const off = playbackOffset(v);
      const dur = localDuration(v);
      if (dur > 0) v.currentTime = Math.min(dur, Math.max(0, frac * dur)) + off;
    };
    const endDrag = (e, commit) => {
      if (draggingFraction === null) return;
      const frac = fractionAt(e);
      draggingFraction = null;
      scrubber.removeAttribute('data-dragging');
      if (commit) seekToFraction(frac);
    };
    hitArea.addEventListener('pointerup', (e) => endDrag(e, true));
    hitArea.addEventListener('pointercancel', (e) => endDrag(e, false));
    hitArea.addEventListener('keydown', (e) => {
      const v = document.querySelector('video');
      if (!v) return;
      const off = playbackOffset(v);
      const dur = localDuration(v);
      if (!(dur > 0)) return;
      const local = Math.min(dur, Math.max(0, v.currentTime - off));
      const step = e.shiftKey ? 1 : 5;
      let next = null;
      switch (e.key) {
        case 'ArrowLeft':
        case 'ArrowDown':
          next = local - step;
          break;
        case 'ArrowRight':
        case 'ArrowUp':
          next = local + step;
          break;
        case 'PageDown':
          next = local - 10;
          break;
        case 'PageUp':
          next = local + 10;
          break;
        case 'Home':
          next = 0;
          break;
        case 'End':
          next = dur;
          break;
        default:
          return;
      }
      e.preventDefault();
      e.stopPropagation();
      seekToFraction(Math.min(dur, Math.max(0, next)) / dur);
    });

    // YTM のボタンは yt-icon-button のホスト要素で、実際に効くのは中の
    // <button>。ホストを click しても反応しないため、aria-label 付きの
    // 中身のボタンを優先して押す。
    const findYtmInnerButton = (selectors) => {
      for (const selector of selectors) {
        const el = document.querySelector(selector);
        if (!el) continue;
        if (el.tagName === 'BUTTON') return el;
        const inner = el.querySelector('button');
        if (inner) return inner;
        const paper = el.querySelector('tp-yt-paper-icon-button');
        if (paper) return paper;
        return el;
      }
      return null;
    };
    const clickYtmInnerButton = (selectors) => {
      const btn = findYtmInnerButton(selectors);
      if (!btn) return false;
      btn.click();
      return true;
    };
    // classic bar では shuffle-on 属性の有無が状態そのもの(aria-pressed は付かない)。
    const readYtmShuffleOn = () => {
      const bar = document.querySelector('ytmusic-player-bar');
      if (bar) return bar.hasAttribute('shuffle-on');
      return !!document.querySelector(
        'ytmusic-miniplayer button[aria-label*="シャッフル"][aria-pressed="true"], ytmusic-miniplayer button[aria-label*="Shuffle"][aria-pressed="true"]'
      );
    };
    // repeat-mode は NONE / ALL / ONE の正確な一致で読む。
    // ("NONE" は "one" を含むため部分一致の正規表現では常に ON になってしまう)
    const readYtmRepeatMode = () => {
      const bar = document.querySelector('ytmusic-player-bar');
      const mode = (bar?.getAttribute('repeat-mode') || '').trim().toUpperCase();
      if (mode === 'NONE' || mode === 'ALL' || mode === 'ONE') return mode;
      const btn = document.querySelector(
        'ytmusic-player-bar button[aria-label*="リピート"], ytmusic-player-bar button[aria-label*="Repeat"], ytmusic-miniplayer button[aria-label*="リピート"], ytmusic-miniplayer button[aria-label*="Repeat"]'
      );
      const label = btn?.getAttribute('aria-label') || '';
      if (/オフ|off/i.test(label)) return 'NONE';
      if (/1\s*曲|単曲|\bone\b/i.test(label)) return 'ONE';
      if (/全曲|すべて|\ball\b/i.test(label)) return 'ALL';
      return 'NONE';
    };
    const readYtmLiked = () =>
      (typeof PlayerBar !== 'undefined' && typeof PlayerBar.readLiked === 'function')
        ? PlayerBar.readLiked() === true
        : !!document.querySelector('ytmusic-like-button-renderer[like-status="LIKE"]');

    // ---- Transport --------------------------------------------------------
    const transport = createEl('div', 'bc-transport');
    const shuffleBtn = createEl('button', 'bc-transport-btn bc-transport-toggle', ICONS.shuffle(30));
    shuffleBtn.type = 'button';
    shuffleBtn.setAttribute('aria-label', tr('fb_shuffle', 'Shuffle'));
    shuffleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const clicked = clickYtmInnerButton([
        'ytmusic-player-bar button[aria-label*="シャッフル"]',
        'ytmusic-player-bar button[aria-label*="Shuffle"]',
        'ytmusic-player-bar .shuffle',
        'ytmusic-miniplayer button[aria-label*="シャッフル"]',
        'ytmusic-miniplayer button[aria-label*="Shuffle"]',
      ]);
      if (!clicked) PlayerBar?.controls?.shuffle?.();
      shuffleBtn.setAttribute('aria-pressed', String(readYtmShuffleOn()));
    });

    const prevBtn = createEl('button', 'bc-transport-btn bc-transport-skip', ICONS.backward(40));
    prevBtn.type = 'button';
    prevBtn.setAttribute('aria-label', tr('fb_prev', 'Previous'));
    prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const clicked = clickYtmInnerButton([
        'ytmusic-player-bar button[aria-label="前へ"]',
        'ytmusic-player-bar button[aria-label*="Previous"]',
        'ytmusic-player-bar .previous-button',
        'ytmusic-miniplayer .ytmusicPlayerControlsPreviousButton',
        'ytmusic-miniplayer button[aria-label*="Previous"]',
        'ytmusic-miniplayer button[aria-label*="前へ"]',
      ]);
      if (!clicked) PlayerBar?.controls?.prev?.();
    });

    const playBtn = createEl('button', 'bc-transport-btn bc-transport-play', ICONS.play(48));
    playBtn.type = 'button';
    playBtn.setAttribute('aria-label', tr('fb_play', 'Play'));
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      PlayerBar?.controls?.togglePlay?.();
    });

    const nextBtn = createEl('button', 'bc-transport-btn bc-transport-skip', ICONS.forward(40));
    nextBtn.type = 'button';
    nextBtn.setAttribute('aria-label', tr('fb_next', 'Next'));
    nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const clicked = clickYtmInnerButton([
        'ytmusic-player-bar button[aria-label="次へ"]',
        'ytmusic-player-bar button[aria-label*="Next"]',
        'ytmusic-player-bar .next-button',
        'ytmusic-miniplayer .ytmusicPlayerControlsNextButton',
        'ytmusic-miniplayer button[aria-label*="Next"]',
        'ytmusic-miniplayer button[aria-label*="次へ"]',
      ]);
      if (!clicked) PlayerBar?.controls?.next?.();
    });

    const repeatBtn = createEl('button', 'bc-transport-btn bc-transport-toggle', ICONS.repeat(30));
    repeatBtn.type = 'button';
    repeatBtn.setAttribute('aria-label', tr('bc_repeat', 'Repeat'));
    repeatBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      // リピートにはキーボードショートカットが無いため、中身のボタンを押すだけ。
      clickYtmInnerButton([
        'ytmusic-player-bar button[aria-label*="リピート"]',
        'ytmusic-player-bar button[aria-label*="Repeat"]',
        'ytmusic-player-bar .repeat',
        'ytmusic-miniplayer button[aria-label*="リピート"]',
        'ytmusic-miniplayer button[aria-label*="Repeat"]',
      ]);
      const mode = readYtmRepeatMode();
      repeatBtn.innerHTML = mode === 'ONE' ? ICONS.repeatOne(30) : ICONS.repeat(30);
      repeatBtn.setAttribute('aria-pressed', String(mode !== 'NONE'));
    });

    transport.append(shuffleBtn, prevBtn, playBtn, nextBtn, repeatBtn);
    leftCol.append(scrubber, transport);

    // ---- ProviderPicker (LyricsPanel header) ------------------------------
    const picker = createEl('div', 'bc-provider-picker');
    const sourceBtn = createEl('button', 'bc-provider-btn');
    sourceBtn.type = 'button';
    sourceBtn.setAttribute('aria-haspopup', 'menu');
    const sourceLabel = createEl('span', 'bc-provider-label');
    sourceLabel.textContent = tr('bc_lyrics', 'Lyrics');
    const chevron = createEl('span', 'bc-provider-chevron', ICONS.chevronDown(14));
    sourceBtn.append(sourceLabel, chevron);
    sourceBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onOpenSourceMenu?.(sourceBtn);
    });

    const pickerActions = createEl('div', 'bc-provider-actions');
    const uploadBtn = createEl('button', 'bc-picker-icon-btn', ICONS.upload(16));
    uploadBtn.type = 'button';
    uploadBtn.setAttribute('aria-label', tr('bc_upload_lyrics', 'Upload lyrics'));
    uploadBtn.title = tr('bc_upload_lyrics', 'Upload lyrics');
    uploadBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onUploadLyrics?.();
    });

    const pipBtn = createEl('button', 'bc-picker-icon-btn', ICONS.pip(16));
    pipBtn.type = 'button';
    pipBtn.setAttribute('aria-label', tr('bc_pip_lyrics', 'Lyrics in Picture-in-Picture'));
    pipBtn.title = tr('bc_pip_lyrics', 'Lyrics in Picture-in-Picture');
    pipBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onTogglePip?.();
    });

    const settingsBtn = createEl('button', 'bc-picker-icon-btn', ICONS.settings(16));
    settingsBtn.type = 'button';
    settingsBtn.setAttribute('aria-label', tr('bc_lyric_settings', 'Lyric settings'));
    settingsBtn.title = tr('bc_lyric_settings', 'Lyric settings');
    settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      onOpenSettings?.();
    });
    pickerActions.append(uploadBtn, pipBtn, settingsBtn);
    picker.append(sourceBtn, pickerActions);
    lyricsStage.prepend(picker);

    // ---- Up Next Panel ----------------------------------------------------
    const upNextPanel = createEl('section', 'bc-upnext-panel');
    upNextPanel.setAttribute('aria-label', tr('bc_up_next', 'Up Next'));
    upNextPanel.hidden = true;
    const upNextHeader = createEl('div', 'bc-upnext-header');
    const upNextTitle = createEl('h2', 'bc-upnext-title');
    upNextTitle.textContent = tr('bc_up_next', 'Up Next');
    upNextHeader.appendChild(upNextTitle);
    const upNextList = createEl('div', 'bc-upnext-list');
    upNextPanel.append(upNextHeader, upNextList);

    // ---- Panel switching --------------------------------------------------
    const setPanel = (next) => {
      panel = next;
      wrapper.setAttribute('data-panel', panel || 'none');
      const isLyrics = panel === 'lyrics';
      const isQueue = panel === 'queue';
      lyricsStage.hidden = !isLyrics;
      upNextPanel.hidden = !isQueue;
      lyricsToggleBtn.setAttribute('aria-pressed', String(isLyrics));
      lyricsToggleBtn.innerHTML = isLyrics ? ICONS.lyricsActive(18) : ICONS.lyrics(18);
      upNextBtn.setAttribute('aria-pressed', String(isQueue));
      if (isQueue) onSyncQueue?.(upNextList);
    };

    lyricsToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setPanel(panel === 'lyrics' ? null : 'lyrics');
    });
    upNextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setPanel(panel === 'queue' ? null : 'queue');
    });

    wrapper.append(closeBtn, fsBtn, lyricsToggleBtn, brGroup, upNextPanel);

    // ---- Playback / YTM state loop ----------------------------------------
    const YTM_STATE_POLL_MS = 250;
    let lastPlaying = null;
    let lastRepeatMode = '';
    let lastLiked = null;
    let lastShuffleOn = null;
    let lastYtmPollAt = -Infinity;
    let lastProgress = '';
    let lastElapsedText = '';
    let lastRemainingText = '';
    let lastScrubberPercent = -1;
    let lastScrubberValueText = '';
    let cachedVideo = null;
    const findVideo = () => {
      if (cachedVideo && cachedVideo.isConnected) return cachedVideo;
      cachedVideo = document.querySelector('video');
      return cachedVideo;
    };
    const updateLoop = () => {
      const v = findVideo();
      const isPlaying = !!(v && v.readyState > 0 && !v.paused && !v.ended);
      if (isPlaying !== lastPlaying) {
        lastPlaying = isPlaying;
        playBtn.innerHTML = isPlaying ? ICONS.pause(48) : ICONS.play(48);
        playBtn.setAttribute('aria-label', isPlaying ? tr('fb_pause', 'Pause') : tr('fb_play', 'Play'));
        wrapper.toggleAttribute('data-paused', !isPlaying);
      }

      if (v) {
        const off = playbackOffset(v);
        // duration は曲ごとの長さのまま。曲内の長さとして使う。
        const duration = localDuration(v);
        const rawTime = draggingFraction !== null
          ? draggingFraction * duration
          : Math.max(0, v.currentTime - off);
        const time = duration > 0 ? Math.min(Math.max(0, rawTime), duration) : Math.max(0, rawTime);
        const progress = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0;
        const progressStr = String(progress);
        if (progressStr !== lastProgress) {
          lastProgress = progressStr;
          barFill.style.setProperty('--progress', progressStr);
          trackBg.style.setProperty('--progress', progressStr);
        }
        const scrubberPercent = Math.round(progress * 100);
        if (scrubberPercent !== lastScrubberPercent) {
          lastScrubberPercent = scrubberPercent;
          hitArea.setAttribute('aria-valuenow', String(scrubberPercent));
        }
        const elapsedText = formatClock(time);
        if (elapsedText !== lastElapsedText) {
          lastElapsedText = elapsedText;
          elapsedEl.textContent = elapsedText;
        }
        const valueText = `${elapsedText} / ${formatClock(duration)}`;
        if (valueText !== lastScrubberValueText) {
          lastScrubberValueText = valueText;
          hitArea.setAttribute('aria-valuetext', valueText);
        }
        const remainingText = `-${formatClock(Math.max(0, duration - time))}`;
        if (remainingText !== lastRemainingText) {
          lastRemainingText = remainingText;
          remainingEl.textContent = remainingText;
        }
      }

      // Sync shuffle / repeat / like from YTM (classic bar + miniplayer).
      // These states change rarely; polling a few times a second avoids
      // querying the player bar and rebuilding icons on every animation frame.
      const now = performance.now();
      if (now - lastYtmPollAt >= YTM_STATE_POLL_MS) {
        lastYtmPollAt = now;
        const shuffleOn = readYtmShuffleOn();
        if (shuffleOn !== lastShuffleOn) {
          lastShuffleOn = shuffleOn;
          shuffleBtn.setAttribute('aria-pressed', String(shuffleOn));
        }
        const repMode = readYtmRepeatMode();
        const repKey = repMode === 'ONE' ? 'one' : repMode === 'ALL' ? 'all' : 'off';
        if (repKey !== lastRepeatMode) {
          lastRepeatMode = repKey;
          repeatBtn.innerHTML = repKey === 'one' ? ICONS.repeatOne(30) : ICONS.repeat(30);
          repeatBtn.setAttribute('aria-pressed', String(repKey !== 'off'));
        }
        const likedNow = readYtmLiked();
        if (likedNow !== lastLiked) {
          lastLiked = likedNow;
          likeBtn.innerHTML = likedNow ? ICONS.starFilled(18) : ICONS.star(18);
          likeBtn.setAttribute('aria-pressed', String(likedNow));
        }
      }

      syncVolumeUi(v);

      if (wrapper.isConnected && document.body.classList.contains('ytm-custom-layout')) {
        rafId = requestAnimationFrame(updateLoop);
      } else {
        rafId = 0;
      }
    };

    const startLoop = () => {
      if (!rafId) rafId = requestAnimationFrame(updateLoop);
    };
    const stopLoop = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
    };
    startLoop();

    return {
      setSourceLabel(text) {
        sourceLabel.textContent = text || tr('bc_lyrics', 'Lyrics');
      },
      setPanel,
      getPanel: () => panel,
      getUpNextList: () => upNextList,
      startLoop,
      stopLoop,
      syncMenuVisibility({ hasLyrics, isMovie } = {}) {
        cardItem.hidden = !hasLyrics || !!isMovie;
        summaryItem.hidden = !hasLyrics;
      },
      destroy() {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = 0;
        cachedVideo = null;
        document.removeEventListener('fullscreenchange', syncFsIcon);
        document.removeEventListener('click', onDocumentClick);
        metaActions.removeEventListener('keydown', onMoreMenuKeydown);
      },
    };
  };

  return {
    ICONS,
    LYRIC_FONT,
    supportsAmLyrics: () => {
      // The element is registered by a tiny MAIN-world content script because
      // some Chromium isolated worlds expose a null customElements registry.
      // Detect the upgraded element through its public Lit property instead of
      // querying the isolated world's registry.
      return document.documentElement.dataset.ytmAmBridge === '1';
    },
    createAmLyricsHost,
    attachFullScreenChrome,
  };
})();
