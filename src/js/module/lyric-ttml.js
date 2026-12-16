/**
 * Writes lyric lines as the TTML <am-lyrics> reads, ported from
 * BitChord/web (app/src/lyrics/ttml.ts & model.ts), with an adapter for
 * YTM_Immersion's parsed/dynamic lyric lines.
 */
const LyricsTtml = (() => {
  const UNSPACED = /[\u3400-\u9fff\u3040-\u30ff\u3000-\u303f\uff00-\uffef\u0e00-\u0e7f]/;
  const isWhitespace = (c) => c !== undefined && /\s/.test(c);

  const joinsTight = (left, right) => {
    if (!left || !right) return false;
    const a = left.charAt(left.length - 1);
    const b = right.charAt(0);
    if (!a || !b) return false;
    if (isWhitespace(a) || isWhitespace(b)) return false;
    return UNSPACED.test(a) && UNSPACED.test(b);
  };

  const needsSpace = (previous, word) =>
    !!word.spaceBefore || !joinsTight(previous.text, word.text);

  const escapeXml = (text) =>
    String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const clock = (ms) => (Math.max(0, ms) / 1000).toFixed(3);

  const spansOf = (words) =>
    words
      .map((word, index) => {
        const gap = index > 0 && needsSpace(words[index - 1], word) ? ' ' : '';
        if (!word.syllables || !word.syllables.length) {
          return `${gap}<span begin="${clock(word.startMs)}" end="${clock(word.endMs)}">${escapeXml(word.text)}</span>`;
        }
        return (
          gap +
          word.syllables
            .map(
              (s) =>
                `<span begin="${clock(s.startMs)}" end="${clock(s.endMs)}">${escapeXml(
                  word.text.slice(s.startChar, s.endChar)
                )}</span>`
            )
            .join('')
        );
      })
      .join('');

  const writeTtml = (lines, language = 'en') => {
    const sung = (Array.isArray(lines) ? lines : []).filter((l) => !l.isGap);
    const timed = sung.some((l) => l.timeMs > 0 || (l.words && l.words.length > 0));
    const wordTimed = sung.some((l) => l.words && l.words.length > 0);
    const duet = sung.some((l) => l.alignment === 'end');

    const paragraphs = sung.map((l, index) => {
      const agent = duet ? ` ttm:agent="${l.alignment === 'end' ? 'v2' : 'v1'}"` : '';
      if (!timed) return `<p${agent}>${escapeXml(l.text)}</p>`;
      const next = sung[index + 1]?.timeMs;
      if (l.words && l.words.length) {
        const lastWordEnd = l.words[l.words.length - 1].endMs;
        const bgWords = l.background?.words;
        const bgLastEnd = bgWords && bgWords.length ? bgWords[bgWords.length - 1].endMs : 0;
        const lastEnd = Math.max(lastWordEnd, bgLastEnd);
        const background =
          bgWords && bgWords.length ? ` <span ttm:role="x-bg">${spansOf(bgWords)}</span>` : '';
        return `<p begin="${clock(l.timeMs)}" end="${clock(lastEnd)}"${agent}>${spansOf(l.words)}${background}</p>`;
      }
      const text = l.background ? `${l.text} ${l.background.text}` : l.text;
      const end = l.sungUntilMs ?? next ?? l.timeMs + 5000;
      return `<p begin="${clock(l.timeMs)}" end="${clock(Math.max(end, l.timeMs))}"${agent}>${escapeXml(text)}</p>`;
    });

    const agents = duet ? '<ttm:agent type="person" xml:id="v1"/><ttm:agent type="other" xml:id="v2"/>' : '';
    return (
      `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" ` +
      `xmlns:itunes="http://music.apple.com/lyric-ttml-internal" xml:lang="${escapeXml(language)}" ` +
      `itunes:timing="${wordTimed ? 'Word' : timed ? 'Line' : 'None'}">` +
      `<head><metadata>${agents}</metadata></head><body><div>${paragraphs.join('')}</div></body></tt>`
    );
  };

  /**
   * Convert YTM_Immersion's `chars` array (e.g. from dynamicLines / duetSubDynamicLines)
   * into BitChord's `LyricWord[]` with `syllables` so <am-lyrics> performs exact
   * word/syllable wiping without splitting words at spaces or joining CJK with spaces.
   */
  const charsToWords = (chars, fallbackStartMs, fallbackEndMs) => {
    if (!Array.isArray(chars) || !chars.length) return [];
    const words = [];
    let curText = '';
    let curSyllables = [];
    let pendingSpace = false;

    const flush = () => {
      if (!curText) return;
      const startMs = curSyllables[0].startMs;
      const endMs = curSyllables[curSyllables.length - 1].endMs;
      words.push({
        text: curText,
        startMs,
        endMs: Math.max(startMs, endMs),
        spaceBefore: pendingSpace,
        syllables: curSyllables,
      });
      curText = '';
      curSyllables = [];
      pendingSpace = false;
    };

    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const text = String(ch?.c ?? ch?.text ?? ch?.caption ?? '');
      if (!text) continue;
      if (/^\s+$/.test(text)) {
        flush();
        pendingSpace = true;
        continue;
      }

      const startRaw = typeof ch.startMs === 'number' ? ch.startMs
        : typeof ch.t === 'number' ? ch.t
        : typeof ch.time === 'number' ? ch.time * 1000
        : fallbackStartMs;
      const nextCh = chars[i + 1];
      const nextStart = nextCh
        ? (typeof nextCh.startMs === 'number' ? nextCh.startMs
          : typeof nextCh.t === 'number' ? nextCh.t
          : typeof nextCh.time === 'number' ? nextCh.time * 1000
          : null)
        : null;
      const endRaw = typeof ch.endMs === 'number' ? ch.endMs
        : (typeof nextStart === 'number' && nextStart >= startRaw) ? nextStart
        : fallbackEndMs;

      const startMs = Math.max(0, Math.round(startRaw));
      const endMs = Math.max(startMs + 20, Math.round(endRaw));

      // Split leading/trailing spaces if a chunk carries them
      const leadSpace = /^\s/.test(text);
      const trailSpace = /\s$/.test(text);
      const trimmed = text.trim();
      if (!trimmed) {
        flush();
        pendingSpace = true;
        continue;
      }
      if (leadSpace) {
        flush();
        pendingSpace = true;
      }
      const startChar = curText.length;
      curText += trimmed;
      curSyllables.push({
        startMs,
        endMs,
        startChar,
        endChar: curText.length,
      });
      if (trailSpace) {
        flush();
        pendingSpace = true;
      }
    }
    flush();
    return words;
  };

  /**
   * Build TTML from YTM_Immersion's `data` (parsed lyrics lines) and optional
   * dynamic line resolver `resolveDyn(line, index)`.
   */
  const fromYtmLines = (data, { hasTimestamp = true, resolveDyn = (l) => l?._resolvedDyn || null, language = 'en' } = {}) => {
    if (!Array.isArray(data) || !data.length) return '';
    const lines = [];
    for (let i = 0; i < data.length; i++) {
      const line = data[i];
      if (!line) continue;
      const text = String(line.text ?? '').trim();
      const timeSec = typeof line.time === 'number' && Number.isFinite(line.time) ? line.time : 0;
      const nextSec = typeof data[i + 1]?.time === 'number' && Number.isFinite(data[i + 1].time)
        ? data[i + 1].time
        : null;
      const timeMs = hasTimestamp ? Math.max(0, Math.round(timeSec * 1000)) : 0;
      const nextMs = nextSec !== null ? Math.max(timeMs, Math.round(nextSec * 1000)) : timeMs + 5000;

      if (!text) {
        lines.push({ isGap: true, timeMs, text: '', words: [] });
        continue;
      }

      const dyn = typeof resolveDyn === 'function' ? resolveDyn(line, i) : null;
      let words = [];
      if (hasTimestamp && dyn && Array.isArray(dyn.chars) && dyn.chars.length) {
        words = charsToWords(dyn.chars, timeMs, nextMs);
      }

      let background = null;
      if (hasTimestamp && dyn?.bg && Array.isArray(dyn.bg.chars) && dyn.bg.chars.length) {
        const bgStartMs = typeof dyn.bg.startMs === 'number' ? dyn.bg.startMs : timeMs;
        const bgEndMs = typeof dyn.bg.endMs === 'number' ? dyn.bg.endMs : nextMs;
        const bgWords = charsToWords(dyn.bg.chars, bgStartMs, bgEndMs);
        if (bgWords.length) {
          background = { words: bgWords, text: bgWords.map((w) => w.text).join(' ') };
        }
      }

      const sungUntilMs = hasTimestamp
        ? (typeof line._dynamicRenderEndSec === 'number'
          ? Math.round(line._dynamicRenderEndSec * 1000)
          : nextSec !== null
            ? nextMs
            : timeMs + 5000)
        : undefined;

      lines.push({
        isGap: false,
        timeMs,
        sungUntilMs,
        text,
        words,
        background,
        alignment: line.duetSide === 'right' ? 'end' : 'start',
      });
    }
    return writeTtml(lines, language);
  };

  return { writeTtml, charsToWords, fromYtmLines };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = LyricsTtml;
}
