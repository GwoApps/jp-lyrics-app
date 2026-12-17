/**
 * POST /api/admin/import (ISSUE #560) — admin-only restore boundary tests.
 * Dependencies are faked; the real planner is used through the loader.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import * as libraryExport from './library-export.ts';
import * as libraryImport from './library-import.ts';

const ROUTE = 'src/app/api/admin/import/route.ts';
const SONG = {
  id: 'song-1', title: 'Song', artist: 'Artist', lyrics_raw: 'line', lyrics_furigana: '[]',
  reading_scheme: 'ja-kana', lyrics_synced: '', lyrics_translation: '[]',
  lyrics_translation_lang: null, lyrics_glossary: null, lyrics_source: 'manual',
  lyrics_confidence: 100, lyrics_fetched_at: null, spotify_track_id: null,
  spotify_album: null, spotify_duration_ms: null, created_by: '', created_by_name: '',
  is_public: 0, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
  metadata: {
    lyrics_source: 'manual', lyrics_confidence: 100, lyrics_fetched_at: null,
    spotify_track_id: null, spotify_album: null, spotify_duration_ms: null,
    created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
  },
};

const BACKUP = JSON.stringify(libraryExport.buildLibraryExport([SONG], new Date(SONG.created_at), {
  favorites: [{ user_email: 'fan@example.com', song_id: SONG.id, in_unclassified: 1, created_at: SONG.created_at }],
  collections: [{
    id: 'col-1', user_email: 'fan@example.com', name: 'Favs',
    created_at: SONG.created_at, song_ids: [SONG.id],
  }],
  covers: [{ song_id: SONG.id, mime: 'image/png', data: libraryExport.encodeCoverData(new Uint8Array([1, 2, 3])) }],
}));

interface FakeState {
  executed: Array<{ sql: string; args?: unknown[] }>;
  audits: unknown[];
}

function loadGet(options: { isAdmin?: boolean; state?: FakeState; body?: Record<string, unknown>; existingRows?: unknown[] } = {}) {
  const exports: { POST?: (request: unknown) => Promise<Response> } = {};
  const state = options.state ?? { executed: [], audits: [] };
  const code = ts.transpileModule(readFileSync(ROUTE, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(code, {
    exports,
    console,
    process,
    require: (name: string) => {
      if (name === 'next/server') {
        return {
          NextRequest: class {},
          NextResponse: { json: (body: unknown, init?: ResponseInit) => Response.json(body, init) },
        };
      }
      if (name === '@/lib/db') {
        return {
          getDB: () => ({
            all: async (query: unknown) => {
              const text = (query as { strings?: readonly string[] }).strings?.join(' ') ?? '';
              return text.includes('json_object') ? (options.existingRows ?? []) : [];
            },
            run: async () => {},
            transaction: async (fn: (tx: unknown) => Promise<void>) => fn({
              run: async (query: unknown) => {
                const tagged = query as { sql?: string; strings?: TemplateStringsArray };
                const sqlText = typeof query === 'string' ? query
                  : tagged.sql ?? tagged.strings?.join(' ? ') ?? '';
                state.executed.push({ sql: sqlText, args: (query as { args?: unknown[] }).args });
              },
              insert: () => ({ values: (value: unknown) => ({ run: async () => { state.audits.push(value); } }) }),
            }),
          }),
          sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
        };
      }
      if (name === '@/lib/auth') {
        return { getAuthUser: async () => options.isAdmin === false ? null : { isAdmin: true, id: 'admin-1' } };
      }
      if (name === '@/lib/admin') {
        return {
          hasUnknownFields: (body: Record<string, unknown>, allowed: Set<string>) =>
            Object.keys(body).some((key) => !allowed.has(key)),
          isSameOriginRequest: () => true,
          parseStrictJson: async () => options.body ?? { action: 'preview', backup: BACKUP, mode: 'merge' },
          writeAuditLog: async (tx: unknown, entry: unknown) => {
            (tx as { insert: (t: unknown) => { values: (v: unknown) => { run: () => Promise<unknown> } } })
              .insert(null).values(entry).run();
          },
        };
      }
      if (name === '@/lib/library-export') {
        const mod: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(libraryExport)) mod[key] = value;
        mod.__esModule = false;
        mod.default = libraryExport;
        return mod;
      }
      if (name === '@/lib/library-import') {
        const mod: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(libraryImport)) mod[key] = value;
        mod.__esModule = false;
        mod.default = libraryImport;
        mod.planLibraryImport = (...args: unknown[]) => {
          const plan = libraryImport.planLibraryImport(...(args as Parameters<typeof libraryImport.planLibraryImport>));
            return plan;
        };
        return mod;
      }
      if (name === '@/lib/cover-store') return { putCover: async () => {} };
      if (name === '@/lib/cover-thumb.ts') {
        return {
          isUploadCover: (source: string) => /^\/api\/songs\/[^/\\?#]+\/cover-image(?:\?[^#]*)?$/.test(source),
        };
      }
      throw new Error(`Unexpected dependency ${name}`);
    },
  });
  const request = { headers: { get: () => null }, json: async () => options.body ?? {} };
  return { post: () => exports.POST!(request), state };
}

test('only admins can preview or restore a backup', async () => {
  const res = await loadGet({ isAdmin: false }).post();
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'forbidden' });
});

test('preview validates and diffs without writing', async () => {
  const { post, state } = loadGet();
  const res = await post();
  assert.equal(res.status, 200);
  const body = await res.json() as { counts: { songs: number }; changes: unknown[]; availableSongs: unknown[]; collectionPolicy: string };
  assert.equal(body.counts.songs, 1);
  assert.equal(body.changes.length, 4);
  assert.equal(body.availableSongs.length, 1);
  assert.equal(body.collectionPolicy, 'selected_members_only');
  assert.equal(state.executed.length, 0);
});

test('restore replays the plan inside a transaction and writes an audit row', async () => {
  const state: FakeState = { executed: [], audits: [] };
  const res = await loadGet({ state, body: { action: 'restore', backup: BACKUP, mode: 'merge' } }).post();
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.equal(state.audits.length, 1);
  assert.ok(state.executed.some((entry) => entry.sql.startsWith('INSERT INTO songs')));
  assert.ok(state.executed.every((entry) => !entry.sql.includes('fan@example.com')));
});

test('restore honors include_favorites and include_covers checkboxes', async () => {
  const state: FakeState = { executed: [], audits: [] };
  const res = await loadGet({
    state,
    body: {
      action: 'restore', backup: BACKUP, mode: 'merge',
      include_favorites: false, include_covers: false,
    },
  }).post();
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const body = await res.json() as {
    counts: { songs: number; songs_new: number; songs_changed: number; songs_skipped: number; songs_excluded: number; favorites: number; collections: number; covers: number };
  };
  assert.deepEqual(body.counts, {
    songs: 1, songs_new: 1, songs_changed: 0, songs_skipped: 0, songs_excluded: 0, favorites: 0, collections: 0, covers: 0,
  });
  assert.ok(state.executed.some((entry) => entry.sql.startsWith('INSERT INTO songs')));
  assert.ok(state.executed.every((entry) => !entry.sql.startsWith('INSERT INTO favorites')));
  assert.ok(state.executed.every((entry) => !entry.sql.startsWith('INSERT INTO collections')));
  assert.ok(state.executed.every((entry) => !entry.sql.startsWith('INSERT INTO collection_songs')));
  assert.ok(state.executed.every((entry) => !entry.sql.includes('INSERT INTO song_covers')));
  assert.equal(state.audits.length, 1);
});

test('invalid backup and unknown fields are rejected before any write', async () => {
  const invalid = await loadGet({ body: { action: 'preview', backup: 'not json', mode: 'merge' } }).post();
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'invalid_backup_json' });
  const extra = await loadGet({ body: { action: 'preview', backup: BACKUP, mode: 'merge', drop: true } }).post();
  assert.equal(extra.status, 400);
  assert.deepEqual(await extra.json(), { error: 'invalid_fields' });
});

test('ISSUE #595/#586: merge preview loads existing songs and reports them as skipped', async () => {
  // loadExisting() computes the checksum from the raw DB snapshot; build one
  // that matches the exported song so the preview shows "skipped", not "new".
  const exported = JSON.parse(BACKUP).songs[0];
  const snapshot = {
    title: exported.title, artist: exported.artist, lyrics: exported.lyrics,
    furigana: JSON.stringify(exported.furigana), reading_scheme: exported.reading_scheme,
    synced_lyrics: exported.synced_lyrics, translation: JSON.stringify(exported.translation),
    translation_lang: exported.translation_lang, glossary: JSON.stringify(exported.glossary),
    translations: JSON.stringify(exported.translations.map((t: { lines: string[] }) => ({
      ...t, lines: JSON.stringify(t.lines),
    }))),
    cover_url: exported.cover_url, cover_palette: exported.cover_palette,
    is_public: exported.is_public, created_by: exported.created_by,
    created_by_name: exported.created_by_name,
  };
  const { post } = loadGet({
    body: { action: 'preview', backup: BACKUP, mode: 'merge' },
    existingRows: [{ id: SONG.id, updated_at: SONG.updated_at, snapshot: JSON.stringify(snapshot) }],
  });
  const res = await post();
  assert.equal(res.status, 200);
  const body = await res.json() as { counts: { songs_new: number; songs_skipped: number } };
  assert.equal(body.counts.songs_new, 0);
  assert.equal(body.counts.songs_skipped, 1);
});


test('ISSUE #590: restore writes only the selected songs and related rows', async () => {
  const song2 = {
    ...SONG, id: 'song-2', title: 'Song 2',
    metadata: { ...SONG.metadata },
  };
  const raw = JSON.stringify(libraryExport.buildLibraryExport([SONG, song2], new Date(SONG.created_at), {
    favorites: [
      { user_email: 'fan@example.com', song_id: SONG.id, in_unclassified: 1, created_at: SONG.created_at },
      { user_email: 'fan@example.com', song_id: song2.id, in_unclassified: 1, created_at: SONG.created_at },
    ],
    collections: [{
      id: 'col-1', user_email: 'fan@example.com', name: 'Favs',
      created_at: SONG.created_at, song_ids: [SONG.id, song2.id],
    }],
    covers: [
      { song_id: SONG.id, mime: 'image/png', data: libraryExport.encodeCoverData(new Uint8Array([1])) },
      { song_id: song2.id, mime: 'image/png', data: libraryExport.encodeCoverData(new Uint8Array([2])) },
    ],
  }));
  const state: FakeState = { executed: [], audits: [] };
  const res = await loadGet({
    state,
    body: { action: 'restore', backup: raw, mode: 'merge', song_ids: ['song-2'] },
  }).post();
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const body = await res.json() as { counts: { songs: number; songs_excluded: number } };
  assert.equal(body.counts.songs, 1);
  assert.equal(body.counts.songs_excluded, 1);
  const inserts = state.executed.filter((entry) => entry.sql.startsWith('INSERT INTO '));
  assert.ok(inserts.every((entry) => !entry.sql.includes('song-1') && !JSON.stringify(entry.args ?? []).includes('song-1')));
  assert.ok(inserts.some((entry) => (entry.args ?? []).includes('song-2') || entry.sql.includes('song-2')));
  assert.equal(state.audits.length, 1);
});

test('ISSUE #668: preview keeps selection checkboxes without excluded-song rows', async () => {
  const song2 = {
    ...SONG, id: 'song-2', title: 'Song 2',
    metadata: { ...SONG.metadata },
  };
  const raw = JSON.stringify(libraryExport.buildLibraryExport([SONG, song2], new Date(SONG.created_at)));
  const { post } = loadGet({
    body: { action: 'preview', backup: raw, mode: 'merge', song_ids: ['song-2'] },
  });
  const res = await post();
  assert.equal(res.status, 200);
  const body = await res.json() as {
    counts: { songs_excluded: number };
    changes: Array<{ id: string }>;
    availableSongs: Array<{ id: string }>;
    collectionPolicy: string;
  };
  assert.equal(body.counts.songs_excluded, 1);
  assert.deepEqual(body.changes.map((change) => change.id), ['song-2']);
  assert.deepEqual(body.availableSongs.map((song) => song.id), ['song-1', 'song-2']);
  assert.equal(body.collectionPolicy, 'selected_members_only');
});

test('ISSUE #668: restore does not remove existing collection members', async () => {
  const state: FakeState = { executed: [], audits: [] };
  const res = await loadGet({
    state,
    body: { action: 'restore', backup: BACKUP, mode: 'merge', song_ids: [SONG.id] },
  }).post();
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const collectionSongs = state.executed.filter((entry) => entry.sql.startsWith('INSERT INTO collection_songs'));
  assert.equal(collectionSongs.length, 1);
  assert.ok(collectionSongs[0]!.sql.includes('ON CONFLICT DO NOTHING'));
  assert.ok(!state.executed.some((entry) => entry.sql.startsWith('DELETE FROM')));
});

test('ISSUE #590: invalid song_ids are rejected before any write', async () => {
  const state: FakeState = { executed: [], audits: [] };
  const res = await loadGet({
    state,
    body: { action: 'restore', backup: BACKUP, mode: 'merge', song_ids: [''] },
  }).post();
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'invalid_song_ids' });
  assert.equal(state.executed.length, 0);
  assert.equal(state.audits.length, 0);
});


test('ISSUE #672: restoring a lightweight backup with covers enabled is refused', async () => {
  const lightweight = JSON.stringify({ ...JSON.parse(BACKUP), cover_mode: 'omitted', covers: [] });
  const state: FakeState = { executed: [], audits: [] };
  const res = await loadGet({
    state,
    body: { action: 'restore', backup: lightweight, mode: 'merge', include_covers: true },
  }).post();
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'backup_has_no_covers' });
  assert.equal(state.executed.length, 0);
  assert.equal(state.audits.length, 0);
});

test('ISSUE #672: preview exposes the lightweight marker and restoring with covers off is safe', async () => {
  const lightweight = JSON.stringify({ ...JSON.parse(BACKUP), cover_mode: 'omitted', covers: [] });
  const preview = await loadGet({
    body: { action: 'preview', backup: lightweight, mode: 'merge', include_covers: false },
  }).post();
  assert.equal(preview.status, 200);
  const body = await preview.json() as { coverMode: string | null };
  assert.equal(body.coverMode, 'omitted');

  const state: FakeState = { executed: [], audits: [] };
  const res = await loadGet({
    state,
    body: { action: 'restore', backup: lightweight, mode: 'merge', include_covers: false },
  }).post();
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.ok(state.executed.some((entry) => entry.sql.startsWith('INSERT INTO songs')));
  assert.equal(state.executed.some((entry) => entry.sql.includes('INSERT INTO song_covers')), false);
});


test('ISSUE #672: lightweight restore clears local upload URLs but keeps external covers', async () => {
  const raw = JSON.parse(BACKUP);
  raw.songs[0].cover_url = '/api/songs/song-1/cover-image?v=1';
  const spotify = { ...raw.songs[0], id: 'song-2', cover_url: 'https://i.scdn.co/image/ab67616d00001e02ff9ca10b55ce82ae553c8228' };
  raw.songs.push(spotify);
  raw.covers = [];
  raw.cover_mode = 'omitted';
  const state: FakeState = { executed: [], audits: [] };
  const res = await loadGet({
    state,
    body: { action: 'restore', backup: JSON.stringify(raw), mode: 'merge', include_covers: false },
  }).post();
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const songInserts = state.executed.filter((e) => e.sql.startsWith('INSERT INTO songs'));
  assert.equal(songInserts.length, 2);
  // The upload URL is cleared; the external URL survives.
  const uploadArgs = songInserts[0]!.args ?? [];
  const externalArgs = songInserts[1]!.args ?? [];
  assert.equal(uploadArgs.some((v) => v === '/api/songs/song-1/cover-image?v=1'), false);
  assert.equal(externalArgs.includes(spotify.cover_url), true);
});

test('ISSUE #703: replace restore keeps target cover URLs for lightweight backups', async () => {
  const raw = JSON.parse(BACKUP);
  const exported = raw.songs[0];
  const existingCoverUrl = '/api/songs/song-1/cover-image?v=target';
  const backupCoverUrl = '/api/songs/song-1/cover-image?v=backup';
  const snapshot = {
    title: exported.title, artist: exported.artist, lyrics: exported.lyrics,
    furigana: JSON.stringify(exported.furigana), reading_scheme: exported.reading_scheme,
    synced_lyrics: exported.synced_lyrics, translation: JSON.stringify(exported.translation),
    translation_lang: exported.translation_lang, glossary: JSON.stringify(exported.glossary),
    translations: JSON.stringify(exported.translations.map((t: { lines: string[] }) => ({
      ...t, lines: JSON.stringify(t.lines),
    }))),
    cover_url: existingCoverUrl, cover_palette: exported.cover_palette,
    is_public: exported.is_public, created_by: exported.created_by,
    created_by_name: exported.created_by_name,
  };
  const existingRow = { id: SONG.id, updated_at: SONG.updated_at, snapshot: JSON.stringify(snapshot) };

  raw.songs[0].cover_url = backupCoverUrl;
  const newSong = {
    ...exported, id: 'song-new', title: 'New Song',
    metadata: { ...exported.metadata },
    cover_url: '/api/songs/song-new/cover-image?v=backup',
  };
  raw.songs.push(newSong);
  raw.covers = [];
  raw.cover_mode = 'omitted';

  const state: FakeState = { executed: [], audits: [] };
  const res = await loadGet({
    state,
    existingRows: [existingRow],
    body: { action: 'restore', backup: JSON.stringify(raw), mode: 'replace', include_covers: false },
  }).post();
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const inserts = state.executed.filter((entry) => entry.sql.startsWith('INSERT INTO songs'));
  assert.equal(inserts.length, 2);
  // Existing song keeps the target library's upload URL, not the backup's stale one.
  assert.equal((inserts[0]!.args ?? []).includes(existingCoverUrl), true);
  assert.equal((inserts[0]!.args ?? []).includes(backupCoverUrl), false);
  // New song has no target cover, so the dangling upload URL is cleared.
  assert.equal((inserts[1]!.args ?? []).includes(newSong.cover_url), false);
  assert.equal(state.executed.some((entry) => entry.sql.includes('INSERT INTO song_covers')), false);
});
