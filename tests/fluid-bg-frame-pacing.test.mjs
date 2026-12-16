// BitChord/web MeshBackdrop frame pacing (fluid-bg.js).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const src = fs.readFileSync(new URL('../src/js/module/fluid-bg.js', import.meta.url), 'utf8')

test('描いた後は rAF をすぐ頼まず、タイマーで待つ', () => {
  assert.match(src, /waitTimer = setTimeout\(\(\) => \{[\s\S]*?requestAnimationFrame\(tick\)/)
})

test('止める時はタイマーも止め、動いているかはタイマーも含めて答える', () => {
  assert.match(src, /const stop = \(\) => \{[\s\S]*?clearTimeout\(waitTimer\);[\s\S]*?\};/)
  assert.match(src, /if \(!rafId && !waitTimer\) rafId = requestAnimationFrame\(tick\);/)
  assert.match(src, /isRunning: \(\) => !!\(rafId \|\| waitTimer\)/)
})
