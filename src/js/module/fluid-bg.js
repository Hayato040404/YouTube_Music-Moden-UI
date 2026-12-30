/**
 * Full-screen player background: BitChord/web's MeshBackdrop + meshPalette
 * (app/src/shell/MeshBackdrop.tsx & app/src/lib/meshPalette.ts).
 *
 * Averages the artwork into a 4x4 grid of shaped colours (rotating the grid
 * a quarter turn so it reads as ambient light rather than a blurred mirror),
 * then draws drifting Gaussian blobs in linear light with per-frame dithering
 * at 30 fps (or a 64x40 2D canvas fallback).
 */
const FluidBg = (() => {
  const GRID = 4;
  const FRAME_MS = 1000 / 30;
  const FADE_MS = 1200;
  const TEX = 64;
  const SMALL_WIDTH = 64;
  const SMALL_HEIGHT = 40;
  const MAX_WEBGL_SIDE = 640;
  const CELL_COUNT = GRID * GRID;
  const FALLBACK = Array.from({ length: CELL_COUNT }, () => [52, 52, 56]);

  const BLOBS = Array.from({ length: CELL_COUNT }, (_, i) => {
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
  const blobScratch = new Float32Array(CELL_COUNT * 3);

  // Fill the packed vec3[16] blob uniforms without allocating temporary arrays.
  const fillBlobs = (seconds, out) => {
    for (let i = 0; i < CELL_COUNT; i++) {
      const blob = BLOBS[i];
      const o = i * 3;
      out[o] = blob.x + 0.16 * Math.sin(seconds * blob.speed[0] + blob.phase[0]);
      out[o + 1] = blob.y + 0.2 * Math.cos(seconds * blob.speed[1] + blob.phase[1]);
      out[o + 2] = 0.62 * (0.85 + 0.2 * Math.sin(seconds * blob.speed[2] + blob.phase[2]));
    }
    return out;
  };

  const shape = ([r, g, b]) => {
    const gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const saturated = [r, g, b].map((v) => gray + (v - gray) * 1.3);
    const luminance = gray / 255;
    const k = luminance > 0.38 ? 0.38 / luminance : 1;
    return saturated.map((v) => Math.round(Math.min(255, Math.max(0, v * k))));
  };

  const mix = (from, to, k) =>
    to.map((c, i) => c.map((v, j) => from[i][j] + (v - from[i][j]) * k));

  const VERTEX = `attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
  const FRAGMENT = `
precision highp float;
uniform vec2 uRes;
uniform vec3 uBase;
uniform vec3 uCol[${CELL_COUNT}];
uniform vec3 uBlob[${CELL_COUNT}];
uniform float uFrame;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031 + uFrame * 0.0137);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  float side = max(uRes.x, uRes.y);
  vec3 sum = uBase * 0.35;
  float weight = 0.35;
  for (int i = 0; i < ${CELL_COUNT}; i++) {
    float d = distance(px, uBlob[i].xy * uRes) / (uBlob[i].z * side);
    float w = exp(-4.0 * d * d);
    sum += uCol[i] * w;
    weight += w;
  }
  vec3 color = pow(sum / weight, vec3(1.0 / 2.2));
  color += (hash(gl_FragCoord.xy) + hash(gl_FragCoord.yx + 17.0) - 1.0) / 255.0;
  gl_FragColor = vec4(color, 1.0);
}`;

  let canvas = null;
  let activeHost = null;
  let renderer = null;
  let fallback = false;
  let fromCells = FALLBACK;
  let toCells = FALLBACK;
  let fadeStart = -Infinity;
  let seconds = 0;
  let hasArtwork = false;

  let rafId = 0;
  let waitTimer = 0;
  let redrawRaf = 0;
  let lastNow = 0;
  let drawnAt = -Infinity;
  let wanted = false;
  let shown = false;
  let failed = false;

  let motionQuery = null;
  let motionReduced = false;

  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = sampleCanvas.height = GRID * 3;
  const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

  const extractPalette = (source) => {
    if (!sampleCtx) return null;
    const side = GRID * 3;
    try {
      sampleCtx.clearRect(0, 0, side, side);
      sampleCtx.drawImage(source, 0, 0, side, side);
      const { data } = sampleCtx.getImageData(0, 0, side, side);
      const cells = [];
      for (let row = 0; row < GRID; row++) {
        for (let col = 0; col < GRID; col++) {
          const sum = [0, 0, 0];
          for (let y = row * 3; y < row * 3 + 3; y++) {
            for (let x = col * 3; x < col * 3 + 3; x++) {
              const idx = (y * side + x) * 4;
              sum[0] += data[idx];
              sum[1] += data[idx + 1];
              sum[2] += data[idx + 2];
            }
          }
          cells.push(shape(sum.map((v) => v / 9)));
        }
      }
      return cells;
    } catch (_) {
      return null;
    }
  };

  const createWebGLRenderer = (el) => {
    const gl = el.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      powerPreference: 'low-power',
    });
    if (!gl) return null;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      if (!s) return null;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
    };
    const vertex = compile(gl.VERTEX_SHADER, VERTEX);
    const fragment = compile(gl.FRAGMENT_SHADER, FRAGMENT);
    if (!vertex || !fragment) {
      if (vertex) gl.deleteShader(vertex);
      if (fragment) gl.deleteShader(fragment);
      return null;
    }
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      return null;
    }
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
      return null;
    }
    // Linked programs keep their own compiled binaries; detach and delete the
    // shader objects immediately so the driver can free source memory.
    gl.detachShader(program, vertex);
    gl.detachShader(program, fragment);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const pos = gl.getAttribLocation(program, 'p');
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);

    const at = (name) => gl.getUniformLocation(program, name)
      || gl.getUniformLocation(program, `${name}[0]`);
    const [uRes, uBase, uCol, uBlob, uFrame] = ['uRes', 'uBase', 'uCol', 'uBlob', 'uFrame'].map(at);
    const baseLinear = new Float32Array(3);
    const colLinear = new Float32Array(CELL_COUNT * 3);
    let lastCellsRef = null;
    let sizeValid = false;
    let width = 0;
    let height = 0;
    let frame = 0;

    const syncSize = () => {
      sizeValid = true;
      const rawW = Math.max(1, el.clientWidth || window.innerWidth);
      const rawH = Math.max(1, el.clientHeight || window.innerHeight);
      // 4x4 soft Gaussian blobs are low-frequency; capping the backing buffer
      // cuts GPU/VRAM memory dramatically while CSS bilinear scaling looks identical.
      const scale = Math.min(1, MAX_WEBGL_SIDE / Math.max(rawW, rawH));
      width = Math.max(1, Math.round(rawW * scale));
      height = Math.max(1, Math.round(rawH * scale));
      if (el.width !== width || el.height !== height) {
        el.width = width;
        el.height = height;
      }
      gl.viewport(0, 0, width, height);
      gl.uniform2f(uRes, width, height);
    };

    return {
      draw(cells, sec) {
        if (!sizeValid) syncSize();
        if (cells !== lastCellsRef) {
          lastCellsRef = cells;
          let sumR = 0;
          let sumG = 0;
          let sumB = 0;
          for (let i = 0; i < CELL_COUNT; i++) {
            const c = cells[i];
            sumR += c[0];
            sumG += c[1];
            sumB += c[2];
            const o = i * 3;
            colLinear[o] = Math.pow(c[0] / 255, 2.2);
            colLinear[o + 1] = Math.pow(c[1] / 255, 2.2);
            colLinear[o + 2] = Math.pow(c[2] / 255, 2.2);
          }
          baseLinear[0] = Math.pow((sumR / CELL_COUNT) / 255, 2.2);
          baseLinear[1] = Math.pow((sumG / CELL_COUNT) / 255, 2.2);
          baseLinear[2] = Math.pow((sumB / CELL_COUNT) / 255, 2.2);
          gl.uniform3fv(uBase, baseLinear);
          gl.uniform3fv(uCol, colLinear);
        }
        fillBlobs(sec, blobScratch);
        gl.uniform3fv(uBlob, blobScratch);
        gl.uniform1f(uFrame, (frame = (frame + 1) % 1024));
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
      invalidateSize() {
        sizeValid = false;
      },
      dispose() {
        gl.deleteBuffer(buffer);
        gl.deleteProgram(program);
      },
    };
  };

  const createCanvasRenderer = (el) => {
    const context = el.getContext('2d', { alpha: false });
    if (!context) return null;
    el.width = SMALL_WIDTH;
    el.height = SMALL_HEIGHT;
    const css = ([r, g, b], a) => `rgb(${r | 0} ${g | 0} ${b | 0} / ${a})`;
    let lastCellsRef = null;
    let bgFill = '';
    const startFills = new Array(CELL_COUNT).fill('');
    const midFills = new Array(CELL_COUNT).fill('');
    const endFills = new Array(CELL_COUNT).fill('');
    return {
      draw(cells, sec) {
        if (cells !== lastCellsRef) {
          lastCellsRef = cells;
          let sumR = 0;
          let sumG = 0;
          let sumB = 0;
          for (let i = 0; i < CELL_COUNT; i++) {
            const color = cells[i];
            sumR += color[0];
            sumG += color[1];
            sumB += color[2];
            startFills[i] = css(color, 0.9);
            midFills[i] = css(color, 0.35);
            endFills[i] = css(color, 0);
          }
          bgFill = css([sumR / CELL_COUNT, sumG / CELL_COUNT, sumB / CELL_COUNT], 1);
        }
        context.fillStyle = bgFill;
        context.fillRect(0, 0, SMALL_WIDTH, SMALL_HEIGHT);
        const side = Math.max(SMALL_WIDTH, SMALL_HEIGHT);
        fillBlobs(sec, blobScratch);
        for (let i = 0; i < CELL_COUNT; i++) {
          const o = i * 3;
          const x = blobScratch[o] * SMALL_WIDTH;
          const y = blobScratch[o + 1] * SMALL_HEIGHT;
          const gradient = context.createRadialGradient(x, y, 0, x, y, blobScratch[o + 2] * side);
          gradient.addColorStop(0, startFills[i]);
          gradient.addColorStop(0.55, midFills[i]);
          gradient.addColorStop(1, endFills[i]);
          context.fillStyle = gradient;
          context.fillRect(0, 0, SMALL_WIDTH, SMALL_HEIGHT);
        }
      },
      invalidateSize() {},
      dispose() {},
    };
  };

  const init = (host) => {
    if (host) activeHost = host;
    if (renderer) {
      if (canvas && canvas.parentElement !== host) host.prepend(canvas);
      return true;
    }
    if (failed) return false;
    try {
      canvas = document.createElement('canvas');
      canvas.id = 'ytm-fluid-bg';
      canvas.setAttribute('aria-hidden', 'true');
      renderer = fallback ? createCanvasRenderer(canvas) : createWebGLRenderer(canvas);
      if (!renderer && !fallback) {
        fallback = true;
        canvas.classList.add('ytm-mesh-fallback');
        renderer = createCanvasRenderer(canvas);
      }
      if (!renderer) {
        failed = true;
        canvas = null;
        return false;
      }
      canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        renderer?.dispose();
        renderer = null;
        fallback = true;
        drawnAt = -Infinity;
        canvas.remove();
        canvas = null;
        if (shown && activeHost) init(activeHost);
        if (shown && renderer) start();
      });
      host.prepend(canvas);
      return true;
    } catch (e) {
      failed = true;
      renderer = null;
      canvas?.remove();
      canvas = null;
      return false;
    }
  };

  const currentCells = (now) => {
    const fade = Math.min(1, (now - fadeStart) / FADE_MS);
    return fade < 1 ? mix(fromCells, toCells, fade) : toCells;
  };

  const drawOnce = (now) => {
    if (!renderer) return;
    renderer.draw(currentCells(now), seconds);
    drawnAt = now;
  };

  const ensureMotionQuery = () => {
    if (motionQuery || typeof matchMedia !== 'function') return;
    motionQuery = matchMedia('(prefers-reduced-motion: reduce)');
    motionReduced = !!motionQuery.matches;
    const update = (event) => {
      motionReduced = !!(event ? event.matches : motionQuery.matches);
    };
    if (typeof motionQuery.addEventListener === 'function') {
      motionQuery.addEventListener('change', update);
    } else if (typeof motionQuery.addListener === 'function') {
      motionQuery.addListener(update);
    }
  };

  const reducedMotion = () => {
    ensureMotionQuery();
    return motionReduced;
  };

  const tick = (now) => {
    rafId = 0;
    if (!renderer || !shown) return;
    const animate = wanted && !reducedMotion();
    if (animate) {
      seconds += Math.min(0.1, Math.max(0, (now - (lastNow || now)) / 1000));
    }
    lastNow = now;
    const fading = now - fadeStart < FADE_MS;
    if (now - drawnAt >= FRAME_MS - 1 || drawnAt === -Infinity) {
      drawOnce(now);
    }
    if (animate || fading) {
      const wait = Math.max(0, FRAME_MS - (performance.now() - drawnAt) - 4);
      if (wait > 2) {
        waitTimer = setTimeout(() => {
          waitTimer = 0;
          if ((wanted || performance.now() - fadeStart < FADE_MS) && !rafId) {
            rafId = requestAnimationFrame(tick);
          }
        }, wait);
      } else {
        rafId = requestAnimationFrame(tick);
      }
    }
  };

  const start = () => {
    lastNow = performance.now();
    if (!rafId && !waitTimer) rafId = requestAnimationFrame(tick);
  };

  const stop = () => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    clearTimeout(waitTimer);
    waitTimer = 0;
    if (redrawRaf) cancelAnimationFrame(redrawRaf);
    redrawRaf = 0;
    lastNow = 0;
  };

  const redraw = () => {
    if (!renderer || !shown || redrawRaf) return;
    renderer.invalidateSize?.();
    redrawRaf = requestAnimationFrame((now) => {
      redrawRaf = 0;
      if (renderer && shown) drawOnce(now);
    });
  };
  window.addEventListener('resize', redraw);

  return {
    update: ({ show, animate, host }) => {
      const ok = !!show && !failed && !!host && init(host);
      shown = ok;
      wanted = ok && !!animate;
      document.body.classList.toggle('ytm-fluid-bg', ok && hasArtwork);
      renderer?.invalidateSize?.();
      if (ok && (wanted || performance.now() - fadeStart < FADE_MS || drawnAt === -Infinity)) {
        start();
      } else if (!ok) {
        stop();
      }
      return ok;
    },
    setArtwork: (source) => {
      if (!source) return;
      const cells = extractPalette(source);
      if (!cells) return;
      const now = performance.now();
      fromCells = fadeStart === -Infinity ? cells : mix(fromCells, toCells, Math.min(1, (now - fadeStart) / FADE_MS));
      toCells = cells;
      fadeStart = hasArtwork ? now : -FADE_MS;
      hasArtwork = true;
      document.body.classList.toggle('ytm-fluid-bg', shown);
      renderer?.invalidateSize?.();
      if (shown) start();
    },
    isRunning: () => !!(rafId || waitTimer),
    redraw,
    TEX,
  };
})();
