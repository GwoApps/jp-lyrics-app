import { verifiedArtistReading } from './artist-readings.ts';
import { foldKatakanaToHiragana } from './japanese-fold.ts';
import { parseTranslationCache } from './translation/parse.ts';
import { applyParticleReadings, romanizeJapanese, romanizeLyricsReading } from './romaji.ts';
import { splitArtists } from './artists.ts';
import type { FuriganaLine } from './types.ts';

/**
 * Fold a string for *search comparison only* (ISSUE #426).
 *
 * Three transforms, because each one is a real thing people type into a
 * Japanese song library:
 *
 * - `NFKC` — width/compatibility forms. A Japanese IME in direct-input mode
 *   produces full-width latin (`ｓｅａｇｌａｓｓ`), and half-width katakana
 *   (`ｻﾖﾅﾗ`) must reach the full-width block before folding can see it.
 * - `foldKatakanaToHiragana` — the same reading is written in two scripts
 *   (「サヨナラ」/「さよなら」). Folding both sides onto hiragana makes them equal.
 * - lowercase — `SEAGLASS` / `Dive iN`.
 *
 * Whitespace is collapsed but *kept*: callers split on it and AND the terms, so
 * 「さよなら キス」 narrows the result instead of matching nothing.
 *
 * Never render the result and never send it to a lyric source — hand the
 * original text to the UI and to any API.
 */
