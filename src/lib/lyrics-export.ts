/**
 * Shared lyrics-export rendering (pure functions, no server/runtime deps).
 *
 * Used by the export API route (`src/app/api/songs/[id]/export/route.ts`) and
 * unit-tested in `src/lib/lyrics-export.test.ts`. Rendering stays in sync with
 * the detail page by reusing the same reading helpers (`romaji.ts`) and the
 * translation alignment from `share-card.ts`.
 */

import type { FuriganaLine, FuriganaSegment, ReadingScheme } from './types.ts';
import type { Locale } from './locale.ts';
import { applyParticleReadings, normalizeFuriganaSegments, resolveFuriganaReading, romanizeLyricsReading } from './romaji.ts';
import { parseTranslationCache } from './translation/parse.ts';
import { LRC_LEADING_TIMESTAMPS_REGEX, extractLrcMetadata, isLrcMetadataLine, stripLrcTimestampsFromLine } from './lrc.ts';
import { sourceLyricsLang } from './lyrics-reading.ts';
import { DEFAULT_TRANSLATION_LANG, resolveTranslationLang } from './target-lang.ts';

export type ExportFormat = 'text' | 'lrc' | 'html' | 'csv';

/** Furigana/reading option applied to `.txt`, `.html` and `.csv` exports. */
export type ExportReadingMode = 'none' | 'furigana' | 'romaji';

export interface ExportSongData {
  title: string;
  artist: string;
  lyrics_raw: string;
  lyrics_synced: string;
  lyrics_furigana: string;
  lyrics_translation: string;
  /** BCP-47 tag of the translation text (`songs.lyrics_translation_lang`). */
  lyrics_translation_lang?: string | null;
  /**
   * Every other stored language, keyed by BCP-47 tag. Optional so existing
   * callers keep rendering exactly one language (issue #538).
   */
  allTranslations?: {
    lang: string;
    lines: string;
    reasoning?: string | null;
  }[];
  reading_scheme: ReadingScheme;
}

export interface ExportOptions {
  format: ExportFormat;
  /** When true the translated line is paired with each source line. */
  includeTranslation: boolean;
  /** UI locale used for CSV headers only (issue #716). When omitted the CSV
   * keeps its historical English header, so existing callers are unaffected. */
  locale?: Locale;
  /**
   * Reading mode for `.txt` / `.html` / `.csv`. `.lrc` always emits the raw synced
   * timeline and ignores this option; when `includeTranslation` is set it
   * additionally appends a translated line after each timed row (same timestamp).
   * For `.csv` the mode controls the "reading" column: `none` leaves it empty,
   * `furigana` annotates the original characters, `romaji` emits readings only.
   */
  reading?: ExportReadingMode;
}

export interface ExportResult {
  body: string;
  contentType: string;
  extension: string;
}

/**
 * True when a string contains no meaningful content. Trims invisible
 * whitespace (regular spaces, Unicode spaces, zero-width characters, tabs,
 * line breaks, …) so `'  '`, `'\u00a0'`, `'\u200b'` … are all treated as empty.
 */
export function isEmptyAfterTrim(value: string | null | undefined): boolean {
  return !value || value.replace(/[\p{Z}\p{Cf}\s]/gu, '').length === 0;
}

const escapeHtml = (value: string) => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

/** Parse the stored furigana JSON array (aligned to `lyrics_raw` lines). */
export function parseFuriganaLines(value: string): FuriganaLine[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is FuriganaLine =>
      Boolean(item && typeof item === 'object' && Array.isArray((item as FuriganaLine).segments)));
  } catch {
    return [];
  }
}

/**
 * Parse the stored translation JSON array index-aligned to `lyrics_raw`
 * lines. Non-string entries become '' at their original index (never
 * filtered) so later lines never shift.
 */
export function parseTranslations(value: string): string[] {
  return parseTranslationCache(value);
}

/**
 * Effective language tag of a stored cache: an unrecorded stamp predates the
 * column and is treated as the default display language, exactly like the
 * `song_translations` backfill (issue #700).
 */
export function effectiveTranslationLang(lang: string | null | undefined): string {
  return resolveTranslationLang(lang);
}

