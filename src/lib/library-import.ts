/**
 * Restore planner for full-library backups (ISSUE #560).
 *
 * Validation and diffing stay pure so the preview endpoint and the write
 * endpoint share exactly the same rules. The JSON document is untrusted input:
 * every field is length/type checked and only whitelisted columns are ever
 * written back to the database.
 */

import {
  LIBRARY_EXPORT_VERSION,
  LIBRARY_IMPORT_MIN_VERSION,
  LIBRARY_EXPORT_FORMAT,
  type LibraryExportPayload,
  type LibraryExportTranslation,
} from './library-export.ts';
import { GLOSSARY_LANG, parseStoredGlossaries } from './lyrics-glossary.ts';

export interface LibraryImportOptions {
  /** merge = fill missing songs only; replace = overwrite every existing song. */
  mode: 'merge' | 'replace';
  /** Restore per-user favorites, collections and cover artwork. */
  includeFavorites: boolean;
  includeCovers: boolean;
}

export interface LibraryImportChange {
  kind: 'song_add' | 'song_update' | 'favorite_add' | 'collection_add' | 'cover_set';
  id: string;
  detail: string;
}

export interface LibraryImportPlan {
  format: string;
  version: number;
  exported_at: string;
  mode: LibraryImportOptions['mode'];
  counts: {
    songs: number;
    songs_new: number;
    songs_changed: number;
    favorites: number;
    collections: number;
    covers: number;
  };
  changes: LibraryImportChange[];
  /** Whitelisted, serialisable document used by the write step. */
  document: LibraryExportPayload;
}

export class LibraryImportError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const MAX_FILE_BYTES = 40 * 1024 * 1024;
const MAX_SONGS = 5000;
const MAX_FAVORITES = 20000;
const MAX_COLLECTIONS = 5000;
const MAX_COVER_BYTES = 5 * 1024 * 1024;
const MAX_STRING = 200_000;
const MAX_SHORT_STRING = 2000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, max = MAX_SHORT_STRING): string {
  return typeof value === 'string' && value.length <= max ? value : '';
}

function nullableText(value: unknown, max = MAX_SHORT_STRING): string | null {
  return typeof value === 'string' && value.length <= max ? value : null;
}

