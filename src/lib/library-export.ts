/**
 * Full-library JSON backup (ISSUE #471, extended in ISSUE #560).
 *
 * The app's only export path used to be single-song txt/lrc/html, leaving the
 * hand-corrected furigana/translations/timelines of the whole library locked
 * inside one SQLite/D1 volume. This module turns raw DB rows into a single
 * versioned, self-contained JSON document that can be saved anywhere and fed
 * back to the importer.
 *
 * v2 adds favorites, collections and uploaded cover artwork so the document
 * can serve as a genuine disaster-recovery backup. v3 makes `translations` an
 * authoritative map of every stored language (issue #538); the legacy
 * `translation` / `translation_lang` pair stays as the current-language mirror.
 * v2 and v3 files are accepted by the importer.
 *
 * Covers are optional. A lightweight export omits uploaded cover bytes and
 * declares `cover_mode: 'omitted'`; the restore side never treats a missing
 * cover as an instruction to delete an existing one.
 *
 * Pure functions over row objects: no DB handle, no server/runtime dependency,
 * so the shape can be unit-tested in isolation.
 */

import { parseStoredGlossaries, type StoredGlossaries } from './lyrics-glossary.ts';

/** Bump when the JSON shape changes incompatibly. */
export const LIBRARY_EXPORT_VERSION = 3;

/** Oldest document the importer still accepts. */
export const LIBRARY_IMPORT_MIN_VERSION = 2;

/** Current payload format tag. */
export const LIBRARY_EXPORT_FORMAT = 'jp-lyrics-library';

/**
 * Uploaded-cover inclusion in a backup document. Absent on v2/v3 full backups
 * (the historical default); 'omitted' marks a lightweight export whose cover
 * bytes were intentionally not read.
 */
export const LIBRARY_EXPORT_COVER_MODE = { INCLUDED: 'included', OMITTED: 'omitted' } as const;
export type LibraryExportCoverMode = typeof LIBRARY_EXPORT_COVER_MODE[keyof typeof LIBRARY_EXPORT_COVER_MODE];