/** Content fingerprint used to drop duplicate translations of one song. */
function translationSignature(lines: readonly string[]): string {
  return lines.map((line) => line.trim()).join('\u0000');
}

/**
 * All languages to embed in an export. The current-language mirror comes first
 * (so single-language files are byte-for-byte unchanged); extra languages
 * follow in DB order. Rows with no non-empty lines are skipped.
 *
 * Issue #700: the backfilled `song_translations` row repeats the legacy mirror
 * (its stamp defaults to `zh-CN` while `songs.lyrics_translation_lang` is still
 * NULL), so entries are deduplicated by effective language or by content —
 * otherwise the same translation was exported twice.
 */
function collectTranslations(song: ExportSongData): Array<{ lang: string; lines: string[]; reasoning?: string | null }> {
  const entries: Array<{ lang: string; lines: string[]; reasoning?: string | null }> = [];
  const seenLangs = new Set<string>();
  const seenContent = new Set<string>();
  const push = (lang: string, lines: string[], reasoning?: string | null) => {
    const effectiveLang = effectiveTranslationLang(lang);
    const signature = translationSignature(lines);
    if (seenLangs.has(effectiveLang) || seenContent.has(signature)) return;
    seenLangs.add(effectiveLang);
    seenContent.add(signature);
    entries.push({ lang, lines, reasoning });
  };
  const current = parseTranslations(song.lyrics_translation);
  if (current.some((line) => line.trim())) {
    push(song.lyrics_translation_lang ?? '', current, null);
  }
  for (const extra of song.allTranslations ?? []) {
    if (!extra?.lang) continue;
    const lines = parseTranslations(extra.lines);
    if (lines.some((line) => line.trim())) push(extra.lang, lines, extra.reasoning);
  }
  return entries;
}

/** Stable, human-readable label for a translation language in an exported file. */
function translationLabel(lang: string): string {
  return lang ? resolveTranslationLang(lang) : DEFAULT_TRANSLATION_LANG;
}

/** Render one furigana line to HTML, honouring the reading mode. */
export function renderFuriganaLineToHtml(
  line: FuriganaLine,
  readingMode: ExportReadingMode,
  readingScheme: ReadingScheme,
): string {
  if (line.segments.length === 0) return '<p class="empty">&nbsp;</p>';
  const inner = normalizeFuriganaSegments(line.segments, readingScheme).map((seg) => {
    if (readingMode === 'none') return escapeHtml(seg.text);
    const reading = resolveFuriganaReading(seg.text, seg.reading, readingMode === 'romaji', readingScheme, seg);
    if (!reading) return escapeHtml(seg.text);
    const language = readingScheme === 'yue-jyutping' ? ' lang="yue-Latn"' : '';
    return `<ruby>${escapeHtml(seg.text)}<rp>(</rp><rt${language}>${escapeHtml(reading)}</rt><rp>)</rp></ruby>`;
  }).join('');
  return `<p>${inner}</p>`;
}

/** Render one plain (unannotated) source line to HTML. */
export function renderPlainLineToHtml(line: string): string {
  return `<p>${line ? escapeHtml(line) : '&nbsp;'}</p>`;
}

/**
 * Append a translation line after each timed lyric row, reusing the exact same
 * timestamp prefix so players keep the highlight synchronized. Translations are
 * index-aligned to `lyrics_raw`; synced rows are paired with non-empty source
 * lines in order (blank separator lines carry no translation and do not consume
 * a synced row). Rows without a translation are left untouched so no redundant
 * blank line is emitted.
 *
 * Issue #700: every language is emitted in this single pass over the original
 * timeline. Walking an already-translated body once per language treated the
 * inserted translation rows as lyrics on the second pass, duplicating and
 * shifting every language.
 */
