// BitChord/web MeshBackdrop port (fluid-bg.js).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const src = read('src/js/module/fluid-bg.js')
const ui = read('src/js/module/lyrics-ui.js')
const css = read('src/css/style.css')
const manifest = JSON.parse(read('manifest.json'))

test('4x4 メッシュグラデーションと 2D フォールバック (64x40) を持つ', () => {
  assert.match(src, /const GRID = 4;/)
  assert.match(src, /const FRAME_MS = 1000 \/ 30;/)
  assert.match(src, /const SMALL_WIDTH = 64;/)
  assert.match(src, /const SMALL_HEIGHT = 40;/)
  assert.match(src, /pow\(sum \/ weight, vec3\(1\.0 \/ 2\.2\)\)/)
  assert.ok(!/getComputedStyle/.test(src.replace(/\/\/.*$/gm, '')), 'getComputedStyle はスタイルの計算を起こす')
})

test('描いている間は以前の背景を止める', () => {
  assert.match(css, /body\.ytm-custom-layout\.ytm-fluid-bg #ytm-custom-bg::before,\s*body\.ytm-custom-layout\.ytm-fluid-bg #ytm-custom-bg::after \{\s*display: none !important;/)
  assert.match(css, /body\.ytm-custom-layout\.ytm-fluid-bg #ytm-custom-bg \{[^}]*filter: none !important;[^}]*animation: none !important;/)
})

test('出すか・動かすかを分けて渡す(一時停止中は最後の 1 枚を出したまま)', () => {
  assert.match(ui, /FluidBg\.update\(\{ show, animate, host: ui\.bg \}\)/)
  assert.match(ui, /const animate = show && !document\.hidden && !\(video && video\.paused\);/)
})

test('lyrics-ui より先に読み込む', () => {
  const js = manifest.content_scripts[0].js
  assert.ok(js.indexOf('src/js/module/fluid-bg.js') >= 0)
  assert.ok(js.indexOf('src/js/module/fluid-bg.js') < js.indexOf('src/js/module/lyrics-ui.js'))
})