/** Timestamp placed in every exported file. */
export function libraryExportGeneratedAt(now = new Date()): string {
  return now.toISOString();
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseJsonArray(value: unknown): unknown[] {
  if (!value) return [];
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Parse a stored JSON array of strings, preserving the index alignment to the
 * source lyrics. Non-string entries become '' at their original index.
 */
function parseTranslationArray(value: unknown): string[] {
  return parseJsonArray(value).map((entry) => typeof entry === 'string' ? entry : '');
}

/**
 * Furigana rows are stored as a JSON array of `{ segments: [...] }` aligned to
 * the lyrics lines. Each segment keeps its original fields so the importer can
 * reconstruct ruby annotations exactly.
 */
function parseFuriganaArray(value: unknown): LibraryExportSong['furigana'] {
  return parseJsonArray(value).filter(
    (line): line is LibraryExportSong['furigana'][number] =>
      typeof line === 'object' && line !== null && Array.isArray((line as { segments?: unknown }).segments),
  ).map((line) => ({
    segments: (line as { segments: unknown[] }).segments.map((seg) =>
      typeof seg === 'object' && seg !== null ? { ...(seg as Record<string, unknown>) } : { text: '' },
    ) as LibraryExportSong['furigana'][number]['segments'],
  }));
}

/** One language's cache in a v3 backup document. */
export interface LibraryExportTranslation {
  lines: string[];
  reasoning?: string | null;
  updated_at?: string;
}

/** Stable public shape of one song in a backup document. */
export interface LibraryExportSong {
  id: string;
  title: string;
  artist: string;
  lyrics: string;
  furigana: Array<{ segments: Array<{ text: string; reading?: string; [key: string]: unknown }> }>;
  reading_scheme: string;
  synced_lyrics: string;
  translation: string[];
  translation_lang: string | null;
  /** Language-keyed terminology tables; legacy flat arrays are migrated to zh-CN on read. */
  glossary: StoredGlossaries;
  metadata: {
    lyrics_source: string;
    lyrics_confidence: number;
    lyrics_fetched_at: string | null;
    spotify_track_id: string | null;
    spotify_album: string | null;
    spotify_duration_ms: number | null;
    created_at: string;
    updated_at: string;
  };
  /** v2 fields — ownership / private flags are preserved for disaster recovery. */
  reading_scheme_confirmed: number;
  translation_reasoning: string | null;
  cover_url: string | null;
  cover_palette: string | null;
  spotify_uri: string | null;
  spotify_canonical_title: string | null;
  spotify_canonical_artist: string | null;
  lyrics_needs_review: number;
  created_by: string;
  created_by_name: string;
  is_public: number;
  public_requested: number;
  translations: Array<{ lang: string; lines: string[]; reasoning: string | null; updated_at: string }>;
  /** v3: keyed by language tag; the complete set of stored translations. */
  translations_by_lang: Record<string, LibraryExportTranslation>;
}

export interface LibraryExportFavorite {
  user_email: string;
  song_id: string;
  in_unclassified: number;
  created_at: string;
}

export interface LibraryExportCollection {
  id: string;
  user_email: string;
  name: string;
  created_at: string;
  song_ids: string[];
}

export interface LibraryExportCover {
  song_id: string;
  mime: string;
  /** Base64-encoded bytes; R2 objects are included too. */
  data: string;
}

export interface LibraryExportPayload {
  format: 'jp-lyrics-library';
  version: number;
  exported_at: string;
  song_count: number;
  songs: LibraryExportSong[];
  favorites: LibraryExportFavorite[];
  collections: LibraryExportCollection[];
  covers: LibraryExportCover[];
  /** v3 field: 'omitted' means uploaded cover bytes were deliberately skipped. */
  cover_mode?: LibraryExportCoverMode;
}

/** Raw song row (snake_case DB columns) accepted by the exporter. */
export type LibraryExportRow = Record<string, unknown>;

/** Convert one raw DB row into the stable, public export shape. */
export function toLibraryExportSong(row: LibraryExportRow): LibraryExportSong {
  return {
    id: asString(row.id),
    title: asString(row.title),
    artist: asString(row.artist),
    lyrics: asString(row.lyrics_raw),
    furigana: parseFuriganaArray(row.lyrics_furigana),
    reading_scheme: asString(row.reading_scheme),
    synced_lyrics: asString(row.lyrics_synced),
    translation: parseTranslationArray(row.lyrics_translation),
    translation_lang: asNullableString(row.lyrics_translation_lang),
    glossary: parseStoredGlossaries(asNullableString(row.lyrics_glossary)),
    metadata: {
      lyrics_source: asString(row.lyrics_source),
      lyrics_confidence: asNumber(row.lyrics_confidence, 100),
      lyrics_fetched_at: asNullableString(row.lyrics_fetched_at),
      spotify_track_id: asNullableString(row.spotify_track_id),
      spotify_album: asNullableString(row.spotify_album),
      spotify_duration_ms: asNullableNumber(row.spotify_duration_ms),
      created_at: asString(row.created_at),
      updated_at: asString(row.updated_at),
    },
    reading_scheme_confirmed: asNumber(row.reading_scheme_confirmed, 0),
    translation_reasoning: asNullableString(row.lyrics_translation_reasoning),
    cover_url: asNullableString(row.cover_url),
    cover_palette: asNullableString(row.cover_palette),
    spotify_uri: asNullableString(row.spotify_uri),
    spotify_canonical_title: asNullableString(row.spotify_canonical_title),
    spotify_canonical_artist: asNullableString(row.spotify_canonical_artist),
    lyrics_needs_review: asNumber(row.lyrics_needs_review, 0),
    created_by: asString(row.created_by),
    created_by_name: asString(row.created_by_name),
    is_public: asNumber(row.is_public, 0),
    public_requested: asNumber(row.public_requested, 0),
    translations: parseSongTranslations(row.song_translations),
    translations_by_lang: buildTranslationsByLang(
      parseSongTranslations(row.song_translations),
      asNullableString(row.lyrics_translation_lang),
      row.lyrics_translation,
    ),
  };
}

/** Parse the per-language rows attached to a backup song row. */
function parseSongTranslations(value: unknown): Array<{
  lang: string; lines: string[]; reasoning: string | null; updated_at: string;
}> {
  return parseJsonArray(value).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const t = entry as Record<string, unknown>;
    const lang = asString(t.lang);
    return lang ? [{
      lang,
      lines: parseTranslationArray(t.lines),
      reasoning: asNullableString(t.reasoning),
      updated_at: asString(t.updated_at),
    }] : [];
  });
}

