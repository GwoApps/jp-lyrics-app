'use client';

import type { FuriganaSegment, FuriganaLine } from './types';
import { COMPOUND_READINGS, isKanji, katakanaToHiragana } from './compound-readings';
import { splitJapaneseKanjiReading } from './japanese-kanji-reading';
import { isNonJapaneseCreditLine } from './credit-line';

// Singleton tokenizer — loaded once, reused across all calls
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tokenizerPromise: Promise<any> | null = null;

/**
 * Fetch the kuromoji-es module from the CDN and build a tokenizer.
 * Kept in one place so tests can swap the (unreachable from the test runner)
 * network step for a stub without touching the memoization logic.
 */
async function loadTokenizerFromCdn() {
  // Dynamic import from CDN — kuromoji-es is a pure ES module
  const cdnUrl = 'https://code4fukui.github.io/kuromoji-es/kuromoji.js';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mod: any = await import(/* webpackIgnore: true */ cdnUrl);
  return mod.kuromoji.createTokenizer();
}

let tokenizerLoader = loadTokenizerFromCdn;

/** Test-only: replace the CDN loader. Pair it with `resetTokenizer()`. */
export function __setTokenizerLoaderForTest(loader: () => Promise<unknown>): void {
  tokenizerLoader = loader;
}

/**
 * Lazily load the kuromoji-es tokenizer over the network.
 * Only fetched on first load; subsequent calls reuse the cached promise.
 *
 * Issue #280: a failed load must not be memoized. When the module import or the
 * dictionary download rejects, the singleton is cleared so the next call (the
 * UI "retry" button) starts a fresh attempt instead of replaying the same
 * rejected promise forever.
 */
export async function getTokenizer() {
  if (tokenizerPromise) return tokenizerPromise;

  const attempt = tokenizerLoader();

  tokenizerPromise = attempt;
  try {
    return await attempt;
  } catch (error) {
    // A failed attempt is not an "already loaded" tokenizer: allow a later retry.
    if (tokenizerPromise === attempt) tokenizerPromise = null;
    throw error;
  }
}

/** Test-only: drop the memoized tokenizer (or failed attempt) so the next call reloads. */
export function resetTokenizer(): void {
  tokenizerPromise = null;
}

/**
 * Post-process furigana segments to fix number+counter compounds.
 * kuromoji tokenizes 一人 as 一+人, giving wrong per-character readings.
 * This merges adjacent single-kanji segments and applies corrected readings.
 */
function fixCompoundReadings(segments: FuriganaSegment[]): FuriganaSegment[] {
  if (segments.length < 2) return segments;

  const result: FuriganaSegment[] = [];
  let i = 0;

  while (i < segments.length) {
    const seg = segments[i];

    // Look for runs of single-kanji segments that could be compounds
    if (seg.text.length === 1 && isKanji(seg.text) && seg.reading) {
      // Try progressively longer compounds (2-4 chars)
      let bestMerge: { text: string; reading: string; endIdx: number } | null = null;

      for (let len = 4; len >= 2; len--) {
        if (i + len > segments.length) continue;

        // Check if all segments in range are single-kanji with readings
        const allSingleKanji = segments.slice(i, i + len).every(
          (s) => s.text.length === 1 && isKanji(s.text) && s.reading
        );
        if (!allSingleKanji) continue;

        const compound = segments.slice(i, i + len).map((s) => s.text).join('');
        const corrected = COMPOUND_READINGS[compound];
        if (corrected) {
          bestMerge = { text: compound, reading: corrected, endIdx: i + len };
          break; // prefer longest match
        }
      }

      if (bestMerge) {
        // Merged kanji compounds keep the first token's part of speech so the
        // merged segment is never mistaken for a particle (issue #286).
        result.push({
          text: bestMerge.text,
          reading: bestMerge.reading,
          ...(seg.pos ? { pos: seg.pos } : {}),
        });
        i = bestMerge.endIdx;
        continue;
      }
    }

    result.push(seg);
    i++;
  }

  return result;
}

/**
 * Convert raw Japanese lyrics into furigana-annotated structure.
 * Runs entirely in the browser using kuromoji-es from CDN.
 * Dictionary (~17MB) is loaded only on first call, then cached.
 */
export async function convertToFuriganaClient(rawLyrics: string): Promise<FuriganaLine[]> {
  const tokenizer = await getTokenizer();
  const lines = rawLyrics.split('\n');
  const result: FuriganaLine[] = [];

  for (const line of lines) {
    // Issue #606: Chinese credit labels are not Japanese; leave them as
    // plain text instead of letting kuromoji invent ruby for 作词/作曲.
    if (isNonJapaneseCreditLine(line)) {
      result.push({ segments: line ? [{ text: line, reading: '' }] : [] });
      continue;
    }
    if (line.trim() === '') {
      // A CRLF blank row becomes "\r" after splitting on "\n". Keep its
      // original characters so the server's exact-source validation succeeds.
      result.push({ segments: line ? [{ text: line, reading: '' }] : [] });
      continue;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tokens: any[] = tokenizer.tokenize(line);
    const segments: FuriganaSegment[] = [];

    for (const token of tokens) {
      const text = token.surface_form;
      // kuromoji returns katakana reading; convert to hiragana
      const reading = token.reading ? katakanaToHiragana(token.reading) : '';
      // Only add reading for kanji-containing tokens where reading differs
      const hasKanji = [...text].some(isKanji);
      const finalReading = hasKanji && reading !== text ? reading : '';
      // Issue #286: keep the token's part of speech so the romanizer can apply
      // particle-only readings (は→wa, へ→e). Particles are kana tokens without
      // a reading, so without `pos` the sound change is impossible to detect.
      const pos = typeof token.pos === 'string' && token.pos ? token.pos : undefined;
      segments.push({ text, reading: finalReading, ...(pos ? { pos } : {}) });
    }

    result.push({ segments: fixCompoundReadings(segments).flatMap(splitJapaneseKanjiReading) });
  }

  return result;
}
