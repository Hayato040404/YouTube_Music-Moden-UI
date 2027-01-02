// Immersion のフルスクリーンバーは、連続再生で video.currentTime が
// 曲の頭で 0 に戻らない時も、歌詞と同じ「曲内の時刻」で出す。
//
// 連続再生で累積するのは currentTime だけで、duration は曲ごとの長さのまま。
// offset は経過時間とシークにだけ使い、duration からは引かない。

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
  vm.runInContext(`${helper}\nthis.offset = playbackOffset; this.localDuration = localDuration;`, context)

  assert.equal(context.offset({ currentTime: 250 }), 241.3)
  // currentTime が offset を下回った = 曲が頭から掛け直された
  assert.equal(context.offset({ currentTime: 3 }), 0)
  // 自動で次の曲へ移った時も duration は曲ごとの長さ。offset を引かない
  // (引くと 180 - 241.3 = -61.3 のような残り数秒の誤った値になる)。
  assert.equal(context.localDuration({ currentTime: 250, duration: 180 }), 180)
  assert.equal(context.localDuration({ currentTime: 3, duration: 421.3 }), 421.3)
  assert.equal(context.localDuration({ currentTime: 250, duration: 0 }), 0)

  // 曲別の長さ(歌詞側と同じ getPlaybackDuration)がある時はそちらを使い、
  // 累積した video.duration には落ちない
  const hooked = vm.createContext({
    Number,
    getPlaybackOffset: () => 241.3,
    getPlaybackDuration: () => 180,
  })
  vm.runInContext(`${helper}\nthis.offset = playbackOffset; this.localDuration = localDuration;`, hooked)
  assert.equal(hooked.localDuration({ currentTime: 250, duration: 421.3 }), 180)
  const unknown = vm.createContext({
    Number,
    getPlaybackOffset: () => 241.3,
    getPlaybackDuration: () => null,
  })
  vm.runInContext(`${helper}\nthis.offset = playbackOffset; this.localDuration = localDuration;`, unknown)
  assert.equal(unknown.localDuration({ currentTime: 250, duration: 421.3 }), 0)
})

test('バーの経過時間は offset を引き、duration は曲ごとの値にする', () => {
  assert.match(player, /getPlaybackOffset,/)
  assert.match(player, /getPlaybackDuration,/)
  assert.match(player, /typeof getPlaybackOffset === 'function'/)
  assert.match(player, /Math\.max\(0, v\.currentTime - off\)/)
  assert.match(player, /const localDuration = \(v\) =>/)
  assert.match(player, /typeof getPlaybackDuration === 'function'/)
  assert.doesNotMatch(player, /v\.duration - playbackOffset\(v\)/)
  assert.match(player, /const duration = localDuration\(v\);/)
  // シークは曲内の位置へ直してから offset を足す
  assert.match(player, /frac \* dur\)\) \+ off/)
})

test('lyrics-ui は歌詞と同じ timeOffset と曲別 duration をバーへ渡す', () => {
  assert.match(ui, /getPlaybackOffset: \(\) => timeOffset,/)
  assert.match(ui, /getPlaybackDuration: \(\) => getCurrentPlaybackDuration\(\),/)
})
