// 歌詞の遅延(ms)を曲ごとに保存する。
//
// 以前は全体値(ytm_sync_offset)だけで、曲が変わると 0 に戻すか、
// 「リセットしない」を選ぶと全曲に同じ遅延を引きずっていた。
// 曲ごとに保存し、同じ曲では自動で戻り、曲が変わっても他の曲の
// 遅延を持ち込まないことが要件。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const ui = read('src/js/module/lyrics-ui.js')
const css = read('src/css/style.css')
const ns = read('src/js/module/namespace.js')
const uiJson = JSON.parse(read('src/lang/ui.json'))

const slice = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to))

const makeOffsetApi = ({ stored = {}, currentKey = 'Song A///Artist', videoId = 'vidA', saveSyncOffset = false } = {}) => {
  const store = new Map(Object.entries(stored))
  const video = { currentTime: 10, paused: true, ended: false, readyState: 4 }
  const synced = []
  const valueEl = { textContent: '' }
  const statusEl = { textContent: '', classList: { toggle() {} } }
  const input = { valueAsNumber: NaN }
  const context = {
    console,
    Math, Number, Object, Array, Promise, JSON,
    setTimeout, clearTimeout,
    config: { syncOffset: 0, saveSyncOffset },
    currentKey,
    currentLyricsVideoId: videoId,
    ui: {
      uploadMenu: {
        querySelector: (sel) => (sel.includes('offset-value') ? valueEl : statusEl),
      },
      amHost: { sync: (t, playing) => synced.push({ t, playing }) },
      _amDiscontinuity: 0,
    },
    document: {
      getElementById: (id) => (id === 'sync-offset-input' ? input : null),
      querySelector: (sel) => (sel === 'video' ? video : null),
    },
    t: (k) => k,
    storage: {
      get: async (k) => (store.has(k) ? store.get(k) : null),
      set: async (k, v) => { store.set(k, v) },
      remove: async (k) => { store.delete(k) },
    },
    // 実装と同じ式(曲内時刻 + 遅延)
    getCurrentPlaybackTimeSec: () => video.currentTime + context.config.syncOffset / 1000,
  }
  vm.createContext(context)
  vm.runInContext(`
    ${slice(ui, '// ── ズレ直し（曲ごと）', '// 取得元バッジから歌詞メニューを開く。')}
    this.__api = {
      applyLyricOffsetMs, restoreLyricOffsetForTrack, ensureLyricOffsetsByTrackLoaded,
      clampLyricOffsetMs, normalizeLyricOffsetsByTrack, formatLyricOffset,
      getLyricOffsetTrackKey, hasSavedLyricOffsetForTrack,
    };
  `, context)
  const flushPersist = () => new Promise((r) => setTimeout(r, 320))
  return { ...context.__api, context, store, video, synced, valueEl, statusEl, input, flushPersist }
}

test('曲ごとの遅延を保存し、0に戻すと消える', async () => {
  const c = makeOffsetApi()
  c.applyLyricOffsetMs(300)
  assert.equal(c.context.config.syncOffset, 300)
  assert.equal(c.formatLyricOffset(c.context.config.syncOffset), '+300 ms')
  await c.flushPersist()
  assert.deepEqual(JSON.parse(JSON.stringify(c.store.get('ytm_lyric_offsets_by_track'))), { 'Song A///Artist': 300 })

  c.applyLyricOffsetMs(0)
  assert.equal(c.context.config.syncOffset, 0)
  await c.flushPersist()
  assert.deepEqual(JSON.parse(JSON.stringify(c.store.get('ytm_lyric_offsets_by_track'))), {})
})

test('保存済みの曲では自動で戻り、別の曲には持ち込まない', async () => {
  const c = makeOffsetApi({
    stored: { ytm_lyric_offsets_by_track: { 'Song A///Artist': -450, 'Song B///Artist': 1200 } },
    currentKey: 'Song A///Artist',
  })
  assert.equal(await c.restoreLyricOffsetForTrack('Song A///Artist'), -450)
  assert.equal(c.hasSavedLyricOffsetForTrack('Song A///Artist'), true)
  assert.equal(await c.restoreLyricOffsetForTrack('Song B///Artist'), 1200)

  // 設定も保存済みも無い曲は 0(前の曲の遅延を引きずらない)
  assert.equal(await c.restoreLyricOffsetForTrack('Song C///Artist'), 0)
})

