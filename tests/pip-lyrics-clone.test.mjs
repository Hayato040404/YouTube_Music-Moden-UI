import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const lyricsUi = readFileSync(join(root, 'src/js/module/lyrics-ui.js'), 'utf8');
const pip = readFileSync(join(root, 'src/js/module/pip-manager.js'), 'utf8');
const bridge = readFileSync(join(root, 'src/js/vendor/am-lyrics-bridge.js'), 'utf8');

test('renderLyrics は旧レンダラ行のクローンを次回PiPオープン用に保持する', () => {
  assert.match(lyricsUi, /ui\._lastLyricRowsFragment = fragment\.cloneNode\(true\)/);
  assert.match(lyricsUi, /ui\._lastLyricRowsMeta = \{ hasData, hasTimestamp \}/);
});

test('PiP開始時は保持した行を複製して歌詞を表示する(am-lyricsモードでも空にならない)', () => {
  assert.match(pip, /ui\._lastLyricRowsFragment/);
  assert.match(pip, /replaceChildren\(ui\._lastLyricRowsFragment\.cloneNode\(true\)\)/);
  // 画面状態クラスも開始時に合わせる
  assert.match(pip, /ytm-no-lyrics/);
  assert.match(pip, /ytm-no-timestamp/);
  // 旧コピー(innerHTML)はフォールバックとして残る
  assert.match(pip, /ui\.lyrics\.innerHTML/);
  // 複製行の語スパンを PiP の幅で測り直す
  assert.match(pip, /prefetchLyricLineSweeps\(/);
});

test('PiPを開き直した行にも現在行のハイライトが付く', () => {
  assert.match(lyricsUi, /const rowsDirty = targets\.some\(\(c\) => c\._ytmRowsDirty === true\)/);
  assert.match(lyricsUi, /\(activeChanged \|\| rowsDirty\) && \(rowsDirty \|\| !_previousActiveIndices\.has\(i\)\)/);
  assert.match(pip, /this\.pipLyricsContainer\._ytmRowsDirty = true/);
});

test('ブリッジは通常の再同期オフセットを少しずつ寄せる', () => {
  assert.match(bridge, /targetOffsetMs/);
  assert.match(bridge, /host\.offsetMs \+= Math\.abs\(delta\) > 1500 \? delta : Math\.max\(-25, Math\.min\(25, delta\)\)/);
  // 同期イベントは目標値だけを置く
  assert.match(bridge, /host\.targetOffsetMs = data\.ms - video\.currentTime \* 1000/);
  assert.doesNotMatch(bridge, /host\.offsetMs = data\.ms - video\.currentTime \* 1000/);
});

test('行クリック直後は同期イベントだけを無視し、時計は止めない', () => {
  // 900ms のガード中も syncPlayback は early return せず素通しする
  assert.match(bridge, /host\.seekGuardUntil = performance\.now\(\) \+ 900/);
  // ガード判定は同期イベント側の 1 箇所だけ(時計側では early return しない)
  const guardChecks = bridge.match(/if \(performance\.now\(\) < \(host\.seekGuardUntil \|\| 0\)\) \{/g) || [];
  assert.equal(guardChecks.length, 1);
});

test('一時停止中のシーク後は現在位置から歌詞位置を取り直す', () => {
  assert.match(bridge, /pausedMs = rawMs \+ host\.offsetMs/);
});

test('行クリック後は実メディア時刻から歌詞オフセットを学習する', () => {
  // 一時停止で 1-2ms 手前に着地してアクティブ行が消えるのを防ぐ
  assert.match(bridge, /host\.offsetMs = timestamp - media\.currentTime \* 1000/);
  assert.match(bridge, /host\.targetOffsetMs = host\.offsetMs/);
});