function appendLrcTranslations(lyrics: string, translationsByLang: string[][], rawLyrics: string): string {
  const sourceLineIndexes: number[] = [];
  (rawLyrics ?? '').split('\n').forEach((line, index) => {
    if (line.trim()) sourceLineIndexes.push(index);
  });

  let lyricRow = 0;
  return lyrics.split('\n').map((raw) => {
    const trimmed = raw.trim();
    // Metadata tags ([ti:]/[ar:]/…) and blank lines are never lyric rows.
    if (!trimmed || isLrcMetadataLine(trimmed)) return raw;
    // Both the prefix to re-emit and the lyric text come from the shared
    // timestamp syntax in `lrc.ts` — a form the parser accepts must never be
    // invisible here, or the translation line would be silently dropped.
    const prefix = trimmed.match(LRC_LEADING_TIMESTAMPS_REGEX)?.[0] ?? '';
    const text = stripLrcTimestampsFromLine(trimmed);
    // A timestamp with no text carries no lyric, so it consumes no source row.
    if (!text) return raw;
    // The k-th text-bearing synced row corresponds to the k-th non-empty source
    // line, so every text row (timed or untimed) consumes exactly one source
    // index. A partially-marked timeline mixes untimed rows among timed ones;
    // if untimed rows skipped the count, every following translation would
    // shift left by one line and land on the wrong lyric.
    const sourceIndex = sourceLineIndexes[lyricRow];
    lyricRow += 1;
    // An untimed row (unmarkable line) cannot carry a timestamped translation,
    // but it still consumed a source index so later rows stay aligned.
    if (!prefix || sourceIndex == null) return raw;
    const emitted = translationsByLang
      .map((translations) => translations[sourceIndex]?.trim() ?? '')
      .filter(Boolean)
      .map((translation) => `\n${prefix}${translation}`)
      .join('');
    return `${raw}${emitted}`;
  }).join('\n');
}

/**
 * Join per-segment reading parts into one plain-text line.
 *
 * `romaji` emits readings only, and latin readings carry no inter-word
 * separators of their own: they are space-separated word by word with the
 * punctuation glued to the preceding word. This applies to the kana → Latin
 * romanization and to the `yue-jyutping` scheme, whose readings are already
 * latin syllables (issue #311): without it `gam1tin1tin1hei3han2hou2` had no
 * syllable boundary.
 *
 * `furigana` keeps the original text of every segment (issue #400), so the
 * line must read as one continuous lyric: latin syllables inside the
 * parentheses (`今(gam1 tin1)`) are glued back together, while any space that
 * belongs to the original text is preserved — only the reading is normalized.
 */
export function joinReadingParts(
  parts: readonly string[],
  scheme: ReadingScheme,
  readingMode: ExportReadingMode,
): string {
  // The original text is never split: both 'none' and 'furigana' keep the
  // source characters, so only whitespace inside `原文(读音)` is collapsed.
  if (readingMode === 'none') return parts.join('');
  if (readingMode === 'furigana') return parts.join('').replace(/\s+(?=[^()]*\))/gu, '');
  // Space-separate latin syllables for readability while keeping punctuation
  // glued to the preceding word.
  return parts
    .join(' ')
    .replace(/\s+([\p{P}\p{S}])/gu, '$1')
    .trim();
}

/** Resolve complete phonetic words before romanizing split ruby and okurigana. */
function romanizeExportSegments(segments: readonly FuriganaSegment[], scheme: ReadingScheme): string {
  if (scheme === 'yue-jyutping') {
    return joinReadingParts(segments.map(({ text, reading }) => reading || text), scheme, 'romaji');
  }
  const words: string[] = [];
  for (const seg of segments) {
    const particle = applyParticleReadings(seg.text, seg.reading, seg);
    const value = particle.reading || particle.text;
    // A legacy standalone long mark borrows its preceding vowel, but must
    // never cause a following independent word to join this one.
    const legacyLongMark = seg.joinPrev === undefined && /^ー+$/u.test(value);
    if (words.length && (seg.joinPrev || legacyLongMark)) words[words.length - 1] += value;
    else words.push(value);
  }
  // Punctuation separates phonetic runs, even inside a continuation; keep
  // the punctuation itself rather than transliterating it or restoring kana.
  const parts = words.map((word) => word.split(/([\p{P}\p{S}\s]+)/u)
    .map((part, index) => index % 2 ? part : romanizeLyricsReading(part)).join(''));
  return joinReadingParts(parts.filter(Boolean), scheme, 'romaji');
}

