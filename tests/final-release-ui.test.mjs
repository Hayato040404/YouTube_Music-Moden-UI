// 最終リリース向け UI/UX 調整の回帰テスト。
// - バージョンは BitChord / AM lyrics 取り込みに合わせて 3.1.0
// - フルスクリーンバーのシークバーはキーボード操作と ARIA を持ち、
//   「次へ」の行はキーボードで選べる
// - BitChord 操作部と設定画面には :focus-visible の輪郭線があり、
//   埋め込み設定の弱文字色を読みやすくした
// - 回転し続けるスピナー等は reduced-motion で止まる

import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const manifest = JSON.parse(read('manifest.json'))
const player = read('src/js/module/bitchord-player.js')
const queue = read('src/js/module/queue-manager.js')
const css = read('src/css/style.css')
const options = read('src/options.html')

test('リリース版は BitChord 取り込み節目として 3.1.0', () => {
  assert.equal(manifest.version, '3.1.0')
})

test('シークバーは slider としてキーボード操作できる', () => {
  assert.match(player, /hitArea\.setAttribute\('role', 'slider'\);/)
  assert.match(player, /hitArea\.tabIndex = 0;/)
  assert.match(player, /hitArea\.setAttribute\('aria-valuemax', '100'\);/)
  assert.match(player, /hitArea\.addEventListener\('keydown', \(e\) => \{/)
  assert.match(player, /case 'ArrowRight':/)
  assert.match(player, /case 'PageUp':/)
  assert.match(player, /case 'End':/)
  assert.match(player, /const seekToFraction = \(frac\) => \{/)
  assert.match(player, /frac \* dur\)\) \+ off/)
  assert.match(player, /hitArea\.setAttribute\('aria-valuenow', String\(scrubberPercent\)\);/)
})

test('「その他」メニューは expanded 状態を持ち Escape で閉じる', () => {
  assert.match(player, /moreBtn\.setAttribute\('aria-expanded', 'false'\);/)
  assert.match(player, /moreBtn\.setAttribute\('aria-controls', moreMenu\.id\);/)
  assert.match(player, /moreBtn\.setAttribute\('aria-expanded', String\(!moreMenu\.hidden\)\);/)
  assert.match(player, /if \(e\.key === 'Escape' && !moreMenu\.hidden\) \{/)
  assert.match(player, /metaActions\.removeEventListener\('keydown', onMoreMenuKeydown\);/)
})

test('「次へ」の行だけキーボードで選べる', () => {
  assert.match(queue, /if \(sourceContainer\) \{\s*row\.tabIndex = 0;/)
  assert.match(queue, /row\.setAttribute\?\.\('role', 'button'\);/)
  assert.match(queue, /row\.setAttribute\?\.\('aria-current', 'true'\);/)
  assert.match(queue, /if \(e\.key === 'Enter' \|\| e\.key === ' '\) \{/)
})

test('BitChord 操作部には focus-visible と reduced-motion がある', () => {
  assert.match(css, /\.bc-scrubber-hit \{\s*display: flex;\s*height: 24px;/)
  assert.match(css, /\.bc-transport-btn:focus-visible,/)
  assert.match(css, /\.bc-popover-item:focus-visible \{/)
  assert.match(css, /\.bc-scrubber-hit:focus-visible \{/)
  assert.match(css, /\.bc-volume-slider:focus-visible \{/)
  assert.match(css, /\.bc-upnext-list \.queue-item:focus-visible \{/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.bc-spinner \{\s*animation: none;/)
  assert.match(css, /\.bc-transport-btn:active \{\s*transform: none;/)
})

test('設定画面は focus 輪郭線と埋め込み文字コントラストを持つ', () => {
  assert.match(options, /\.provider-head input:focus-visible \{\s*outline: 2px solid var\(--accent\);/)
  assert.match(options, /--muted: rgba\(255, 255, 255, 0\.55\);/)
  assert.match(options, /\.embed \.hosts \{\s*margin: 3px 56px 0 0;\s*font-size: 10\.5px;\s*opacity: 0\.8;/)
})