/**
 * Build the v3 language map from the per-language rows, always including the
 * legacy mirror so older backups and songs without a `song_translations` row
 * keep at least their current language.
 */
function buildTranslationsByLang(
  rows: ReadonlyArray<{ lang: string; lines: string[]; reasoning: string | null; updated_at: string }>,
  legacyLang: string | null,
  legacyLines: unknown,
): Record<string, LibraryExportTranslation> {
  const byLang: Record<string, LibraryExportTranslation> = {};
  for (const row of rows) {
    byLang[row.lang] = {
      lines: row.lines,
      ...(row.reasoning != null ? { reasoning: row.reasoning } : {}),
      ...(row.updated_at ? { updated_at: row.updated_at } : {}),
    };
  }
  const lang = legacyLang?.trim();
  if (lang && !byLang[lang]) {
    const lines = parseTranslationArray(legacyLines);
    if (lines.some((line) => line !== '')) {
      byLang[lang] = { lines };
    }
  }
  return byLang;
}

/** Assemble the complete backup document. Rows are exported in the given order. */
export function buildLibraryExport(
  rows: readonly LibraryExportRow[],
  now = new Date(),
  extras: {
    favorites?: readonly LibraryExportFavorite[];
    collections?: readonly LibraryExportCollection[];
    covers?: readonly LibraryExportCover[];
    /** 'omitted' marks a lightweight export; the default full backup stays untagged. */
    coverMode?: LibraryExportCoverMode;
  } = {},
): LibraryExportPayload {
  return {
    format: LIBRARY_EXPORT_FORMAT,
    version: LIBRARY_EXPORT_VERSION,
    exported_at: libraryExportGeneratedAt(now),
    song_count: rows.length,
    songs: rows.map(toLibraryExportSong),
    favorites: (extras.favorites ?? []).map((f) => ({ ...f })),
    collections: (extras.collections ?? []).map((c) => ({ ...c, song_ids: [...c.song_ids] })),
    covers: (extras.covers ?? []).map((c) => ({ ...c })),
    ...(extras.coverMode === LIBRARY_EXPORT_COVER_MODE.OMITTED
      ? { cover_mode: LIBRARY_EXPORT_COVER_MODE.OMITTED }
      : {}),
  };
}

/** Filename for the backup download, e.g. `lyrics-backup-2026-11-27.json`. */
export function libraryExportFilename(now = new Date(), coverMode?: LibraryExportCoverMode): string {
  const suffix = coverMode === LIBRARY_EXPORT_COVER_MODE.OMITTED ? '-no-covers' : '';
  return `lyrics-backup-${now.toISOString().slice(0, 10)}${suffix}.json`;
}

/** Encode cover bytes as a JSON-safe base64 string (no Buffer dependency). */
export function encodeCoverData(bytes: Uint8Array | ArrayBuffer): string {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < u8.length; i += CHUNK) {
    binary += String.fromCharCode(...u8.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** Decode a base64 string from a backup; returns null when malformed. */
export function decodeCoverData(value: unknown): Uint8Array | null {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0) return null;
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}
