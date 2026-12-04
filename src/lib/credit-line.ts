/**
 * Issue #606: lyric providers often prepend credit rows such as 「作词：周杰伦」
 * or 「作曲：林俊杰」. A Japanese tokenizer reads the Chinese label as
 * 「さくし」 and attaches ruby to it. Only skip lines that are high-confidence
 * non-Japanese credits; ambiguous Japanese credits keep their generated ruby.
 */

const LRC_TIMESTAMP_RE = /^\s*(?:\[[^\]]*\]\s*)+/u;

// Line-leading credit label followed by an explicit colon. Lyrics that merely
// mention 作词/作曲 in the body, and no-colon credit-like rows, stay untouched.
const CREDIT_LABEL_RE = /^\s*[\[\(（【]?\s*(?:作\s*[词詞]\s*|作\s*曲\s*|編\s*曲\s*|编\s*曲\s*|作\s*歌\s*)\s*(?:[\]\)）】]\s*)?[:：]/u;

// Any kana makes the line mixed/Japanese — the safe default is to keep ruby.
const KANA_RE = /[\u3040-\u30ff]/u;

// Simplified-only glyphs: their traditional/Japanese form is a different
// character, so seeing one in a credit row is strong evidence of Chinese text.
// Shared glyphs (曲, 歌, 山, 田, 林…) are deliberately absent — 「作曲：山田太郎」
// is ambiguous and keeps its ruby. The simplified label 词/编 counts too.
const SIMPLIFIED_ONLY_HAN = /[词编杰伦陈刘杨赵伟华丽丰军义马鸟车门问闻读语说谁请认让计订汉仅对队办边过还进远连迟达运这个为从众传伤们优级纪纸纹纯线给统绝类无红绿书长风飞东时乐页显]/u;

/**
 * True only for a line-leading, colon-terminated credit row containing a
 * simplified-only Chinese glyph and no kana. Japanese credits (作詞/作曲 with
 * kana or only shared glyphs) and ordinary lyrics are excluded.
 */
export function isNonJapaneseCreditLine(rawLine: string): boolean {
  const withoutTimestamp = rawLine.replace(LRC_TIMESTAMP_RE, '');
  // A bracket-wrapped credit like `[作词:周杰伦]` is itself bracketed; the
  // timestamp stripper would eat it. Consider both the raw and stripped forms.
  return [withoutTimestamp, rawLine].some((line) =>
    CREDIT_LABEL_RE.test(line)
    && !KANA_RE.test(line)
    && SIMPLIFIED_ONLY_HAN.test(line)
  );
}