function exportAnnotatedSegments(segments: readonly FuriganaSegment[], scheme: ReadingScheme): string {
  return joinReadingParts(normalizeFuriganaSegments(segments, scheme).map((seg) => segmentToAnnotatedText(
    seg,
    resolveFuriganaReading(seg.text, seg.reading, false, scheme, seg),
    scheme,
  )), scheme, 'furigana');
}

/**
 * Quote one CSV field per RFC 4180 and neutralise spreadsheet formulas.
 *
 * Issue #486 flagged CSV injection as the main risk of a row-based review
 * export: a lyric beginning with `=`, `+`, `-` or `@` must stay text, so a
 * leading apostrophe is added before quoting. Quotes themselves are doubled.
 */
function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

/**
 * CSV-only header labels for the four UI locales (issue #716). Kept local so
 * the user-facing i18n dictionaries and their callers stay untouched; only the
 * exported header cells change — column order, BOM, CRLF and row content do not.
 */
const CSV_HEADER: Record<Locale, Record<'line' | 'original' | 'furigana' | 'romaji' | 'reading' | 'translation', string>> = {
  'zh-CN': { line: '行号', original: '原文', furigana: '注音', romaji: '罗马字', reading: '读音', translation: '译文' },
  'zh-TW': { line: '行號', original: '原文', furigana: '注音', romaji: '羅馬字', reading: '讀音', translation: '譯文' },
  ja: { line: '行番号', original: '原文', furigana: 'ふりがな', romaji: 'ローマ字', reading: '読み', translation: '翻訳' },
  en: { line: 'Line', original: 'Original', furigana: 'Furigana', romaji: 'Romaji', reading: 'Reading', translation: 'Translation' },
};

/**
 * Build the review table: one row per `lyrics_raw` line, so blank separator
 * rows stay in place (issue #501) instead of being merged away. The reading
 * column follows the selected mode; CSV rows always carry the original source
 * text plus its furigana (or romaji) reading, and optionally the translation.
 * The BOM keeps Excel from mis-reading UTF-8 Japanese/Cantonese text.
 */
export function buildReviewCsvExport(
  song: ExportSongData,
  includeTranslation: boolean,
  readingMode: ExportReadingMode,
  locale?: Locale,
): string {
  const furiganaLines = parseFuriganaLines(song.lyrics_furigana);
  const translationEntries = includeTranslation ? collectTranslations(song) : [];
  const rawLines = song.lyrics_raw.split('\n');
  const rows: string[][] = [];

  rawLines.forEach((rawLine, index) => {
    // Issue #501: one row per source line, blank separators included. Dropping
    // them would hide the stanza structure the source deliberately encodes.
    const segments = furiganaLines[index]?.segments ?? [];
    const reading = segments.length === 0 || readingMode === 'none'
      ? ''
      : readingMode === 'romaji'
        ? romanizeExportSegments(segments, song.reading_scheme) || rawLine
        : exportAnnotatedSegments(segments, song.reading_scheme);
    rows.push([
      String(index + 1),
      rawLine,
      reading,
      ...(includeTranslation
        ? translationEntries.map((entry) => entry.lines[index]?.trim() ?? '')
        : []),
    ]);
  });

  const labels = locale ? CSV_HEADER[locale] ?? CSV_HEADER.en : CSV_HEADER.en;
  const header = [labels.line, labels.original,
    readingMode === 'none' ? labels.furigana : readingMode === 'romaji' ? labels.romaji : labels.reading,
    ...(includeTranslation
      ? translationEntries.map((entry, i) =>
        (i === 0 ? labels.translation : `${labels.translation} (${translationLabel(entry.lang)})`))
      : [])];
  return `\ufeff${[header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

/**
 * One plain-text part per segment: the original text, with the reading
 * appended in parentheses only when the segment has one.
 *
 * `.txt` "furigana" must mean the same thing as the `.html`/PiP ruby
 * rendering — the source lyrics stay readable and the reading is an
 * annotation on top (issue #400). Emitting `seg.reading` alone turned the
 * whole file into kana and made the original unrecoverable.
 */
export function segmentToAnnotatedText(
  segment: FuriganaSegment,
  reading: string,
  scheme: ReadingScheme,
): string {
  if (!reading || reading === segment.text) return segment.text;
  // Jyutping syllables are latin words: keep them apart inside the
  // parentheses, otherwise the reading is one unreadable run (issue #311).
  // `joinReadingParts` collapses the surrounding whitespace again.
  const written = scheme === 'yue-jyutping' ? [...reading].join(' ') : reading;
  return `${segment.text}(${written})`;
}

/** Emit a `.txt` document (original / furigana / romaji with optional translations). */
export function buildTextExport(
  song: ExportSongData,
  includeTranslation: boolean,
  readingMode: ExportReadingMode,
): string {
  const furiganaLines = parseFuriganaLines(song.lyrics_furigana);
  const translationEntries = includeTranslation ? collectTranslations(song) : [];
  const translations = translationEntries[0]?.lines ?? [];
  const lines: string[] = [];
  const rawLines = song.lyrics_raw.split('\n');

  rawLines.forEach((rawLine, index) => {
    const segments = furiganaLines[index]?.segments;
    const source = segments?.length && readingMode !== 'none'
      ? readingMode === 'romaji'
        ? romanizeExportSegments(segments, song.reading_scheme) || rawLine
        : exportAnnotatedSegments(segments, song.reading_scheme)
      : rawLine;
    lines.push(source);
    if (includeTranslation && rawLine.trim()) {
      const translation = translations[index]?.trim();
      if (translation) lines.push(translation);
    }
  });

  if (translationEntries.length > 1) {
    lines.push('', '# Translations by language', '');
    for (const entry of translationEntries) {
      lines.push(`## ${translationLabel(entry.lang)}`, '');
      entry.lines.forEach((line, index) => {
        if (line.trim() && rawLines[index]?.trim()) lines.push(line.trim());
      });
      lines.push('');
    }
  }
  return lines.join('\n').trimEnd();
}

