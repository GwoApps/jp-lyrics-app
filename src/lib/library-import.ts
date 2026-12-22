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
  LIBRARY_EXPORT_COVER_MODE,
  type LibraryExportCoverMode,
  type LibraryExportPayload,
  type LibraryExportTranslation,
} from './library-export.ts';
import { parseStoredGlossaries } from './lyrics-glossary.ts';
import { LIBRARY_BACKUP_MAX_BYTES } from './library-backup-limits.ts';

export interface LibraryImportOptions {
  /** merge = fill missing songs only; replace = overwrite every existing song. */
  mode: 'merge' | 'replace';
  /** Restore per-user favorites, collections and cover artwork. */
  includeFavorites: boolean;
  includeCovers: boolean;
  /** When set, restore only these song ids; omitting it keeps the full-library behaviour. */
  songIds?: readonly string[];
}

export type LibraryImportChangeKind =
  | 'song_add' | 'song_update' | 'song_skip'
  | 'favorite_add' | 'favorite_skip'
  | 'collection_add' | 'collection_skip'
  | 'cover_set' | 'cover_skip';

/** Why a preview row is going to be written — or deliberately left alone. */
export type LibraryImportChangeReason =
  | 'not_in_library' | 'checksum_differs' | 'checksum_same'
  | 'merge_keep' | 'included' | 'excluded_by_option' | 'invalid_entry';

export interface LibraryImportChange {
  kind: LibraryImportChangeKind;
  id: string;
  detail: string;
  reason: LibraryImportChangeReason;
}

type RestoreSong = Omit<LibraryExportPayload['songs'][number],
  'furigana' | 'translation' | 'glossary' | 'translations' | 'translations_by_lang'> & {
  furigana: string;
  translation: string;
  glossary: string;
  translations: Array<{ lang: string; lines: string; reasoning: string | null; updated_at: string }>;
};
type RestoreDocument = Omit<LibraryExportPayload, 'songs'> & { songs: RestoreSong[] };

export interface LibraryImportPlan {
  format: string;
  version: number;
  exported_at: string;
  mode: LibraryImportOptions['mode'];
  counts: {
    songs: number;
    songs_new: number;
    songs_changed: number;
    songs_skipped: number;
    songs_excluded: number;
    favorites: number;
    collections: number;
    covers: number;
  };
  changes: LibraryImportChange[];
  /** Every song in the backup, for the admin's song-selection checkboxes. */
  availableSongs: Array<{ id: string; detail: string }>;
  /** Uploaded-cover inclusion declared by the document; absent on legacy full backups. */
  coverMode?: LibraryExportCoverMode;
  /** Whitelisted, serialisable document used by the write step. */
  document: RestoreDocument;
}

export class LibraryImportError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

// Same limit the restore dialog enforces before reading a picked file (ISSUE #702).
const MAX_FILE_BYTES = LIBRARY_BACKUP_MAX_BYTES;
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
  if (value === 1 || value === true) return 1;
  if (value === 0 || value === false) return 0;
  return fallback;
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
  return JSON.stringify(parseStoredGlossaries(raw));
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

interface DroppedBackupEntry {
  kind: 'favorite_skip' | 'collection_skip' | 'cover_skip';
  id: string;
  detail: string;
}

