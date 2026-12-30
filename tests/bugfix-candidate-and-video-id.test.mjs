import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { extractVideoIdFromUrl } from '../src/js/module/api.js';

const background = fs.readFileSync(new URL('../src/js/background.js', import.meta.url), 'utf8');

test('extractVideoIdFromUrl handles youtu.be paths and Shorts URLs', () => {
  assert.equal(extractVideoIdFromUrl('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoIdFromUrl('https://youtu.be/dQw4w9WgXcQ?t=42'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoIdFromUrl('https://youtu.be/dQw4w9WgXcQ/'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoIdFromUrl('https://www.youtu.be/dQw4w9WgXcQ/extra'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoIdFromUrl('https://www.youtube.com/shorts/abcDEF12345?feature=share'), 'abcDEF12345');
  assert.equal(extractVideoIdFromUrl('https://music.youtube.com/watch?v=xyz12345678'), 'xyz12345678');
  assert.equal(extractVideoIdFromUrl('https://youtu.be/'), null);
  assert.equal(extractVideoIdFromUrl('not a url'), null);
  assert.equal(extractVideoIdFromUrl(''), null);
});

test('provider candidate offer catches sendMessage rejection and allows retry', () => {
  const start = background.indexOf('const offerProviderCandidate = (providerId, res) => {');
  assert.ok(start >= 0);
  const body = background.slice(start, background.indexOf('const asHubResult =', start));
  // sendMessage の戻り値(Promise)に catch を付け、投げっぱなしにしない
  assert.match(body, /if \(sent && typeof sent\.catch === 'function'\)/);
  assert.match(body, /sent\.catch\(\(e\) => \{[\s\S]*?offeredProviderCandidates\.delete\(providerId\);/);
  // 同期例外でも提示済みの印を戻す
  assert.match(body, /catch \(e\) \{\s*offeredProviderCandidates\.delete\(providerId\);/);
});
