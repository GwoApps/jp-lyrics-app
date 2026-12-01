import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLibraryExport,
  encodeCoverData,
  LIBRARY_EXPORT_VERSION,
  type LibraryExportPayload,
} from './library-export.ts';
import {
  LibraryImportError,
  librarySongChecksum,
  planLibraryImport,
} from './library-import.ts';

const NOW = '2026-11-29T10:00:00.000Z';
const SONG = {
  id: 'song-1',
  title: 'Song',
  artist: 'Artist',
  lyrics_raw: 'line',
  lyrics_furigana: '[]',
  reading_scheme: 'ja-kana',
  lyrics_synced: '',
  lyrics_translation: '[]',
  lyrics_translation_lang: null,
  lyrics_glossary: null,
  lyrics_source: 'manual',
  lyrics_confidence: 100,
  lyrics_fetched_at: null,
  spotify_track_id: null,
  spotify_album: null,
  spotify_duration_ms: null,
  created_by: 'owner@example.com',
  created_by_name: 'Owner',
  is_public: 0,
  created_at: NOW,
  updated_at: NOW,
};

function backup(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify(buildLibraryExport([SONG], new Date(NOW), {
    favorites: [{ user_email: 'fan@example.com', song_id: 'song-1', in_unclassified: 1, created_at: NOW }],
    collections: [{ id: 'col-1', user_email: 'fan@example.com', name: 'Favs', created_at: NOW, song_ids: ['song-1'] }],
    covers: [{ song_id: 'song-1', mime: 'image/png', data: encodeCoverData(new Uint8Array([1, 2, 3])) }],
    ...overrides,
  }));
}

test('export embeds favorites, collections and covers in a v2 document', () => {
  const payload = JSON.parse(backup()) as LibraryExportPayload;
  assert.equal(payload.version, LIBRARY_EXPORT_VERSION);
  assert.equal(payload.song_count, 1);
  assert.equal(payload.favorites[0]!.user_email, 'fan@example.com');
  assert.equal(payload.collections[0]!.song_ids[0], 'song-1');
  assert.deepEqual(payload.covers[0]!.data, 'AQID');
  assert.equal(payload.songs[0]!.created_by, 'owner@example.com');
});

test('preview reports new and changed songs without applying writes', () => {
  const raw = backup();
  const plan = planLibraryImport(raw, { mode: 'merge', includeFavorites: true, includeCovers: true }, []);
  assert.equal(plan.counts.songs_new, 1);
  assert.equal(plan.counts.songs_changed, 0);
  assert.equal(plan.counts.favorites, 1);
  assert.equal(plan.counts.covers, 1);
  assert.equal(plan.changes[0]!.kind, 'song_add');

  const existing = [{ id: 'song-1', checksum: 'different' }];
  const replace = planLibraryImport(raw, { mode: 'replace', includeFavorites: false, includeCovers: false }, existing);
  assert.equal(replace.counts.songs_new, 0);
  assert.equal(replace.counts.songs_changed, 1);
  assert.equal(replace.counts.favorites, 0);

  const same = librarySongChecksum({
    title: SONG.title, artist: SONG.artist, lyrics: SONG.lyrics_raw,
    furigana: SONG.lyrics_furigana, reading_scheme: SONG.reading_scheme,
    synced_lyrics: SONG.lyrics_synced, translation: SONG.lyrics_translation,
    translation_lang: SONG.lyrics_translation_lang,
    glossary: plan.document.songs[0]!.glossary as unknown as string,
    translations: [], cover_url: null, cover_palette: null,
    is_public: 0, public_requested: 0, created_by: SONG.created_by, created_by_name: SONG.created_by_name,
  } as unknown as import('./library-export.ts').LibraryExportSong);
  const noop = planLibraryImport(raw, { mode: 'replace', includeFavorites: false, includeCovers: false },
    [{ id: 'song-1', checksum: same }]);
  assert.equal(noop.counts.songs_changed, 0);
});

