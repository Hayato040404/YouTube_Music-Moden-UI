// 最終チェックで直した細かい不具合の回帰テスト。
// - Up Next(対象コンテナ)でも曲切り替わり中の誤描画ガードが効くこと
// - 歌詞ブリッジは全ホスト非表示時に rAF を止め、250ms タイマで復帰を見張ること
// - フルスクリーンボタンのアイコンが付与時点で正しく、
//   再生バーは video 要素をキャッシュして毎フレーム検索しないこと
// - 流体背景の contextlost 再初期化が、現在のホストへ向くこと

import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const queue = read('src/js/module/queue-manager.js')
const bridge = read('src/js/vendor/am-lyrics-bridge.js')
const player = read('src/js/module/bitchord-player.js')
const fluid = read('src/js/module/fluid-bg.js')

test('Up Next でも描画済みなら曲切り替わり中の誤描画を止める', () => {
  // 署名はコンテナごとに持つ。対象コンテナのガードが外れていると
  // 再生中が見つからない瞬間に先頭を「再生中」として描き直してしまう。
  assert.match(queue, /const renderedSignature = targetContainer \? container\._renderedSignature : this\._renderedSignature;/)
  assert.match(queue, /if \(renderedSignature\) return;/)
  assert.doesNotMatch(queue, /if \(renderedSignature && !targetContainer\)/)
})

test('Up Next は曲送り・行クリック後も最新状態に追随する', () => {
  assert.match(queue, /if \(targetContainer\) this\._targetContainer = targetContainer;/)
  assert.match(queue, /sourceContainer: targetContainer/)
  assert.match(queue, /if \(sourceContainer && sourceContainer\.isConnected\) this\.syncQueue\(sourceContainer\)/)
  assert.match(queue, /const syncTarget = \(\) => \{/)
})

test('歌詞ブリッジは全ホスト非表示時は rAF を止める', () => {
  assert.match(bridge, /let hiddenTimer = 0;/)
  assert.match(bridge, /hostList\.every\(\(host\) => host\.hidden\)/)
  assert.match(bridge, /hiddenTimer = setTimeout\(/)
  // 表示復帰の合図では即座に rAF を再開する。タイマと二重に走らない。
  assert.match(bridge, /const startTick = \(\) => \{/)
  assert.match(bridge, /if \(!rafId && hostList\.length\) rafId = requestAnimationFrame\(tick\);/)
  assert.match(bridge, /startTick\(\);\s*\n\s*positionHost\(host\);/)
})

test('フルスクリーンボタンのアイコンは付与時点で決まる', () => {
  assert.match(player, /document\.addEventListener\('fullscreenchange', syncFsIcon\);\s*\n\s*syncFsIcon\(\);/)
})

test('再生バーは video 要素をキャッシュする', () => {
  assert.match(player, /let cachedVideo = null;/)
  assert.match(player, /const findVideo = \(\) => \{\s*if \(cachedVideo && cachedVideo\.isConnected\) return cachedVideo;/)
  assert.match(player, /const updateLoop = \(\) => \{\s*const v = findVideo\(\);/)
})

test('流体背景の contextlost は現在のホストで再初期化する', () => {
  assert.match(fluid, /let activeHost = null;/)
  assert.match(fluid, /if \(host\) activeHost = host;/)
  assert.match(fluid, /if \(shown && activeHost\) init\(activeHost\);/)
})
