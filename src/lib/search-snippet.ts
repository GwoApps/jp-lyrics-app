/**
 * Match excerpt for song cards (ISSUES #547/#610).
 *
 * The list API publishes `search_lines`: original translations and romanized
 * readings paired with their folded comparison form, so the card can pick the
 * line that matched and highlight inside the ORIGINAL spelling — case, kana
 * script and punctuation survive, and neighbouring lines never merge. Titles
 * don't contribute a lyric line, so a title-only hit shows no snippet.
 *
 * Comparison already happened on the server through the same fold; this module
 * only maps the matched index from the folded form back onto the original line.
 * No HTML is produced here — callers render `keyword` as a <mark>.
 */

import type { LyricSearchLine } from './search-normalize.ts';

/** Maximum characters of the matched line kept on the card. */
const SNIPPET_MAX_CHARS = 40;
/** Per-side context budget around the keyword when a line must be trimmed. */
const CONTEXT_CHARS = 16;

export interface SearchSnippet {
  /** Text before the highlighted keyword (already includes a leading ellipsis if needed). */
  prefix: string;
  /** The exact matched substring in the original line, to be highlighted. */
  keyword: string;
  /** Text after the highlighted keyword (already includes a trailing ellipsis if needed). */
  suffix: string;
}

/** Ellipsis used on cards — independent of locale, like the rest of the UI. */
const LEADING_ELLIPSIS = '…';
const TRAILING_ELLIPSIS = '…';

/**
 * Pick the first indexed line whose folded form contains any query term and
 * build a short excerpt around that term. Returns `null` when there is no lyric
 * match (e.g. the song matched only by title/artist/album) or nothing to
 * highlight. `terms` are already normalized by `searchTerms`.
 */
export function buildSearchSnippet(lines: ReadonlyArray<LyricSearchLine> | null | undefined, terms: readonly string[]): SearchSnippet | null {
  if (!lines || terms.length === 0) return null;
  for (const { text, folded } of lines) {
    for (const term of terms) {
      const at = folded.indexOf(term);
      if (at < 0) continue;
      const keywordLength = mapOriginalLength(folded, text, at, term.length);
      return sliceAroundMatch(text, at, keywordLength);
    }
  }
  return null;
}

/**
 * `folded` is `text` after NFKC (width changes), kana folding and lowercasing —
 * all per-code-unit length-preserving. The only shrink is `\s+` → ' ' in
 * `normalizeSearchText`, so expand a match that lands inside a collapsed
 * whitespace run back onto every original whitespace code unit it covers.
 */
function mapOriginalLength(folded: string, original: string, at: number, foldedLength: number): number {
  const collapsedStart = countOriginalChars(folded, original, at);
  const collapsedEnd = countOriginalChars(folded, original, at + foldedLength);
  return collapsedEnd - collapsedStart;
}

/** How many original code units produce the first `foldedUnits` folded units. */
function countOriginalChars(folded: string, original: string, foldedUnits: number): number {
  if (foldedUnits <= 0) return 0;
  let foldedCount = 0;
  let originalUnits = 0;
  let inWhitespace = false;
  while (originalUnits < original.length && foldedCount < foldedUnits) {
    const char = original[originalUnits];
    const isWhitespace = /\s/.test(char);
    if (!isWhitespace) {
      foldedCount += 1;
      inWhitespace = false;
    } else if (!inWhitespace) {
      foldedCount += 1;
      inWhitespace = true;
    }
    originalUnits += 1;
  }
  return originalUnits;
}

/**
 * Trim a line to at most SNIPPET_MAX_CHARS around the match. The keyword's
 * position decides which side gets the ellipsis: a match near the start keeps
 * the text after it (trailing ellipsis), a match near the end keeps the text
 * before it (leading ellipsis), and a middle match keeps both sides.
 */
function sliceAroundMatch(line: string, matchIndex: number, matchLength: number): SearchSnippet {
  const keyword = line.slice(matchIndex, matchIndex + matchLength);

  if (line.length <= SNIPPET_MAX_CHARS) {
    return { prefix: line.slice(0, matchIndex), keyword, suffix: line.slice(matchIndex + matchLength) };
  }

  // Whether there is anything worth showing on each side of the keyword.
  const hasBefore = matchIndex > 0;
  const hasAfter = matchIndex + matchLength < line.length;

  // Context before the keyword, at most CONTEXT_CHARS.
  let start = Math.max(0, matchIndex - CONTEXT_CHARS);
  // Context after the keyword, at most CONTEXT_CHARS.
  let end = Math.min(line.length, matchIndex + matchLength + CONTEXT_CHARS);

  // Keep the total (context + ellipses + keyword) within the display budget.
  const overhead = keyword.length + (hasBefore ? LEADING_ELLIPSIS.length : 0) + (hasAfter ? TRAILING_ELLIPSIS.length : 0);
  const budget = SNIPPET_MAX_CHARS - overhead;
  let beforeLen = start === 0 ? matchIndex : matchIndex - start;
  let afterLen = end === line.length ? line.length - (matchIndex + matchLength) : end - (matchIndex + matchLength);

  if (beforeLen + afterLen > budget) {
    // The side with less room is the one that gets cut first. When both sides
    // are equal, favour the side the keyword is closer to — the natural
    // reading direction: early keywords show more of what follows, late
    // keywords show more of what precedes.
    if (beforeLen === afterLen) {
      if (matchIndex <= (line.length - matchLength) / 2) start = matchIndex;
      else end = matchIndex + matchLength;
    } else if (beforeLen < afterLen) {
      start = matchIndex;
    } else {
      end = matchIndex + matchLength;
    }
    beforeLen = start === 0 ? matchIndex : matchIndex - start;
    afterLen = end === line.length ? line.length - (matchIndex + matchLength) : end - (matchIndex + matchLength);
  }

  const prefix = (start > 0 ? LEADING_ELLIPSIS : '') + line.slice(start, matchIndex);
  const suffix = line.slice(matchIndex + matchLength, end) + (end < line.length ? TRAILING_ELLIPSIS : '');
  return { prefix, keyword, suffix };
}
