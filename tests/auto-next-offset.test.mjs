// 自動で次の曲へ移った時、メタデータの更新を待っている間に currentTime が
// 1 秒ほど進んでから曲切り替えに気づくことがある。その時点の currentTime を
// 曲頭にすると、その分だけ歌詞同期が遅れる。
// 前の曲の終わり(前の曲の timeOffset + duration)を控えておき、次の曲の
// 切り替わり直後ならそれを曲頭に使うことを固定する。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const ui = fs.readFileSync(
  new URL('../src/js/module/lyrics-ui.js', import.meta.url),
  'utf8',
)

const slice = (from, to) => {
  const start = ui.indexOf(from)
  const end = ui.indexOf(to, start)
  assert.ok(start !== -1 && end !== -1, `切り出しの目印が無い: ${from}`)
  return ui.slice(start, end)
}

const helper = slice(
  'let _lastTrackEndRaw = null;',
  'let _trackStartGuardAt = 0;',
)
const tickBlock = slice(
  'const sawTransition = wasTrackingBefore && !isInitialLoad;',
  'isFirstSongDetected = false;',
)

const makeContext = () => {
  const context = vm.createContext({ Number, performance: { now: () => 5000 } })
  vm.runInContext(`
    let _trackStartGuardAt = 0;
    ${helper}
    this.isNearPreviousTrackEnd = isNearPreviousTrackEnd;
    this.rememberTrackEndRaw = rememberTrackEndRaw;
    this.getLastTrackEndRaw = () => _lastTrackEndRaw;
    this.setLastTrackEndRaw = (v) => { _lastTrackEndRaw = v; };
    this.runTick = ({ timeOffset = 0, lastTrackEndRaw = null, wasTrackingBefore = true,
      isInitialLoad = false, currentTime = 0, duration = 0 }) => {
      _lastTrackEndRaw = lastTrackEndRaw;
      const v = { currentTime, duration };
      const performance = { now: () => 5000 };
      ${tickBlock}
      this.tickResult = {
        timeOffset,
        lastTrackEndRaw: _lastTrackEndRaw,
        guardAt: _trackStartGuardAt,
      };
    };
  `, context)
  return context
}

test('前の曲の終わりを控え、切り替わり直後の duration で上書きしない', () => {
  const context = makeContext()
  const firstTrack = { currentTime: 210, duration: 240 }
  context.rememberTrackEndRaw(firstTrack, 180, true)
  assert.equal(context.getLastTrackEndRaw(), 420)

  // 切り替わり直後: currentTime はもう次へ進み duration も次の曲のもの。
  // まだ tick が新しい曲を見ていないので、前の曲の終わりを上書きしない。
  const nextTrackInGap = { currentTime: 421.2, duration: 300 }
  context.rememberTrackEndRaw(nextTrackInGap, 180)
  assert.equal(context.getLastTrackEndRaw(), 420)
})

test('前の曲の終わり付近だけを次の曲頭として使う', () => {
  const context = makeContext()
  assert.equal(context.isNearPreviousTrackEnd(420, 420), true)
  assert.equal(context.isNearPreviousTrackEnd(421.2, 420), true)
  assert.equal(context.isNearPreviousTrackEnd(435, 420), true)
  // 歌声が少し遅れて進んだだけの範囲を越えたら、前の曲の終わりとはみなさない
  assert.equal(context.isNearPreviousTrackEnd(435.1, 420), false)
  // 終わりより手前・値が無い時はみなさない
  assert.equal(context.isNearPreviousTrackEnd(419.9, 420), false)
  assert.equal(context.isNearPreviousTrackEnd(421, null), false)
  assert.equal(context.isNearPreviousTrackEnd(NaN, 420), false)
})

test('自動で次の曲へ移った時は前の曲の終わりを曲頭にして歌詞の遅れを防ぐ', () => {
  const context = makeContext()
  context.runTick({
    timeOffset: 180,
    lastTrackEndRaw: 420,
    currentTime: 421.2, // メタデータ待ちで 1.2 秒進んでから気づいた
    duration: 300, // duration は次の曲の長さ
  })
  assert.equal(context.tickResult.timeOffset, 420) // 421.2 ではない
  assert.ok(Math.abs((421.2 - context.tickResult.timeOffset) - 1.2) < 1e-9) // 曲内時刻は正しく 1.2 秒
  // この曲の終わりは次に備えて 420 + 300 = 720 に更新
  assert.equal(context.tickResult.lastTrackEndRaw, 720)
  assert.equal(context.tickResult.guardAt, 5000)
})

test('手動で選び直して currentTime が 0 に戻った時は曲頭を 0 にする', () => {
  const context = makeContext()
  context.runTick({
    timeOffset: 180,
    lastTrackEndRaw: 420,
    currentTime: 0,
    duration: 250,
  })
  assert.equal(context.tickResult.timeOffset, 0)
  assert.equal(context.tickResult.lastTrackEndRaw, 250)
  assert.equal(context.tickResult.guardAt, 5000)
})

test('前の曲の終わりから大きく離れていれば従来どおり currentTime を使う', () => {
  const context = makeContext()
  context.runTick({
    timeOffset: 180,
    lastTrackEndRaw: 420,
    currentTime: 500,
    duration: 300,
  })
  assert.equal(context.tickResult.timeOffset, 500)
  assert.equal(context.tickResult.lastTrackEndRaw, 800)
})
