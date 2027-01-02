// 連続再生(ギャップレス再生)で前の曲の続きから累積するのは
// video.currentTime だけで、video.duration は曲ごとの長さのまま。
// duration から曲頭 offset を引くと自動で次の曲へ移った時に残り十数秒の
// 誤った長さになるので、曲内の長さは duration をそのまま使うことを固定する。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const ui = read('src/js/module/lyrics-ui.js')
const nowPlaying = read('src/js/module/now-playing.js')

const slice = (src, from, to) => {
  const start = src.indexOf(from)
  const end = src.indexOf(to, start)
  assert.ok(start !== -1 && end !== -1, `切り出しの目印が無い: ${from}`)
  return src.slice(start, end)
}

test('lyrics-ui の曲内 duration は曲頭 offset を引かない', () => {
  const helper = slice(
    ui,
    'const effectivePlaybackOffset = (video) => {',
    '// ── 動画モードの時刻合わせ(MV ⇔ 音源) ─────────────────────',
  )
  const context = vm.createContext({ Number, Math })
  vm.runInContext(`
    let timeOffset = 180;
    let currentVideo = { currentTime: 210, duration: 420 };
    const document = { querySelector: () => currentVideo };
    ${helper}
    this.getLocalPlaybackDuration = getLocalPlaybackDuration;
    this.getCurrentPlaybackDuration = getCurrentPlaybackDuration;
    this.setOffset = (v) => { timeOffset = v; };
    this.setVideo = (v) => { currentVideo = v; };
  `, context)

  // 自動で次の曲へ移った時: currentTime は累積するが duration は曲ごと。
  // 前の曲の offset を引くと 240 - 222 = 18 秒になってしまう。
  assert.equal(context.getCurrentPlaybackDuration(), 420)
  context.setOffset(222)
  context.setVideo({ currentTime: 225, duration: 240 })
  assert.equal(context.getCurrentPlaybackDuration(), 240)
  assert.equal(context.getLocalPlaybackDuration({ currentTime: 225, duration: 240 }), 240)
  // 曲が頭から掛け直された(currentTime が offset 未満)でも duration はそのまま
  assert.equal(context.getLocalPlaybackDuration({ currentTime: 3, duration: 420 }), 420)
  // offset が無い初回曲はそのまま
  context.setOffset(0)
  assert.equal(context.getLocalPlaybackDuration({ currentTime: 30, duration: 240 }), 240)
  // 長さがまだ無い時は null
  assert.equal(context.getLocalPlaybackDuration({ currentTime: 30, duration: NaN }), null)
  assert.equal(context.getLocalPlaybackDuration({ currentTime: 30, duration: 0 }), null)
  // 読むだけで offset を書き換えない
  context.setOffset(180)
  context.setVideo({ currentTime: 3, duration: 420 })
  context.getCurrentPlaybackDuration()
  assert.equal(context.getLocalPlaybackDuration({ currentTime: 225, duration: 240 }), 240)
})

test('曲別 duration はページの橋渡しの lengthSeconds を使い、累積 duration に落ちない', () => {
  const helper = slice(
    ui,
    'const effectivePlaybackOffset = (video) => {',
    '// ── 動画モードの時刻合わせ(MV ⇔ 音源) ─────────────────────',
  )
  let attr = 'track1:192';
  const context = vm.createContext({
    Number,
    Math,
    document: {
      documentElement: { getAttribute: (name) => name === 'data-ytmi-track-duration' ? attr : null },
      querySelector: () => ({ currentTime: 250, duration: 421.3 }),
    },
  })
  vm.runInContext(`
    let timeOffset = 180;
    ${helper}
    this.getLocalPlaybackDuration = getLocalPlaybackDuration;
    this.getCurrentPlaybackDuration = getCurrentPlaybackDuration;
    this.setActive = (id) => { _activePlaybackTrackId = id; };
  `, context)

  context.setActive('track1')
  // 実機の自動再生: video.duration は次の曲の先読み分まで伸びている(421.3)
  // が、曲そのものの長さは 192 秒
  assert.equal(context.getCurrentPlaybackDuration(), 192)

  // 切り替わり直後: 橋渡しがもう次の曲を指しても、追跡中の曲 ID の長さを返す
  attr = 'track2:166'
  assert.equal(context.getCurrentPlaybackDuration(), 192)
  context.setActive('track2')
  assert.equal(context.getCurrentPlaybackDuration(), 166)

  // 橋渡しが在るのに、今の曲の長さがまだ分からない時は null。
  // 累積した video.duration を曲の長さとして返さない
  attr = 'track3:'
  context.setActive('track3')
  assert.equal(context.getCurrentPlaybackDuration(), null)
})

test('歌詞 UI の各所が曲ごとの duration を使う', () => {
  // 取得元へ送る duration_sec(2箇所)は曲内の長さ
  assert.equal(
    (ui.match(/const localDurationSec = getLocalPlaybackDuration\(videoEl\);/g) || []).length,
    2,
  )
  assert.doesNotMatch(ui, /Math\.round\(videoEl\.duration\)/)
  // 歌詞の進行クランプ・完了判定・rAF ループも曲内の長さ
  assert.match(ui, /const duration = getLocalPlaybackDuration\(v\);/)
  assert.match(ui, /refreshCompletedLyrics\(getCurrentPlaybackTimeSec\(\), getCurrentPlaybackDuration\(\)\)/)
  assert.match(ui, /if \(localDuration > 0\) t = Math\.min\(t, localDuration\);/)
  assert.doesNotMatch(ui, /const duration = v \? v\.duration : 0;/)
})

test('Discord の now-playing も曲内の長さを送る', () => {
  assert.match(ui, /getCurrentPlaybackDuration,\n\s*refreshPlayback:/)
  assert.match(nowPlaying, /typeof getCurrentPlaybackDuration === 'function'/)
  assert.match(nowPlaying, /const rawDuration = Number\.isFinite\(localDuration\) \? localDuration : media\.duration;/)
})
