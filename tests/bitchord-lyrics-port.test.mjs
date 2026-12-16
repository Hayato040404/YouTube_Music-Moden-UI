import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const LyricClock = require('../src/js/module/lyric-clock.js');
const LyricsTtml = require('../src/js/module/lyric-ttml.js');

test('LyricClock steers smoothly and handles hold/restart/discontinuity', () => {
  const clock = new LyricClock(1000);
  assert.equal(clock.frame(100, 1000, 100, 0), 1000);
  // Advance 500ms at 1x rate
  const next = clock.frame(600, 1500, 600, 0);
  assert.ok(next >= 1490 && next <= 1510, `expected ~1500, got ${next}`);

  // Hold while paused
  clock.hold(2000, 700);
  assert.equal(clock.displayedMs, 2000);
  clock.restart();

  // Announced discontinuity jumps to new target
  assert.equal(clock.frame(800, 2000, 800, 1), 2000);
  const jumped = clock.frame(816, 10000, 816, 2);
  assert.equal(jumped, 10000);
});

test('LyricsTtml writes TTML without spaces between Japanese words and with spaces for English', () => {
  const jaTtml = LyricsTtml.fromYtmLines([
    {
      time: 1.0,
      text: '寒さが',
      _resolvedDyn: {
        chars: [
          { c: '寒', startMs: 1000, endMs: 1200 },
          { c: 'さ', startMs: 1200, endMs: 1400 },
          { c: 'が', startMs: 1400, endMs: 1600 },
        ],
      },
    },
  ]);
  assert.match(jaTtml, /itunes:timing="Word"/);
  assert.match(jaTtml, />寒<\/span><span[^>]*>さ<\/span><span[^>]*>が<\/span>/);
  assert.doesNotMatch(jaTtml, />寒<\/span> <span/);

  const enTtml = LyricsTtml.fromYtmLines([
    {
      time: 2.0,
      text: 'Hello world',
      _resolvedDyn: {
        chars: [
          { c: 'He', startMs: 2000, endMs: 2200 },
          { c: 'llo', startMs: 2200, endMs: 2400 },
          { c: ' ', startMs: 2400, endMs: 2450 },
          { c: 'world', startMs: 2450, endMs: 2800 },
        ],
      },
    },
  ]);
  assert.match(enTtml, />He<\/span><span[^>]*>llo<\/span> <span[^>]*>world<\/span>/);
});

test('LyricsTtml supports duets (v1/v2) and background vocals (x-bg)', () => {
  const ttml = LyricsTtml.fromYtmLines([
    {
      time: 1.0,
      text: 'Lead line',
      duetSide: 'left',
      _resolvedDyn: {
        chars: [{ c: 'Lead', startMs: 1000, endMs: 1500 }],
        bg: {
          startMs: 1600,
          endMs: 2000,
          chars: [{ c: 'echo', startMs: 1600, endMs: 2000 }],
        },
      },
    },
    {
      time: 3.0,
      text: 'Answer line',
      duetSide: 'right',
    },
  ]);
  assert.match(ttml, /<ttm:agent type="person" xml:id="v1"\/>/);
  assert.match(ttml, /<ttm:agent type="other" xml:id="v2"\/>/);
  assert.match(ttml, /ttm:agent="v1"/);
  assert.match(ttml, /ttm:agent="v2"/);
  assert.match(ttml, /<span ttm:role="x-bg"><span[^>]*>echo<\/span><\/span>/);
});

test('LyricsTtml handles untimed lyrics', () => {
  const ttml = LyricsTtml.fromYtmLines([{ text: 'Plain line' }], { hasTimestamp: false });
  assert.match(ttml, /itunes:timing="None"/);
  assert.match(ttml, /<p>Plain line<\/p>/);
});