/** Parse and validate a backup, also reporting entries that had to be dropped. */
function parsePayload(raw: string): { document: RestoreDocument; dropped: DroppedBackupEntry[] } {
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

  const dropped: DroppedBackupEntry[] = [];
  const seenSongIds = new Set<string>();
  const cleanSongs = songs.map((entry): RestoreSong => {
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
  const favorites = array(parsed.favorites, MAX_FAVORITES).flatMap((entry, index) => {
    const id = `favorite#${index}`;
    if (!isPlainObject(entry)) {
      dropped.push({ kind: 'favorite_skip', id, detail: id });
      return [];
    }
    const userEmail = text(entry.user_email, 320);
    const songId = text(entry.song_id, 128);
    if (!userEmail || !validSongIds.has(songId)) {
      dropped.push({ kind: 'favorite_skip', id: `${userEmail}:${songId}`, detail: songId || id });
      return [];
    }
    return [{
      user_email: userEmail,
      song_id: songId,
      in_unclassified: flag(entry.in_unclassified, 1),
      created_at: text(entry.created_at, 64) || new Date().toISOString(),
    }];
  });

  const collections = array(parsed.collections, MAX_COLLECTIONS).flatMap((entry, index) => {
    const id = `collection#${index}`;
    if (!isPlainObject(entry)) {
      dropped.push({ kind: 'collection_skip', id, detail: id });
      return [];
    }
    const colId = text(entry.id, 128);
    const userEmail = text(entry.user_email, 320);
    if (!colId || !userEmail) {
      dropped.push({ kind: 'collection_skip', id: colId || id, detail: colId || id });
      return [];
    }
    return [{
      id: colId,
      user_email: userEmail,
      name: text(entry.name),
      created_at: text(entry.created_at, 64) || new Date().toISOString(),
      song_ids: array(entry.song_ids, MAX_SONGS)
        .map((songId) => text(songId, 128))
        .filter((songId) => validSongIds.has(songId)),
    }];
  });

  const seenCoverIds = new Set<string>();
  const covers = array(parsed.covers, MAX_SONGS).flatMap((entry, index) => {
    const fallbackId = `cover#${index}`;
    if (!isPlainObject(entry)) {
      dropped.push({ kind: 'cover_skip', id: fallbackId, detail: fallbackId });
      return [];
    }
    const songId = text(entry.song_id, 128);
    const mime = text(entry.mime, 100);
    const data = entry.data;
    if (!validSongIds.has(songId) || !mime || typeof data !== 'string' ||
        seenCoverIds.has(songId) || data.length === 0 || data.length % 4 !== 0 ||
        data.length > Math.ceil(MAX_COVER_BYTES / 3) * 4 ||
        /[^A-Za-z0-9+/=]/.test(data) || /=.{2}/.test(data) || /=[^=]/.test(data)) {
      dropped.push({ kind: 'cover_skip', id: songId || fallbackId, detail: songId || fallbackId });
      return [];
    }
    seenCoverIds.add(songId);
    return [{ song_id: songId, mime, data }];
  });

  const coverMode = parsed.cover_mode === LIBRARY_EXPORT_COVER_MODE.OMITTED
    ? LIBRARY_EXPORT_COVER_MODE.OMITTED
    : undefined;
  return {
    document: {
      format: parsed.format,
      version,
      exported_at: text(parsed.exported_at, 64),
      song_count: cleanSongs.length,
      songs: cleanSongs,
      favorites,
      collections,
      covers,
      ...(coverMode ? { cover_mode: coverMode } : {}),
    },
    dropped,
  };
}

/** Parse a JSON string once; pass already-parsed values through. */
function asJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}

/** Stable JSON string: recursively sorted object keys, so two representations
 * of the same JSON value produce one checksum regardless of source key order. */
function stableJson(value: unknown): string {
  const normalize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(normalize);
    if (v !== null && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(v as Record<string, unknown>).sort()) {
        out[key] = normalize((v as Record<string, unknown>)[key]);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(normalize(value));
}

function canonicalGlossary(value: unknown): string {
  const raw = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return stableJson(parseStoredGlossaries(raw));
}

function canonicalTranslations(value: unknown): string {
  const rows = asJson(value);
  if (!Array.isArray(rows)) return '[]';
  return stableJson(rows.map((row) => {
    const r = isPlainObject(row) ? row : {};
    return {
      lang: typeof r.lang === 'string' ? r.lang : '',
      lines: stableJson(asJson(r.lines)),
      reasoning: r.reasoning ?? null,
      updated_at: typeof r.updated_at === 'string' ? r.updated_at : '',
    };
  }).sort((a, b) => a.lang.localeCompare(b.lang)));
}

function checksum(song: unknown): string {
  // Compare human-corrected fields only: metadata timestamps may differ
  // between a fresh backup and a merged restore without losing work.
  // Both sides of the comparison may carry a JSON column either as raw TEXT
  // (DB snapshot) or as a parsed value (backup document); fold both through
  // the same canonical form so an unchanged song reports zero changes.
  const s = song as unknown as Record<string, unknown>;
  return JSON.stringify([
    s.title, s.artist, s.lyrics,
    stableJson(asJson(s.furigana)),
    s.reading_scheme, s.synced_lyrics,
    stableJson(asJson(s.translation)),
    s.translation_lang,
    canonicalGlossary(s.glossary),
    canonicalTranslations(s.translations),
    s.cover_url, s.cover_palette,
    s.is_public, s.created_by, s.created_by_name,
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
  const { document, dropped } = parsePayload(raw);
  let selectedIds: Set<string> | null = null;
  if (options.songIds !== undefined) {
    if (!Array.isArray(options.songIds) || options.songIds.length === 0 || options.songIds.length > MAX_SONGS) {
      throw new LibraryImportError('invalid_song_ids');
    }
    selectedIds = new Set(options.songIds.filter((id) => id.length > 0 && id.length <= 128));
    if (selectedIds.size === 0) throw new LibraryImportError('invalid_song_ids');
  }
  const current = new Map(existing.map((row) => [row.id, row.checksum]));
  const changes: LibraryImportChange[] = [];
  // Selection UI needs the full backup list even though excluded songs are no
  // longer written as preview rows (ISSUE #668).
  const availableSongs = document.songs.map((song) => ({ id: song.id, detail: `${song.title} — ${song.artist}` }));
  let songsNew = 0;
  let songsChanged = 0;
  let songsSkipped = 0;
  let songsExcluded = 0;
  for (const song of document.songs) {
    if (selectedIds && !selectedIds.has(song.id)) {
      songsExcluded++;
      continue;
    }
    const before = current.get(song.id);
    const detail = `${song.title} — ${song.artist}`;
    if (before === undefined) {
      songsNew++;
      changes.push({ kind: 'song_add', id: song.id, detail, reason: 'not_in_library' });
    } else if (options.mode === 'replace' && before !== checksum(song)) {
      songsChanged++;
      changes.push({ kind: 'song_update', id: song.id, detail, reason: 'checksum_differs' });
    } else {
      songsSkipped++;
      changes.push({
        kind: 'song_skip', id: song.id, detail,
        reason: options.mode === 'merge' ? 'merge_keep' : 'checksum_same',
      });
    }
  }
  if (selectedIds) {
    const selected = selectedIds;
    document.songs = document.songs.filter((song) => selected.has(song.id));
    document.song_count = document.songs.length;
    document.favorites = document.favorites.filter((fav) => selected.has(fav.song_id));
    document.collections = document.collections.map((col) => ({
      ...col,
      song_ids: col.song_ids.filter((songId) => selected.has(songId)),
    })).filter((col) => col.song_ids.length > 0);
    document.covers = document.covers.filter((cover) => selected.has(cover.song_id));
  }
  if (options.includeFavorites) {
    for (const fav of document.favorites) {
      changes.push({ kind: 'favorite_add', id: `${fav.user_email}:${fav.song_id}`, detail: fav.song_id, reason: 'included' });
    }
    for (const col of document.collections) {
      changes.push({ kind: 'collection_add', id: col.id, detail: col.name, reason: 'included' });
    }
  } else {
    for (const fav of document.favorites) {
      changes.push({ kind: 'favorite_skip', id: `${fav.user_email}:${fav.song_id}`, detail: fav.song_id, reason: 'excluded_by_option' });
    }
    for (const col of document.collections) {
      changes.push({ kind: 'collection_skip', id: col.id, detail: col.name, reason: 'excluded_by_option' });
    }
  }
  let coversIncluded = 0;
  if (options.includeCovers) {
    for (const cover of document.covers) {
      if (options.mode === 'merge' && current.has(cover.song_id)) {
        changes.push({ kind: 'cover_skip', id: cover.song_id, detail: cover.mime, reason: 'merge_keep' });
      } else {
        coversIncluded++;
        changes.push({ kind: 'cover_set', id: cover.song_id, detail: cover.mime, reason: 'included' });
      }
    }
  } else {
    for (const cover of document.covers) {
      changes.push({ kind: 'cover_skip', id: cover.song_id, detail: cover.mime, reason: 'excluded_by_option' });
    }
  }
  for (const entry of dropped) {
    changes.push({ ...entry, reason: 'invalid_entry' });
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
      songs_skipped: songsSkipped,
      songs_excluded: songsExcluded,
      favorites: options.includeFavorites ? document.favorites.length : 0,
      collections: options.includeFavorites ? document.collections.length : 0,
      covers: coversIncluded,
    },
    changes,
    availableSongs,
    ...(document.cover_mode === LIBRARY_EXPORT_COVER_MODE.OMITTED
      ? { coverMode: LIBRARY_EXPORT_COVER_MODE.OMITTED as LibraryExportCoverMode }
      : {}),
    document,
  };
}

export { checksum as librarySongChecksum };
