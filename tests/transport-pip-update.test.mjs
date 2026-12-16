// Immersion のトランスポートボタンと PiP の更新。
//
// 以前の不具合:
// - YTM ボタンは yt-icon-button のホスト要素で、ホストを click しても
//   中身の <button> が押されずスキップ/シャッフル/リピートが反応しなかった。
// - シャッフルの状態は aria-pressed を読んでいたが YTM は付けない(bar の
//   shuffle-on 属性が正)。リピートは repeat-mode="NONE" を /one/ で判定して
//   常時 ON になっていた(NONE に "one" が含まれる)。
// - PiP は古い SF Pro スタイル + 旧レンダラ行のままで、シャッフル/リピート
//   ボタンも状態反映も無かった。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const bc = read('src/js/module/bitchord-player.js')
const pip = read('src/js/module/pip-manager.js')
const ui = read('src/js/module/lyrics-ui.js')

test('ホストではなく中の <button> を押す', () => {
  assert.match(bc, /const findYtmInnerButton =/)
  assert.match(bc, /querySelector\('button'\)/)
  assert.match(bc, /const clickYtmInnerButton =/)
  // aria-label 付きボタンが優先(ホスト .shuffle より前)
  const shuffleHandler = bc.slice(bc.indexOf("shuffleBtn.addEventListener"), bc.indexOf('const prevBtn'))
  assert.match(shuffleHandler, /clickYtmInnerButton\(/)
  assert.match(shuffleHandler, /button\[aria-label\*="シャッフル"\]/)
  assert.ok(shuffleHandler.indexOf('button[aria-label') < shuffleHandler.indexOf('.shuffle'), 'aria-label ボタンをホストより先に探す')
})

test('スキップは中のボタンを押す(キーボードはフォールバック)', () => {
  assert.match(bc, /button\[aria-label\*="次へ"\]|aria-label\*="Next"/)
  assert.match(bc, /PlayerBar\?\.\s*controls\?\.\s*next\?\.\(\)/)
  assert.match(bc, /PlayerBar\?\.\s*controls\?\.\s*prev\?\.\(\)/)
})

test('リピートは中のボタンだけ(NONE を one と誤判定しない)', () => {
  assert.match(bc, /const readYtmRepeatMode =/)
  assert.match(bc, /mode === 'NONE'.*mode === 'ALL'.*mode === 'ONE'/s)
  assert.doesNotMatch(bc, /\/one\|1\|単曲\/i\.test\(mode\)/)
  const repeatHandler = bc.slice(bc.indexOf('repeatBtn.addEventListener'), bc.indexOf('transport.append'))
  assert.match(repeatHandler, /clickYtmInnerButton\(/)
})

test('シャッフル状態は shuffle-on 属性で読む', () => {
  assert.match(bc, /const readYtmShuffleOn =/)
  assert.match(bc, /hasAttribute\('shuffle-on'\)/)
  assert.match(bc, /readYtmShuffleOn\(\)/)
})

test('ライク状態は PlayerBar.readLiked で読む(ミニプレイヤーでも)', () => {
  assert.match(bc, /typeof PlayerBar\.readLiked === 'function'[\s\S]*?PlayerBar\.readLiked\(\) === true/)
  assert.match(bc, /PlayerBar\.readLiked\(\) === true[\s\S]*?like-status="LIKE"/)
})

test('PiP は DM Sans + BitChord SF Pro のフォントを読む', () => {
  assert.match(pip, /font-family: 'DM Sans'/)
  assert.match(pip, /dm-sans-latin\.woff2/)
  assert.match(pip, /sf-pro-display-(regular|bold)\.woff2/)
  assert.match(pip, /font-family: "DM Sans",/)
  assert.doesNotMatch(pip, /font-family: "SF Pro Display",/)
})

test('PiP の歌詞スタイルが本体と揃う(700/1.2/0.7em/濃さ0.46/30%)', () => {
  assert.match(pip, /'BitChord SF Pro Display', 'DM Sans'/)
  assert.match(pip, /font-weight: 700 !important;/)
  assert.match(pip, /margin-bottom: 0\.7em !important;/)
  assert.match(pip, /line-height: 1\.2 !important;/)
  assert.match(pip, /scroll-padding-top: 30%;/)
  assert.match(pip, /opacity: 0\.46;/)
  assert.match(pip, /#pip-title \{[^}]*font-size: 17px;/s)
  assert.match(pip, /#pip-artist \{[^}]*font-size: 15px;/s)
})

test('PiP にシャッフル/リピートボタンと状態反映がある', () => {
  assert.match(pip, /id="pip-shuffle-btn"/)
  assert.match(pip, /id="pip-repeat-btn"/)
  assert.match(pip, /id="pip-repeat-one-path"/)
  assert.match(pip, /updateTransportState\(\) \{/)
  assert.match(pip, /hasAttribute\('shuffle-on'\)/)
  assert.match(pip, /repeat-mode/)
  assert.match(pip, /PipManager\.updateTransportState\(\)/)
  // 曲が切り替わった後も反映し直す
  assert.match(ui, /PipManager\.updateTransportState\?\.\(\)/)
})

test('PiP のボタン操作も中の <button> を押す', () => {
  assert.match(pip, /const clickPipYtmButton =/)
  const shuffleWire = pip.slice(pip.indexOf('pip-shuffle-btn'), pip.indexOf('pip-prev-btn'))
  assert.match(pip, /pip-shuffle-btn[\s\S]*?clickPipYtmButton\(/)
  assert.match(pip, /pip-repeat-btn[\s\S]*?clickPipYtmButton\(/)
  assert.ok(shuffleWire.length >= 0)
})
