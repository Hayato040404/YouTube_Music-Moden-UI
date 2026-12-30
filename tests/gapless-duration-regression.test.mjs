// 連続再生(ギャップレス再生)では video.currentTime だけでなく
// video.duration も前の曲のぶんを含む累積値になる。
// 曲内の長さを duration - 曲頭 offset で出し、バー・歌詞・外部通知の
// すべてが累積値を表示/送信しないことを固定する。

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

test('lyrics-ui の曲内 duration は累積 duration から曲頭 offset を引く', () => {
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

  // 3分の曲の次に4分の曲: duration は 7分、曲内の長さは 4分
  assert.equal(context.getCurrentPlaybackDuration(), 240)
  assert.equal(context.getLocalPlaybackDuration({ currentTime: 420, duration: 420 }), 240)
  // 曲が頭から掛け直された(currentTime が offset 未満)なら offset は効かない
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
  assert.equal(context.getLocalPlaybackDuration({ currentTime: 210, duration: 420 }), 240)
})

test('歌詞 UI の各所が累積 duration を直接使わない', () => {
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