test('invalid, unsupported and oversized backups are rejected', () => {
  const opts = { mode: 'merge' as const, includeFavorites: true, includeCovers: true };
  assert.throws(() => planLibraryImport('not json', opts, []),
    (e: unknown) => e instanceof LibraryImportError && e.code === 'invalid_backup_json');
  assert.throws(() => planLibraryImport(JSON.stringify({ format: 'other', version: 2 }), opts, []),
    (e: unknown) => e instanceof LibraryImportError && e.code === 'unsupported_backup_format');
  for (const version of [1, 4]) {
    assert.throws(() => planLibraryImport(JSON.stringify({ format: 'jp-lyrics-library', version }), opts, []),
      (e: unknown) => e instanceof LibraryImportError && e.code === 'unsupported_backup_version');
  }
  assert.throws(() => planLibraryImport(JSON.stringify({ format: 'jp-lyrics-library', version: 2, songs: [{ id: 'a' }] }), opts, []),
    (e: unknown) => e instanceof LibraryImportError && e.code === 'invalid_song');
});

test('malformed favorites and covers are dropped instead of crashing the restore', () => {
  const payload = JSON.parse(backup()) as LibraryExportPayload;
  payload.favorites.push({ user_email: 'x@example.com', song_id: 'missing', in_unclassified: 1, created_at: NOW });
  payload.covers.push({ song_id: 'song-1', mime: 'image/png', data: 'not-base64' });
  const plan = planLibraryImport(JSON.stringify(payload),
    { mode: 'merge', includeFavorites: true, includeCovers: true }, []);
  assert.equal(plan.counts.favorites, 1);
  assert.equal(plan.counts.covers, 1);
});

test('ISSUE #587: restore keeps language-keyed glossaries and migrates legacy arrays', () => {
  const objectBackup = JSON.parse(backup()) as LibraryExportPayload;
  const stored = { 'zh-CN': [{ original: '花火', translation: '烟花', manual: true }] };
  objectBackup.songs[0]!.glossary = stored as never;
  const objectPlan = planLibraryImport(JSON.stringify(objectBackup),
    { mode: 'merge', includeFavorites: false, includeCovers: false }, []);
  assert.deepEqual(JSON.parse(objectPlan.document.songs[0]!.glossary as unknown as string), stored);

  const legacyBackup = JSON.parse(backup()) as LibraryExportPayload;
  legacyBackup.songs[0]!.glossary = [{ original: '花火', translation: '烟花' }] as never;
  const legacyPlan = planLibraryImport(JSON.stringify(legacyBackup),
    { mode: 'merge', includeFavorites: false, includeCovers: false }, []);
  assert.deepEqual(JSON.parse(legacyPlan.document.songs[0]!.glossary as unknown as string), {
    'zh-CN': [{ original: '花火', translation: '烟花' }],
  });
});

test('ISSUE #538: v2 backups are still accepted and restore their legacy language', () => {
  const payload = JSON.parse(backup()) as LibraryExportPayload;
  payload.version = 2;
  payload.songs[0]!.translation = ['旧译文'];
  payload.songs[0]!.translation_lang = 'zh-CN';
  payload.songs[0]!.translations_by_lang = undefined as never;
  const plan = planLibraryImport(JSON.stringify(payload),
    { mode: 'merge', includeFavorites: true, includeCovers: true }, []);
  assert.equal(plan.counts.songs_new, 1);
  assert.deepEqual(plan.document.songs[0]!.translations.map((t) => t.lang), ['zh-CN']);
});

test('ISSUE #538: restore writes every language in a v3 backup', () => {
  const payload = JSON.parse(backup()) as LibraryExportPayload;
  payload.songs[0]!.translations_by_lang = {
    'zh-CN': { lines: ['中文'] },
    'en-US': { lines: ['English'], reasoning: 'note', updated_at: NOW },
  };
  const plan = planLibraryImport(JSON.stringify(payload),
    { mode: 'merge', includeFavorites: true, includeCovers: true }, []);
  assert.deepEqual(plan.document.songs[0]!.translations.map((t) => t.lang).sort(), ['en-US', 'zh-CN']);
});