/**
 * Emit a `.html` document (furigana/romaji ruby with optional translations).
 *
 * Both sides of each lyric pair are language-annotated: source lines inherit
 * `<html lang>` from the reading scheme, translation paragraphs carry their own
 * `lang` (issue #274) so browsers/screen readers do not read them with the
 * document language's rules.
 */
export function buildHtmlExport(
  song: ExportSongData,
  includeTranslation: boolean,
  readingMode: ExportReadingMode,
): string {
  const furiganaLines = parseFuriganaLines(song.lyrics_furigana);
  const translationEntries = includeTranslation ? collectTranslations(song) : [];
  const translations = translationEntries[0]?.lines ?? [];
  const rawLines = song.lyrics_raw.split('\n');
  const translationLanguage = resolveTranslationLang(song.lyrics_translation_lang);

  // Extra languages get their own section so every stored translation stays
  // visible without changing the primary paired-lyrics layout (issue #538).
  const extraSections = translationEntries.length > 1
    ? translationEntries.map((entry) => {
      const rows = entry.lines.flatMap((line, index) =>
        line.trim() && rawLines[index]?.trim()
          ? [`<p class="translation" lang="${resolveTranslationLang(entry.lang)}">${escapeHtml(line.trim())}</p>`]
          : []);
      return `<section class="extra-translation" lang="${resolveTranslationLang(entry.lang)}">
<h2>${escapeHtml(translationLabel(entry.lang))}</h2>
${rows.join('\n')}
</section>`;
    }).join('\n')
    : '';

  const bodyLines = rawLines.map((rawLine, index) => {
    const main = furiganaLines[index]
      ? renderFuriganaLineToHtml(furiganaLines[index], readingMode, song.reading_scheme)
      : renderPlainLineToHtml(rawLine);
    if (!includeTranslation) return main;
    const translation = translations[index]?.trim();
    if (!translation) return main;
    if (main === '<p class="empty">&nbsp;</p>') return main;
    return `${main}\n<p class="translation" lang="${translationLanguage}">${escapeHtml(translation)}</p>`;
  }).join('\n');

  const documentLanguage = sourceLyricsLang(song.reading_scheme);

  return `<!DOCTYPE html>
<html lang="${documentLanguage}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(song.title)}</title>
<style>
  body { max-width: 600px; margin: 2rem auto; padding: 0 1rem; font-family: 'Noto Sans JP', sans-serif; line-height: 2.2; color: #1a1a1a; }
  h1 { font-size: 1.4rem; margin-bottom: 0.25rem; }
  .artist { color: #666; font-size: 0.9rem; margin-bottom: 2rem; }
  p { margin: 0; }
  .empty { height: 1.2em; }
  .translation { margin-top: -0.55em; padding-bottom: 0.55em; font-size: 0.8em; line-height: 1.6; color: #666; }
  /* Offline file: no web fonts, so rely on locally installed CJK families to
     avoid drawing Chinese translations with Japanese glyph shapes. */
  .translation[lang^="zh"] { font-family: 'Noto Sans SC', 'Source Han Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif; }
  .translation[lang^="zh-TW"], .translation[lang^="zh-HK"], .translation[lang^="zh-Hant"] { font-family: 'Noto Sans TC', 'Source Han Sans TC', 'PingFang TC', 'Microsoft JhengHei', sans-serif; }
  .extra-translation { margin-top: 2rem; }
  .extra-translation h2 { font-size: 1rem; color: #666; margin-bottom: 0.5rem; }
  rt { font-size: 0.5em; color: #888; }
  ruby:has(rt[lang="yue-Latn"]) { ruby-overhang: none; white-space: nowrap; }
  rt[lang="yue-Latn"] { padding-inline: 0.08em; }
</style>
</head>
<body>
<h1>${escapeHtml(song.title)}</h1>
${song.artist ? `<p class="artist">${escapeHtml(song.artist)}</p>` : ''}
${bodyLines}${extraSections ? `\n${extraSections}` : ''}
</body>
</html>`;
}

