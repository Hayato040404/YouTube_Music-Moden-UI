// Immersion のフルスクリーンバーは、連続再生で video.currentTime が
// 曲の頭で 0 に戻らない時も、歌詞と同じ「曲内の時刻」で出す。
//
// 以前は currentTime をそのまま elapsed に使い、duration は曲ごとの長さ
// だったため、曲送り後に経過時間だけが溜まり、バーが動かなくなっていた。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const player = read('src/js/module/bitchord-player.js')
const ui = read('src/js/module/lyrics-ui.js')

const slice = (src, from, to) => {
  const start = src.indexOf(from)
  const end = src.indexOf(to, start)
  assert.ok(start !== -1 && end !== -1, `切り出しの目印が無い: ${from}`)
  return src.slice(start, end)
}

test('曲が始まった video 時刻を引く。巻き戻ったら 0 に戻す', () => {
  const helper = slice(player, 'const playbackOffset = (v) => {', 'wrapper.setAttribute')
  const context = vm.createContext({
    Number,
    getPlaybackOffset: () => 241.3,
  })
  vm.runInContext(`${helper}\nthis.offset = playbackOffset;`, context)

  assert.equal(context.offset({ currentTime: 250 }), 241.3)
  // currentTime が offset を下回った = 曲が頭から掛け直された
  assert.equal(context.offset({ currentTime: 3 }), 0)
})

test('バーの経過時間は曲内、duration は曲ごとの長さのまま', () => {
  assert.match(player, /getPlaybackOffset,/)
  assert.match(player, /typeof getPlaybackOffset === 'function'/)
  assert.match(player, /Math\.max\(0, v\.currentTime - off\)/)
  assert.match(player, /const duration = Number\.isFinite\(v\.duration\) && v\.duration > 0\s*\? v\.duration\s*: 0;/)
  // currentTime から offset を引く。duration からは引かない
  assert.doesNotMatch(player, /v\.duration - off/)
  // シークは曲内の位置へ直してから offset を足す
  assert.match(player, /frac \* dur\)\) \+ off/)
})

test('lyrics-ui は歌詞と同じ timeOffset をバーへ渡す', () => {
  assert.match(ui, /getPlaybackOffset: \(\) => timeOffset,/)
})
