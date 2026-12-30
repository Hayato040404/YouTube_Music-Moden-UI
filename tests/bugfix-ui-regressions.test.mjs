// Regressions for the bug-fix / optimization / Apple Music UI pass.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const player = read('src/js/module/bitchord-player.js');
const bridge = read('src/js/vendor/am-lyrics-bridge.js');
const lyricsUi = read('src/js/module/lyrics-ui.js');
const queue = read('src/js/module/queue-manager.js');
const fluid = read('src/js/module/fluid-bg.js');
const css = read('src/css/style.css');
const options = read('src/options.html');

test('bridge lyrics host is found in the stage and listeners are replaced, not stacked', () => {
  assert.match(player, /const findBridgeHost = \(\) => \{[\s\S]*?container\.parentElement \|\| document/);
  assert.match(player, /const bridgeClickHandlers = new WeakMap\(\);/);
  assert.match(player, /bridgeClickHandlers\.get\(container\) === onLineClick/);
});

test('non-bridge lyrics host resumes after pause', () => {
  assert.match(player, /el\.currentTime = ms;\s*el\.paused = !!paused;/);
});

test('initLayout tears down old chrome and am-lyrics host before rebuilding', () => {
  const body = lyricsUi.slice(lyricsUi.indexOf('function initLayout()'), lyricsUi.indexOf('function initLayout()') + 2200);
  assert.match(body, /if \(ui\.chrome && typeof ui\.chrome\.destroy === 'function'\) ui\.chrome\.destroy\(\);/);
  assert.match(body, /if \(ui\.amHost && typeof ui\.amHost\.destroy === 'function'\) ui\.amHost\.destroy\(\);/);
});

test('lyrics bridge releases observers and skips per-frame layout reads', () => {
  assert.match(bridge, /const RECT_REFRESH_MS = 250;/);
  assert.match(bridge, /if \(!rect \|\| now - host\.rectAt >= RECT_REFRESH_MS\)/);
  assert.match(bridge, /ResizeObserver\(\(\) => \{/);
  assert.match(bridge, /bodyObserver\.disconnect\(\)/);
  assert.match(bridge, /for \(const host of hostList\.slice\(\)\)/);
});

test('queue panel labels follow the UI language', () => {
  assert.match(queue, /const queueText = \(key, fallback\) => \{/);
  assert.match(queue, /\$\{queueText\('bc_up_next', 'Up Next'\)\}/);
  assert.match(queue, /queueText\('bc_unpin_up_next', 'Unpin Up Next'\)/);
});

test('hidden menu items stay hidden and the scrubber has an Apple Music style knob', () => {
  assert.match(css, /\.bc-popover-item\[hidden\] \{\s*display: none !important;\s*\}/);
  assert.match(css, /\.bc-scrubber-track::after \{/);
  assert.match(css, /\.bc-transport-toggle\[aria-pressed="true"\]::after \{/);
  assert.match(player, /trackBg\.style\.setProperty\('--progress', progressStr\);/);
});

test('options accent is unified with the Apple Music red', () => {
  assert.match(options, /--accent: #ff2d55;/);
  assert.doesNotMatch(options, /--acc:/);
});

test('fluid background handles array uniforms and coalesces redraws', () => {
  assert.match(fluid, /gl\.getUniformLocation\(program, `\$\{name\}\[0\]`\)/);
  assert.match(fluid, /if \(!renderer \|\| !shown \|\| redrawRaf\) return;/);
});
