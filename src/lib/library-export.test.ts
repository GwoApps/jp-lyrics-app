import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLibraryExport,
  encodeCoverData,
  libraryExportFilename,
  LIBRARY_EXPORT_VERSION,
  toLibraryExportSong,
} from './library-export.ts';

const FIXED_NOW = new Date('2026-11-27T01:23:45.000Z');

const ROW = {
  id: 'song-1',
  title: '残酷な天使のテーゼ',
  artist: '高橋洋子',
  lyrics_raw: '線1\n線2',
  lyrics_furigana: JSON.stringify([
    { segments: [{ text: '残酷', reading: 'ざんこく', pos: '名詞' }, { text: 'な' }] },
    { segments: [] },
  ]),
  reading_scheme: 'ja-kana',
  lyrics_synced: '[00:01.00]line1\n[00:03.00]line2',
  lyrics_translation: JSON.stringify(['残忍的天使', '']),
  lyrics_translation_lang: 'zh-CN',
  lyrics_glossary: JSON.stringify([{ original: 'テーゼ', translation: '命题', manual: true }]),
  lyrics_source: 'manual',
  lyrics_confidence: 100,
  lyrics_fetched_at: '2026-01-01T00:00:00.000Z',
  spotify_track_id: 'spotify-1',
  spotify_album: 'album',
  spotify_duration_ms: 300000,
  created_by: 'private@example.com',
  created_by_name: 'Private',
  is_public: 0,
  public_requested: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-02-01T00:00:00.000Z',
};

test('the backup has a version tag, timestamp, song count and stable format name', () => {
  const payload = buildLibraryExport([ROW], FIXED_NOW);
  assert.equal(payload.format, 'jp-lyrics-library');
  assert.equal(payload.version, LIBRARY_EXPORT_VERSION);
  assert.equal(payload.exported_at, '2026-11-27T01:23:45.000Z');
  assert.equal(payload.song_count, 1);
  assert.equal(payload.songs.length, 1);
});

test('every song keeps furigana, translation, timeline and glossary', () => {
  const song = buildLibraryExport([ROW], FIXED_NOW).songs[0]!;
  assert.equal(song.id, 'song-1');
  assert.equal(song.lyrics, '線1\n線2');
  assert.equal(song.furigana.length, 2);
  assert.deepEqual(song.furigana[0]!.segments[0], { text: '残酷', reading: 'ざんこく', pos: '名詞' });
  assert.deepEqual(song.translation, ['残忍的天使', '']);
  assert.equal(song.synced_lyrics, ROW.lyrics_synced);
  assert.equal(song.translation_lang, 'zh-CN');
  assert.deepEqual(song.glossary, { 'zh-CN': [{ original: 'テーゼ', translation: '命题', manual: true }] });
  assert.equal(song.metadata.lyrics_source, 'manual');
  assert.equal(song.metadata.spotify_duration_ms, 300000);
});

test('ownership and private/public fields are preserved for disaster recovery', () => {
  const song = buildLibraryExport([ROW], FIXED_NOW).songs[0]!;
  assert.equal(song.created_by, 'private@example.com');
  assert.equal(song.created_by_name, 'Private');
  assert.equal(song.is_public, 0);
  assert.equal(song.public_requested, 1);
});

test('every song translation is exported alongside the legacy cache', () => {
  const row = {
    ...ROW,
    song_translations: JSON.stringify([
      { lang: 'en-US', lines: ['hello'], reasoning: null, updated_at: '2026-02-01T00:00:00.000Z' },
    ]),
  };
  const song = buildLibraryExport([row], FIXED_NOW).songs[0]!;
  assert.equal(song.translations.length, 1);
  assert.deepEqual(song.translations[0]!.lines, ['hello']);
});

test('corrupt JSON columns degrade to empty values without throwing', () => {
  const damaged = toLibraryExportSong({
    ...ROW,
    lyrics_furigana: '{not json',
    lyrics_translation: '"not-an-array"',
    lyrics_glossary: 'null',
    lyrics_confidence: 'NaN-ish',
    spotify_duration_ms: null,
  });
  assert.deepEqual(damaged.furigana, []);
  assert.deepEqual(damaged.translation, []);
  assert.deepEqual(damaged.glossary, {});
  assert.equal(damaged.metadata.lyrics_confidence, 100);
  assert.equal(damaged.metadata.spotify_duration_ms, null);
});

test('translation entries stay index-aligned to the lyrics (non-strings become empty)', () => {
  const song = toLibraryExportSong({
    ...ROW,
    lyrics_translation: JSON.stringify(['one', 42, null, 'four']),
  });
  assert.deepEqual(song.translation, ['one', '', '', 'four']);
});

test('backup filename is dated and downloadable', () => {
  assert.equal(libraryExportFilename(FIXED_NOW), 'lyrics-backup-2026-11-27.json');
});

test('ISSUE #538: every stored language is exported in the v3 language map', () => {
  const row = {
    ...ROW,
    lyrics_translation: JSON.stringify(['English']),
    lyrics_translation_lang: 'en-US',
    song_translations: JSON.stringify([
      { lang: 'en-US', lines: ['English'], reasoning: null, updated_at: '2026-03-01T00:00:00.000Z' },
      { lang: 'zh-CN', lines: ['中文'], reasoning: 'note', updated_at: '2026-02-01T00:00:00.000Z' },
    ]),
  };
  const song = buildLibraryExport([row], FIXED_NOW).songs[0]!;
  assert.equal(LIBRARY_EXPORT_VERSION, 3);
  assert.deepEqual(song.translations_by_lang, {
    'en-US': { lines: ['English'], updated_at: '2026-03-01T00:00:00.000Z' },
    'zh-CN': { lines: ['中文'], reasoning: 'note', updated_at: '2026-02-01T00:00:00.000Z' },
  });
});

test('ISSUE #538: a legacy mirror is preserved in the language map', () => {
  const song = buildLibraryExport([ROW], FIXED_NOW).songs[0]!;
  assert.deepEqual(song.translations_by_lang, { 'zh-CN': { lines: ['残忍的天使', ''] } });
});

test('ISSUE #587: language-keyed glossaries survive export instead of becoming []', () => {
  const stored = { 'zh-CN': [{ original: '花火', translation: '烟花', manual: true }] };
  const song = toLibraryExportSong({
    ...ROW,
    lyrics_glossary: JSON.stringify(stored),
  });
  assert.deepEqual(song.glossary, stored, 'the object shape must never degrade to an empty array');
  assert.ok(!Array.isArray(song.glossary));
});

test('ISSUE #672: a lightweight export omits cover bytes and carries an explicit marker', () => {
  const covers = [{ song_id: 'song-1', mime: 'image/png', data: encodeCoverData(new Uint8Array([1, 2, 3])) }];
  const full = buildLibraryExport([ROW], FIXED_NOW, { covers });
  const light = buildLibraryExport([ROW], FIXED_NOW, {
    covers: [], coverMode: 'omitted',
  });
  assert.equal(full.cover_mode, undefined);
  assert.equal(full.covers.length, 1);
  assert.equal(light.cover_mode, 'omitted');
  assert.equal(light.covers.length, 0);
  assert.equal(JSON.stringify(light).includes('AQID'), false);
  assert.equal(libraryExportFilename(FIXED_NOW, 'omitted'), 'lyrics-backup-2026-11-27-no-covers.json');
  // Lyrics and metadata are byte-identical apart from the cover marker.
  const fullRest = { ...full, covers: [] };
  const lightRest = { ...light };
  delete lightRest.cover_mode;
  assert.deepEqual(fullRest, lightRest);
});