/** Raised when an export cannot be produced (e.g. LRC requested without a synced timeline). */
export class ExportError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ExportError';
    this.code = code;
  }
}

/** Render the export for the given song + options. */
export function buildExport(song: ExportSongData, options: ExportOptions): ExportResult {
  const { format, includeTranslation, reading = 'none', locale } = options;

  if (format === 'lrc') {
    let body = song.lyrics_synced ?? '';
    if (isEmptyAfterTrim(body)) {
      throw new ExportError(
        'lrc_no_synced_lyrics',
        'This song has no synced timeline; the LRC export would be an empty file.',
      );
    }
    // Standard LRC metadata tags (`[ti:]` title, `[ar:]` artist) let players
    // show the song info. LRCLIB synced lyrics usually carry them already, but
    // timelines built in the editor (`serializeTimelineDraft`) or from other
    // lyric sources often omit them — inject the tags when missing so the
    // exported file stays player-friendly without duplicating existing tags.
    const existingTags = extractLrcMetadata(body).tags;
    const missingTags: string[] = [];
    if (song.title && !existingTags.ti) missingTags.push(`[ti:${song.title}]`);
    if (song.artist && !existingTags.ar) missingTags.push(`[ar:${song.artist}]`);
    if (missingTags.length > 0) body = `${missingTags.join('\n')}\n${body}`;
    if (includeTranslation) {
      const translations = collectTranslations(song).map((entry) => entry.lines);
      if (translations.length > 0) {
        body = appendLrcTranslations(body, translations, song.lyrics_raw);
      }
    }
    return {
      body,
      contentType: 'text/plain; charset=utf-8',
      extension: 'lrc',
    };
  }

  if (format === 'html') {
    return {
      body: buildHtmlExport(song, includeTranslation, reading),
      contentType: 'text/html; charset=utf-8',
      extension: 'html',
    };
  }

  if (format === 'csv') {
    return {
      body: buildReviewCsvExport(song, includeTranslation, reading === 'romaji' ? 'romaji' : 'furigana', locale),
      contentType: 'text/csv; charset=utf-8',
      extension: 'csv',
    };
  }

  return {
    body: buildTextExport(song, includeTranslation, reading),
    contentType: 'text/plain; charset=utf-8',
    extension: 'txt',
  };
}