export function normalizeSearchText(value: string): string {
  return foldKatakanaToHiragana(value.normalize('NFKC'))
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split a raw query into normalized terms; `[]` means "no query". */
export function searchTerms(query: string): string[] {
  return normalizeSearchText(query).split(' ').filter(Boolean);
}

/** One displayable line indexed for search, paired with its comparison form. */
export interface LyricSearchLine {
  /** Original spelling (case, kana script, punctuation) for the card snippet. */
  text: string;
  /** Folded form of `text` used only for matching the query. */
  folded: string;
}

/** Parse the furigana annotation cache once for both line and alias indexing. */
function parseFuriganaLines(lyrics_furigana?: string | null): FuriganaLine[] {
  if (!lyrics_furigana) return [];
  try {
    const parsed: unknown = JSON.parse(lyrics_furigana);
    return Array.isArray(parsed)
      ? parsed.filter((line): line is FuriganaLine =>
        Boolean(line && typeof line === 'object' && Array.isArray((line as FuriganaLine).segments)))
      : [];
  } catch {
    // Damaged annotation cache — keep translations/aliases and drop readings.
    return [];
  }
}

/**
 * Romanize one whole lyric line as a single reading (ISSUE #679).
 *
 * Ruby annotations split words at Kanji/okurigana boundaries; romanizing each
 * segment separately inserts spaces inside a word (`nu da so u ka`). Joining
 * the readings first lets the shared helper carry geminates, long vowels and
 * n-boundaries across those boundaries (`nukedasouka`). Punctuation stays glued
 * to the preceding syllable, and whitespace in the original text remains a
 * separator. Particle readings (は→wa, へ→e) honour the stored part of speech.
 */
function romanizeFuriganaLine(segments: FuriganaLine['segments']): string {
  const parts: string[] = [];
  for (const segment of segments) {
    if (!segment || typeof segment !== 'object') continue;
    const text = typeof segment.text === 'string' ? segment.text : '';
    const reading = typeof segment.reading === 'string' ? segment.reading : '';
    const particle = applyParticleReadings(text, reading, segment);
    const value = particle.reading || particle.text;
    if (value) parts.push(value);
  }
  return romanizeLyricsReading(parts.join(''));
}

/**
 * Readable lyric lines derived from the searchable caches (ISSUES #475/#610/#679).
 *
 * The list endpoints deliberately don't publish lyric bodies, so they send small
 * derived lines instead: translations (stored as plain text) plus one romanized
 * reading per furigana line. Only string translations are used; a damaged slot
 * stays empty and can never shift the other lines. Stored text is searchable
 * regardless of the reader's locale. Single-segment readings and artist kana
 * aliases still match through `buildSongSearchAliases` as a supplement.
 *
 * Each line keeps its original spelling for display; a separate folded copy is
 * what the search compares against. The two arrays are index-aligned.
 */
export function buildLyricSearchLines({
  lyrics_furigana,
  lyrics_translation,
  all_translations,
}: {
  lyrics_furigana?: string | null;
  lyrics_translation?: string | null;
  /** Other stored language caches; each `lines` value is a JSON string array. */
  all_translations?: string | ReadonlyArray<string | null | undefined> | null;
}): LyricSearchLine[] {
  let extraCaches: unknown = all_translations;
  if (typeof extraCaches === 'string') {
    try { extraCaches = JSON.parse(extraCaches); } catch { extraCaches = []; }
  }
  const translations = [
    ...parseTranslationCache(lyrics_translation),
    ...(Array.isArray(extraCaches) ? extraCaches : []).flatMap((lines) =>
      Array.isArray(lines)
        ? lines.filter((line): line is string => typeof line === 'string')
        : parseTranslationCache(typeof lines === 'string' ? lines : null)),
  ];
  const readings = parseFuriganaLines(lyrics_furigana)
    .map((line) => romanizeFuriganaLine(line.segments))
    .filter(Boolean);
  return [...translations, ...readings]
    .filter((line) => typeof line === 'string' && normalizeSearchText(line) !== '')
    .map((line) => ({ text: line, folded: normalizeSearchText(line) }));
}

/**
 * Readable lyric text appended to the search haystack (ISSUES #475/#679).
 *
 * Stays the normalized join of `buildLyricSearchLines`, so the haystack and the
 * per-line display snippets always index the same line-level reading text.
 */
export function buildLyricSearchText(input: {
  lyrics_furigana?: string | null;
  lyrics_translation?: string | null;
  all_translations?: string | ReadonlyArray<string | null | undefined> | null;
}): string {
  return buildLyricSearchLines(input).map((line) => line.folded).join(' ');
}

/**
 * Haystack for a song: title, artist credits, album name, plus the precomputed
 * romanized/translated lyric text when the list endpoint supplies it.
 *
 * Album names are included in *every* list view — an album is a common way to
 * remember a song, and the album list already searched them, so leaving it out
 * of the song list made the same query work on one page and fail on the other.
 *
 * The lyric extension is additive: a query on title/artist/album still matches
 * exactly as before (ISSUE #475). Translated words can match multiple songs,
 * so callers may keep their own ranking; this predicate only decides inclusion.
 */
export function songSearchText(song: {
  title: string;
  artist?: string | null;
  spotify_album?: string | null;
  search_text?: string | null;
}): string {
  const parts = [song.title, song.artist, song.spotify_album];
  if (song.search_text) parts.push(song.search_text);
  return normalizeSearchText(parts.filter(Boolean).join(' '));
}

/** Every term must appear in the (already normalized) haystack. */
export function matchesSearchTerms(haystack: string, terms: readonly string[]): boolean {
  return terms.every((term) => haystack.includes(term));
}

/**
 * ISSUE #628 — search-only romaji aliases for trusted Japanese readings.
 *
 * Song search folds case/kana script (#426) and indexes romanized lyric
 * readings (#475), but a reader who types `kafu` for 「花譜」 or `toukyou` for
 * a 「とうきょう」 reading still finds nothing. These helpers add a small,
 * closed set of accepted spellings for readings we can stand behind: the
 * artist directory's verified credits and kana readings stored in furigana.
 *
 * Aliases are compared by a dedicated matcher that mirrors the artist
 * directory's latin alias rule. They never enter the literal haystack or
 * display data, so titles,
 * credits, romanization shown on cards and snippet highlights are untouched,
 * and arbitrary Latin/CJK text is never fuzzed.
 */

/** Upper bound on distinct readings expanded per song, to bound the list payload. */
const MAX_ALIAS_READINGS = 120;

/** NFD folds a macron onto its vowel; keep only the plain base letter. */
function plainVowel(value: string): string {
  return value.normalize('NFD').replace(/[\u0302\u0304]/g, '');
}

/**
 * Accepted spellings of one verified kana reading, all folded to plain roman.
 *
 * romanizeJapanese gives the canonical Hepburn form (long vowels as ou/oo,
 * geminates doubled). We also accept the compact long-vowel spelling (ō→o),
 * the alternate ou↔oo spelling, and the doubled n; all are deterministic
 * variants of the same reading, not guesses about unknown text.
 */
export function romajiSearchAliases(reading: string): string[] {
  const base = plainVowel(romanizeJapanese(reading)).replace(/[^a-z0-9]/g, '');
  if (!base) return [];
  const variants = new Set<string>();
  for (const form of [base, base.replace(/ou/g, 'oo')]) {
    variants.add(form);
    variants.add(form.replace(/ou|oo/g, (pair) => pair[0]));
    // ん before another consonant is often written nn (gonngen/gongen);
    // before a vowel Hepburn uses n', which folds onto plain n here.
    variants.add(form.replace(/n(?=[bcdfghjklmnpqrstvwxyz])/g, 'nn'));
  }
  return [...variants];
}

/** Build the search-only alias list once, from trusted readings on the server. */
export function buildSongSearchAliases(input: {
  artist?: string | null;
  lyrics_furigana?: string | null;
}): string[] {
  const verifiedArtists = splitArtists(input.artist).flatMap((credit) => {
    const reading = verifiedArtistReading(credit);
    return reading ? [reading] : [];
  });
  const kanaLyrics = parseFuriganaLines(input.lyrics_furigana).flatMap((line) => {
    return line.segments.flatMap((segment) => {
      if (!segment || typeof segment !== 'object') return [];
      const reading = typeof segment.reading === 'string' ? segment.reading : '';
      // Only kana readings are trustworthy. Kanji/mixed text would need a
      // general dictionary, which this feature deliberately avoids. Single
      // kana give overly generic roman (ka/no) and are skipped.
      return /^[ぁ-ゖァ-ヺー]{2,}$/.test(reading) ? [reading] : [];
    });
  });
  // Readings repeat heavily across a song, so dedupe before expanding to
  // variants and cap the list to keep the list payload bounded.
  const readings = [...new Set([...verifiedArtists, ...kanaLyrics])].slice(0, MAX_ALIAS_READINGS);
  return [...new Set(readings.flatMap(romajiSearchAliases))];
}

/**
 * Does a latin term match one concrete alias? Every accepted spelling is
 * generated up front (romajiSearchAliases), so the query only needs its
 * combining macron stripped — no fuzzy relaxation of the user's own text.
 * Wrong spellings such as `kahu` are rejected; like the artist directory a
 * term may be a prefix, so `riaru` finds `りあるみろ`.
 */
function romajiTermMatches(term: string, alias: string): boolean {
  const plain = plainVowel(term);
  if (!/^[a-z0-9]+$/.test(plain)) return false;
  return alias.includes(plain);
}

/**
 * Term search over a song's literal haystack plus its trusted romaji aliases.
 *
 * The literal check is unchanged; the alias path only accepts latin terms and
 * only compares against verified readings, so ordinary English, Cantonese
 * jyutping and unrelated near-words cannot gain new matches.
 */
export function matchesSongSearch(song: {
  title: string;
  artist?: string | null;
  spotify_album?: string | null;
  search_text?: string | null;
  search_aliases?: ReadonlyArray<string> | null;
}, terms: readonly string[]): boolean {
  if (terms.length === 0) return true;
  if (matchesSearchTerms(songSearchText(song), terms)) return true;
  const aliases = song.search_aliases ?? [];
  if (aliases.length === 0) return false;
  return terms.every((term) => aliases.some((alias) => romajiTermMatches(term, alias)));
}