function flag(value: unknown, fallback = 0): number {
  return value === 1 || value === true ? 1 : fallback;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function array(value: unknown, max: number): unknown[] {
  return Array.isArray(value) && value.length <= max ? value : [];
}

function jsonLines(value: unknown): string {
  return JSON.stringify(array(value, MAX_SONGS).map((line) => text(line, MAX_STRING)));
}

function jsonValue(value: unknown): string {
  return JSON.stringify(value ?? []);
}

/**
 * Normalize a backup glossary into the on-disk language-keyed shape.
 * New backups carry the object directly; legacy flat arrays are migrated to
 * zh-CN, the same default `parseStoredGlossaries()` uses when reading a song.
 */
function parseGlossary(value: unknown): string {
  const raw = value === null || value === undefined
    ? null
    : typeof value === 'string' ? value : JSON.stringify(value);
  return JSON.stringify(parseStoredGlossaries(raw, GLOSSARY_LANG));
}

/** Canonical per-language rows for the write step, derived from v3's map or v2's flat array. */
function parseTranslations(
  entry: Record<string, unknown>,
  legacyLang: string | null,
  legacyLines: string[],
): Array<{ lang: string; lines: string; reasoning: string | null; updated_at: string }> {
  const byLang: Record<string, LibraryExportTranslation> = {};
  if (isPlainObject(entry.translations_by_lang)) {
    for (const [rawLang, value] of Object.entries(entry.translations_by_lang)) {
      const lang = text(rawLang, 64);
      if (!lang || !isPlainObject(value)) continue;
      byLang[lang] = { lines: array(value.lines, MAX_SONGS).map((line) => text(line, MAX_STRING)) };
      const reasoning = nullableText(value.reasoning, MAX_STRING);
      if (reasoning !== null) byLang[lang]!.reasoning = reasoning;
      const updated = text(value.updated_at, 64);
      if (updated) byLang[lang]!.updated_at = updated;
    }
  }
  for (const t of array(entry.translations, MAX_SONGS)) {
    if (!isPlainObject(t)) continue;
    const lang = text(t.lang, 64);
    if (!lang || byLang[lang]) continue;
    byLang[lang] = { lines: array(t.lines, MAX_SONGS).map((line) => text(line, MAX_STRING)) };
    const reasoning = nullableText(t.reasoning, MAX_STRING);
    if (reasoning !== null) byLang[lang]!.reasoning = reasoning;
    const updated = text(t.updated_at, 64);
    if (updated) byLang[lang]!.updated_at = updated;
  }
  // v2 backups (and rows written before the per-language table existed) only
  // carry the current-language mirror; keep it so a restore never drops it.
  if (legacyLang && !byLang[legacyLang] && legacyLines.some((line) => line !== '')) {
    byLang[legacyLang] = { lines: legacyLines };
  }
  const now = new Date().toISOString();
  return Object.entries(byLang).map(([lang, t]) => ({
    lang,
    lines: jsonLines(t.lines),
    reasoning: t.reasoning ?? null,
    updated_at: t.updated_at ?? now,
  }));
}

function parsePayload(raw: string): LibraryExportPayload {
  if (new TextEncoder().encode(raw).length > MAX_FILE_BYTES) {
    throw new LibraryImportError('backup_too_large');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new LibraryImportError('invalid_backup_json');
  }
  if (!isPlainObject(parsed) || parsed.format !== LIBRARY_EXPORT_FORMAT) {
    throw new LibraryImportError('unsupported_backup_format');
  }
  const version = finiteNumber(parsed.version, 0);
  if (!Number.isInteger(version) || version < LIBRARY_IMPORT_MIN_VERSION || version > LIBRARY_EXPORT_VERSION) {
    throw new LibraryImportError('unsupported_backup_version');
  }
  const songs = array(parsed.songs, MAX_SONGS);
  if (songs.length === 0) throw new LibraryImportError('backup_has_no_songs');

  const seenSongIds = new Set<string>();
  const cleanSongs = songs.map((entry) => {
    if (!isPlainObject(entry)) throw new LibraryImportError('invalid_song');
    const song = isPlainObject(entry.metadata) ? entry.metadata : {};
    const id = text(entry.id, 128);
    const title = text(entry.title, MAX_SHORT_STRING);
    if (!id || !title) throw new LibraryImportError('invalid_song');
    if (seenSongIds.has(id)) throw new LibraryImportError('duplicate_song_id');
    seenSongIds.add(id);
    const translationLang = nullableText(entry.translation_lang, 64);
    const translationLines = array(entry.translation, MAX_SONGS).map((line) => text(line, MAX_STRING));
    return {
      id,
      title,
      artist: text(entry.artist),
      lyrics: text(entry.lyrics, MAX_STRING),
      furigana: jsonValue(entry.furigana ?? []),
      reading_scheme: text(entry.reading_scheme) || 'ja-kana',
      reading_scheme_confirmed: flag(entry.reading_scheme_confirmed),
      synced_lyrics: text(entry.synced_lyrics, MAX_STRING),
      translation: jsonLines(translationLines),
      translation_lang: translationLang,
      translation_reasoning: nullableText(entry.translation_reasoning, MAX_STRING),
      glossary: parseGlossary(entry.glossary),
      metadata: {
        lyrics_source: text(song.lyrics_source) || 'manual',
        lyrics_confidence: finiteNumber(song.lyrics_confidence, 100),
        lyrics_fetched_at: nullableText(song.lyrics_fetched_at, 64),
        spotify_track_id: nullableText(song.spotify_track_id, 128),
        spotify_album: nullableText(song.spotify_album, 500),
        spotify_duration_ms: song.spotify_duration_ms === null ? null : finiteNumber(song.spotify_duration_ms, 0),
        created_at: text(song.created_at, 64) || new Date().toISOString(),
        updated_at: text(song.updated_at, 64) || new Date().toISOString(),
      },
      cover_url: nullableText(entry.cover_url, 4000),
      cover_palette: nullableText(entry.cover_palette, 4000),
      spotify_uri: nullableText(entry.spotify_uri ?? song.spotify_uri, 128),
      spotify_canonical_title: nullableText(song.spotify_canonical_title),
      spotify_canonical_artist: nullableText(song.spotify_canonical_artist),
      lyrics_needs_review: flag(entry.lyrics_needs_review),
      created_by: text(entry.created_by, 320),
      created_by_name: text(entry.created_by_name),
      is_public: flag(entry.is_public),
      public_requested: flag(entry.public_requested),
      translations: parseTranslations(entry, translationLang, translationLines),
    };
  });

  const validSongIds = new Set(cleanSongs.map((s) => s.id));
  const favorites = array(parsed.favorites, MAX_FAVORITES).flatMap((entry) => {
    if (!isPlainObject(entry)) return [];
    const userEmail = text(entry.user_email, 320);
    const songId = text(entry.song_id, 128);
    if (!userEmail || !validSongIds.has(songId)) return [];
    return [{
      user_email: userEmail,
      song_id: songId,
      in_unclassified: flag(entry.in_unclassified, 1),
      created_at: text(entry.created_at, 64) || new Date().toISOString(),
    }];
  });

  const collections = array(parsed.collections, MAX_COLLECTIONS).flatMap((entry) => {
    if (!isPlainObject(entry)) return [];
    const id = text(entry.id, 128);
    const userEmail = text(entry.user_email, 320);
    if (!id || !userEmail) return [];
    return [{
      id,
      user_email: userEmail,
      name: text(entry.name),
      created_at: text(entry.created_at, 64) || new Date().toISOString(),
      song_ids: array(entry.song_ids, MAX_SONGS)
        .map((songId) => text(songId, 128))
        .filter((songId) => validSongIds.has(songId)),
    }];
  });

  const seenCoverIds = new Set<string>();
  const covers = array(parsed.covers, MAX_SONGS).flatMap((entry) => {
    if (!isPlainObject(entry)) return [];
    const songId = text(entry.song_id, 128);
    const mime = text(entry.mime, 100);
    const data = entry.data;
    if (!validSongIds.has(songId) || !mime || typeof data !== 'string' ||
        seenCoverIds.has(songId) || data.length > Math.ceil(MAX_COVER_BYTES / 3) * 4) return [];
    seenCoverIds.add(songId);
    return [{ song_id: songId, mime, data }];
  });

  return {
    format: parsed.format as LibraryExportPayload['format'],
    version,
    exported_at: text(parsed.exported_at, 64),
    song_count: cleanSongs.length,
    songs: cleanSongs,
    favorites,
    collections,
    covers,
  } as unknown as LibraryExportPayload;
}

function checksum(song: LibraryExportPayload['songs'][number]): string {
  // Quote only the human-corrected fields: metadata timestamps may differ
  // between a fresh backup and a merged restore without losing work.
  return JSON.stringify([
    song.title, song.artist, song.lyrics, song.furigana, song.reading_scheme,
    song.synced_lyrics, song.translation, song.translation_lang, song.glossary,
    song.translations, song.cover_url, song.cover_palette,
    song.is_public, song.created_by, song.created_by_name,
  ]);
}

/** Validate a backup file and build the preview shown before a destructive restore. */
export function planLibraryImport(
  raw: string,
  options: LibraryImportOptions,
  existing: readonly { id: string; checksum: string }[],
): LibraryImportPlan {
  if (options.mode !== 'merge' && options.mode !== 'replace') {
    throw new LibraryImportError('invalid_mode');
  }
  const document = parsePayload(raw);
  const current = new Map(existing.map((row) => [row.id, row.checksum]));
  const changes: LibraryImportChange[] = [];
  let songsNew = 0;
  let songsChanged = 0;
  for (const song of document.songs) {
    const before = current.get(song.id);
    if (before === undefined) {
      songsNew++;
      changes.push({ kind: 'song_add', id: song.id, detail: `${song.title} — ${song.artist}` });
    } else if (options.mode === 'replace' && before !== checksum(song)) {
      songsChanged++;
      changes.push({ kind: 'song_update', id: song.id, detail: `${song.title} — ${song.artist}` });
    }
  }
  if (options.includeFavorites) {
    for (const fav of document.favorites) {
      changes.push({ kind: 'favorite_add', id: `${fav.user_email}:${fav.song_id}`, detail: fav.song_id });
    }
    for (const col of document.collections) {
      changes.push({ kind: 'collection_add', id: col.id, detail: col.name });
    }
  }
  if (options.includeCovers) {
    for (const cover of document.covers) {
      changes.push({ kind: 'cover_set', id: cover.song_id, detail: cover.mime });
    }
  }
  return {
    format: document.format,
    version: document.version,
    exported_at: document.exported_at,
    mode: options.mode,
    counts: {
      songs: document.songs.length,
      songs_new: songsNew,
      songs_changed: songsChanged,
      favorites: options.includeFavorites ? document.favorites.length : 0,
      collections: options.includeFavorites ? document.collections.length : 0,
      covers: options.includeCovers ? document.covers.length : 0,
    },
    changes,
    document,
  };
}

export { checksum as librarySongChecksum };
