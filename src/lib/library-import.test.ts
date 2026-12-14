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

function multiSongBackup(): string {
  const second = { ...SONG, id: 'song-2', title: 'Song 2' };
  return JSON.stringify(buildLibraryExport([SONG, second], new Date(NOW), {
    favorites: [
      { user_email: 'fan@example.com', song_id: 'song-1', in_unclassified: 1, created_at: NOW },
      { user_email: 'fan@example.com', song_id: 'song-2', in_unclassified: 1, created_at: NOW },
    ],
    collections: [{ id: 'col-1', user_email: 'fan@example.com', name: 'Favs', created_at: NOW, song_ids: ['song-1', 'song-2'] }],
    covers: [
      { song_id: 'song-1', mime: 'image/png', data: encodeCoverData(new Uint8Array([1])) },
      { song_id: 'song-2', mime: 'image/png', data: encodeCoverData(new Uint8Array([2])) },
    ],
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

test('ISSUE #595: preview explains add / update / skip with a per-row reason', () => {
  const raw = backup();
  const opts = { mode: 'merge' as const, includeFavorites: true, includeCovers: true };

  // Merge with an existing song id: it must be reported as skipped, not added.
  const existingChecksum = librarySongChecksum(JSON.parse(raw).songs[0]);
  const merge = planLibraryImport(raw, opts, [{ id: 'song-1', checksum: existingChecksum }]);
  assert.equal(merge.counts.songs_new, 0);
  assert.equal(merge.counts.songs_skipped, 1);
  const songSkip = merge.changes.find((c) => c.kind === 'song_skip');
  assert.equal(songSkip?.reason, 'merge_keep');

  // Replace with changed content: reason is the differing checksum.
  const replace = planLibraryImport(raw, { ...opts, mode: 'replace' }, [{ id: 'song-1', checksum: 'stale' }]);
  assert.equal(replace.counts.songs_changed, 1);
  assert.equal(replace.counts.songs_skipped, 0);
  assert.equal(replace.changes.find((c) => c.kind === 'song_update')?.reason, 'checksum_differs');

  // Replace with identical content: reported as skipped, not changed.
  const noop = planLibraryImport(raw, { ...opts, mode: 'replace' }, [{ id: 'song-1', checksum: existingChecksum }]);
  assert.equal(noop.counts.songs_changed, 0);
  assert.equal(noop.counts.songs_skipped, 1);
  assert.equal(noop.changes.find((c) => c.kind === 'song_skip')?.reason, 'checksum_same');

  // A brand-new id is an add with a "not in library" reason.
  const fresh = planLibraryImport(raw, opts, []);
  assert.equal(fresh.changes.find((c) => c.kind === 'song_add')?.reason, 'not_in_library');
});

test('ISSUE #595: unchecked options are shown as skipped with an explicit reason', () => {
  const raw = backup();
  const plan = planLibraryImport(raw,
    { mode: 'merge', includeFavorites: false, includeCovers: false }, []);
  assert.equal(plan.counts.favorites, 0);
  assert.equal(plan.counts.covers, 0);
  assert.ok(plan.changes.some((c) => c.kind === 'favorite_skip' && c.reason === 'excluded_by_option'));
  assert.ok(plan.changes.some((c) => c.kind === 'collection_skip' && c.reason === 'excluded_by_option'));
  assert.ok(plan.changes.some((c) => c.kind === 'cover_skip' && c.reason === 'excluded_by_option'));
  assert.ok(!plan.changes.some((c) => c.kind === 'favorite_add' || c.kind === 'cover_set'));
});

test('ISSUE #595: malformed favorites and covers are reported as skipped, not silently dropped', () => {
  const payload = JSON.parse(backup()) as LibraryExportPayload;
  payload.favorites.push({ user_email: 'x@example.com', song_id: 'missing', in_unclassified: 1, created_at: NOW });
  payload.covers.push({ song_id: 'song-1', mime: 'image/png', data: 'not-base64!!!' });
  const plan = planLibraryImport(JSON.stringify(payload),
    { mode: 'merge', includeFavorites: true, includeCovers: true }, []);
  assert.equal(plan.counts.favorites, 1);
  assert.equal(plan.counts.covers, 1);
  assert.ok(plan.changes.some((c) => c.kind === 'favorite_skip' && c.reason === 'invalid_entry'));
  assert.ok(plan.changes.some((c) => c.kind === 'cover_skip' && c.reason === 'invalid_entry'));
});

test('ISSUE #595/#586: a freshly exported backup compares equal to its raw DB snapshot', () => {
  // The DB snapshot carries JSON columns as raw TEXT while the backup carries
  // parsed values; both sides must normalize to the same checksum so a
  // same-data restore reports zero changes instead of "74 rewritten".
  const now = NOW;
  const dbRow = {
    ...SONG,
    lyrics_furigana: JSON.stringify([{ segments: [{ text: '花火', reading: 'はなび' }] }]),
    lyrics_translation: JSON.stringify(['译文']),
    lyrics_translation_lang: 'zh-CN',
    lyrics_glossary: JSON.stringify([{ original: '花火', translation: '烟花' }]),
    song_translations: JSON.stringify([
      { lang: 'zh-CN', lines: JSON.stringify(['译文']), reasoning: null, updated_at: now },
    ]),
  };
  const raw = JSON.stringify(buildLibraryExport([dbRow], new Date(now)));

  const backupChecksum = librarySongChecksum(JSON.parse(raw).songs[0]);
  const snapshotChecksum = librarySongChecksum({
    title: dbRow.title, artist: dbRow.artist, lyrics: dbRow.lyrics_raw,
    furigana: dbRow.lyrics_furigana, reading_scheme: dbRow.reading_scheme,
    synced_lyrics: dbRow.lyrics_synced, translation: dbRow.lyrics_translation,
    translation_lang: dbRow.lyrics_translation_lang, glossary: dbRow.lyrics_glossary,
    translations: JSON.parse(dbRow.song_translations),
    cover_url: null, cover_palette: null, is_public: 0,
    created_by: dbRow.created_by, created_by_name: dbRow.created_by_name,
  } as unknown as import('./library-export.ts').LibraryExportSong);
  assert.equal(snapshotChecksum, backupChecksum);

  const plan = planLibraryImport(raw,
    { mode: 'replace', includeFavorites: false, includeCovers: false },
    [{ id: 'song-1', checksum: snapshotChecksum }]);
  assert.equal(plan.counts.songs_changed, 0);
  assert.equal(plan.counts.songs_skipped, 1);
});


test('ISSUE #590: songIds limits the plan to selected songs and their related data', () => {
  const raw = multiSongBackup();
  const plan = planLibraryImport(raw,
    { mode: 'merge', includeFavorites: true, includeCovers: true, songIds: ['song-2'] }, []);
  assert.equal(plan.counts.songs, 1);
  assert.equal(plan.counts.songs_new, 1);
  assert.equal(plan.counts.songs_excluded, 1);
  assert.equal(plan.counts.favorites, 1);
  assert.equal(plan.counts.collections, 1);
  assert.equal(plan.counts.covers, 1);
  assert.deepEqual(plan.document.songs.map((s) => s.id), ['song-2']);
  assert.deepEqual(plan.document.favorites.map((f) => f.song_id), ['song-2']);
  assert.deepEqual(plan.document.collections.map((c) => c.song_ids), [['song-2']]);
  assert.deepEqual(plan.document.covers.map((c) => c.song_id), ['song-2']);
  assert.ok(!plan.changes.some((c) => c.id === 'song-1'));
  assert.ok(!plan.changes.some((c) => c.id === 'song-1' && (c.kind === 'song_add' || c.kind === 'favorite_add' || c.kind === 'cover_set')));
});

test('ISSUE #668: selected changes lead the preview and excluded songs are counted only', () => {
  const songs = Array.from({ length: 98 }, (_, index) => ({
    ...SONG, id: `song-${index + 1}`, title: `Song ${index + 1}`,
  }));
  const raw = JSON.stringify(buildLibraryExport(songs, new Date(NOW)));
  const plan = planLibraryImport(raw,
    { mode: 'merge', includeFavorites: false, includeCovers: false, songIds: ['song-98'] }, []);

  assert.equal(plan.counts.songs_excluded, 97);
  assert.equal(plan.changes.length, 1);
  assert.equal(plan.changes[0]!.kind, 'song_add');
  assert.equal(plan.changes[0]!.id, 'song-98');
  assert.equal(plan.availableSongs.length, 98);
  assert.equal(plan.availableSongs[0]!.id, 'song-1');
  assert.equal(plan.availableSongs[97]!.id, 'song-98');
});

test('ISSUE #590: empty or invalid songIds are rejected', () => {
  const opts = { mode: 'merge' as const, includeFavorites: true, includeCovers: true };
  const raw = multiSongBackup();
  for (const songIds of [[], ['']]) {
    assert.throws(() => planLibraryImport(raw, { ...opts, songIds }, []),
      (e: unknown) => e instanceof LibraryImportError && e.code === 'invalid_song_ids');
  }
});

test('ISSUE #590: full-library behaviour is unchanged when songIds is omitted', () => {
  const raw = multiSongBackup();
  const plan = planLibraryImport(raw, { mode: 'merge', includeFavorites: true, includeCovers: true }, []);
  assert.equal(plan.counts.songs, 2);
  assert.equal(plan.counts.songs_excluded, 0);
  assert.equal(plan.counts.favorites, 2);
  assert.equal(plan.counts.covers, 2);
});

test('ISSUE #672: a lightweight backup keeps its cover-mode marker through planning', () => {
  const raw = JSON.stringify({
    ...JSON.parse(backup()),
    cover_mode: 'omitted',
    covers: [],
  });
  const plan = planLibraryImport(raw, { mode: 'merge', includeFavorites: true, includeCovers: false }, []);
  assert.equal(plan.coverMode, 'omitted');
  assert.equal(plan.document.cover_mode, 'omitted');
  assert.equal(plan.counts.covers, 0);
  // Lyrics/translations still parse normally.
  assert.equal(plan.document.songs.length, 1);
  assert.equal(plan.document.songs[0]!.id, 'song-1');
});