test('「リセットしない」設定の時だけ、保存の無い曲は全体値を継ぐ', async () => {
  const c = makeOffsetApi({ saveSyncOffset: true })
  c.context.config.syncOffset = 250
  assert.equal(await c.restoreLyricOffsetForTrack('Unset///Artist'), 250)
})

test('極端な値は ±10000ms で止める(ms表示で丸めない)', async () => {
  const c = makeOffsetApi()
  assert.equal(c.clampLyricOffsetMs(999999), 10000)
  assert.equal(c.clampLyricOffsetMs(-999999), -10000)
  assert.equal(c.formatLyricOffset(250), '+250 ms')
  assert.equal(c.formatLyricOffset(-150), '-150 ms')
  assert.equal(c.formatLyricOffset(0), '0 ms')
  c.applyLyricOffsetMs(999999)
  await c.flushPersist()
  assert.deepEqual(JSON.parse(JSON.stringify(c.store.get('ytm_lyric_offsets_by_track'))), { 'Song A///Artist': 10000 })
})

test('一時停止中でも遅延を変えると歌詞の同期がすぐ進む(止まったままにならない)', async () => {
  const c = makeOffsetApi()
  c.applyLyricOffsetMs(500)
  // video は一時停止中。同期は遅延込みの時刻で1回届くはず
  assert.ok(c.synced.length >= 1, 'amHost.sync が呼ばれていない')
  assert.equal(c.synced.at(-1).playing, false)
  assert.ok(Math.abs(c.synced.at(-1).t - 10.5) < 1e-9, `sync=${c.synced.at(-1).t}`)
})

test('曲名がまだ取れない時は動画IDで保存する', async () => {
  const c = makeOffsetApi({ currentKey: null, videoId: 'abc123' })
  assert.equal(c.getLyricOffsetTrackKey(), 'video:abc123')
  c.applyLyricOffsetMs(200)
  await c.flushPersist()
  assert.deepEqual(JSON.parse(JSON.stringify(c.store.get('ytm_lyric_offsets_by_track'))), { 'video:abc123': 200 })
})

test('壊れた保存値は捨てる', async () => {
  const c = makeOffsetApi()
  assert.deepEqual(JSON.parse(JSON.stringify(c.normalizeLyricOffsetsByTrack(null))), {})
  assert.deepEqual(JSON.parse(JSON.stringify(c.normalizeLyricOffsetsByTrack([['x', 1]]))), {})
  assert.deepEqual(
    JSON.parse(JSON.stringify(c.normalizeLyricOffsetsByTrack({ a: 0, b: 'nope', c: 300, d: 999999 }))),
    { c: 300, d: 10000 },
  )
})

test('曲切替時は保存済み遅延を戻し、全体値を0で潰さない', () => {
  const block = slice(ui, 'if (currentKey !== key', 'clearLyricsLateRetry();')
  assert.match(block, /await restoreLyricOffsetForTrack\(key\);/)
  assert.doesNotMatch(block, /storage\.set\('ytm_sync_offset', 0\)/)
})

test('設定パネルの数値も曲ごとに保存され、上限で止める', () => {
  assert.match(ui, /config\.syncOffset = clampLyricOffsetMs\(Number\.isNaN\(offsetVal\) \? 0 : offsetVal\);/)
  assert.match(ui, /saveLyricOffsetForTrack\(getLyricOffsetTrackKey\(\), config\.syncOffset\);/)
  assert.match(ui, /id="sync-offset-input"[^>]*min="-10000" max="10000" step="50"/)
  assert.match(ui, /id="sync-offset-track-hint"/)
})

test('設定リセットで曲ごとの遅延も消える', () => {
  assert.match(ui, /'ytm_lyric_offsets_by_track',/)
})

test('保存状態の注記がメニューと設定に出る(CSSと言語文言)', () => {
  assert.match(ui, /data-role="offset-track-status"/)
  assert.match(css, /\.ytm-offset-track-status\s*\{/)
  assert.match(css, /\.ytm-offset-track-status\.is-saved\s*\{/)
  for (const lang of ['ja', 'en', 'ko', 'zh']) {
    assert.ok(uiJson[lang].menu_offset_saved_track, `${lang}: menu_offset_saved_track`)
    assert.ok(uiJson[lang].menu_offset_this_track, `${lang}: menu_offset_this_track`)
    assert.ok(uiJson[lang].settings_sync_offset_this_track, `${lang}: settings_sync_offset_this_track`)
    assert.ok(uiJson[lang].settings_sync_offset_saved_track, `${lang}: settings_sync_offset_saved_track`)
  }
  assert.match(ns, /settings_sync_offset_this_track:/)
})
