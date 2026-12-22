import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';
import { sql } from 'drizzle-orm';
import { SQLiteAsyncDialect } from 'drizzle-orm/sqlite-core';
import { NextRequest, NextResponse } from 'next/server.js';
import ts from 'typescript';
import * as admin from './admin.ts';
import * as coverThumb from './cover-thumb.ts';
import * as libraryExport from './library-export.ts';
import * as libraryImport from './library-import.ts';
import * as randomId from './random-id.ts';
import * as schema from './schema.ts';
import { createTestDb } from './test-db.ts';

const NOW = '2026-01-01T00:00:00.000Z';
const OWNER = 'spotify:restore-test';
const URL = 'https://test.invalid/api/admin/import';
const COVER_URL = '/api/songs/target/cover-image?v=target';
const TARGET_BYTES = [0, 255, 2];
const BACKUP_BYTES = [255, 0, 3];
const TARGET_PALETTE = '{"primary":{"r":2,"g":3,"b":4}}';
const BACKUP_PALETTE = '{"primary":{"r":5,"g":6,"b":7}}';

// Load the production request handler without importing the application's DB
// singleton. Only authentication/context is substituted; every SQL statement
// (including the audit write) executes against the real migrated schema.
const route = ts.transpileModule(readFileSync('src/app/api/admin/import/route.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function loadRoute(db: unknown, isAdmin = true) {
  const exports: { POST?: (request: NextRequest) => Promise<Response> } = {};
  const dependencies = new Map<string, unknown>([
    ['next/server', { NextRequest, NextResponse }],
    ['drizzle-orm/sqlite-core', { SQLiteAsyncDialect }],
    ['@/lib/db', { getDB: () => db, sql, schema }],
    ['@/lib/admin', admin],
    ['@/lib/random-id', randomId],
    ['@/lib/library-export', libraryExport],
    ['@/lib/library-import', libraryImport],
    ['@/lib/cover-thumb.ts', coverThumb],
    ['@/lib/cover-store', { putCover: async () => {} }],
    ['@/lib/auth', { getAuthUser: async () => ({ isAdmin, id: OWNER }) }],
  ]);
  runInNewContext(route, {
    exports, console, Date, ArrayBuffer, Uint8Array, Error, process,
    require(name: string) {
      assert.ok(dependencies.has(name), `unmapped dependency ${name}`);
      return dependencies.get(name);
    },
  });
  return (body: Record<string, unknown>, origin = 'https://test.invalid') => exports.POST!(new NextRequest(URL, {
    method: 'POST', headers: { origin }, body: JSON.stringify(body),
  }));
}

const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] };
async function fixture(t: TestContext) {
  const { db, client } = createTestDb(t, 'admin-restore', schema);
  for (const { tag } of journal.entries) {
    for (const stmt of readFileSync(`drizzle/${tag}.sql`, 'utf8').split('--> statement-breakpoint')) {
      if (stmt.trim()) await client.execute(stmt);
    }
  }
  await client.execute('PRAGMA foreign_keys = ON');
  await db.insert(schema.songs).values({
    id: 'target', title: 'Current title', artist: 'Artist', lyricsRaw: '一\n二',
    coverUrl: COVER_URL, coverPalette: TARGET_PALETTE,
    lyricsTranslation: '["目标一","目标二"]', lyricsTranslationLang: 'zh-CN',
  }).run();
  await db.insert(schema.songTranslations).values({
    songId: 'target', lang: 'zh-CN', lines: '["目标一","目标二"]', reasoning: 'existing proofread text',
  }).run();
  await db.insert(schema.songCovers).values({
    songId: 'target', mime: 'image/png', data: new Uint8Array(TARGET_BYTES).buffer,
  }).run();
  return { db, client, post: loadRoute(db) };
}

const row = (id: string, cover_url: string | null) => ({
  id, title: `Backup '${id}' 歌`, artist: 'Artist', lyrics_raw: '一\n二',
  cover_url, cover_palette: BACKUP_PALETTE, created_at: NOW, updated_at: NOW,
  lyrics_furigana: '[{"segments":[{"text":"一","reading":"いち"}]}]',
  lyrics_translation: '["备份一","备份二"]', lyrics_translation_lang: 'zh-CN',
  song_translations: JSON.stringify([
    { lang: 'en-US', lines: '["Backup one","Backup two"]', reasoning: 'backup reasoning', updated_at: NOW },
    { lang: 'zh-CN', lines: '["备份一","备份二"]', reasoning: null, updated_at: NOW },
  ]),
});
const backup = () => libraryExport.buildLibraryExport([
  row('target', '/api/songs/target/cover-image?v=backup'),
  row('fresh', '/api/songs/fresh/cover-image?v=backup'),
  row('unselected', '/api/songs/unselected/cover-image?v=backup'),
], new Date(NOW), {
  favorites: [{ user_email: OWNER, song_id: 'fresh', in_unclassified: 0, created_at: NOW }],
  collections: [{ id: 'fixture-collection', user_email: OWNER, name: 'Collected', created_at: NOW, song_ids: ['fresh', 'unselected'] }],
  covers: ['target', 'fresh', 'unselected'].map((song_id) => ({
    song_id, mime: 'image/png', data: libraryExport.encodeCoverData(new Uint8Array(BACKUP_BYTES)),
  })),
});

async function ok(response: Response) {
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  return data;
}

test('real libSQL merge skips all content of existing songs and restores selected new rows', async (t) => {
  const { db, post } = await fixture(t);
  const request = { backup: JSON.stringify(backup()), mode: 'merge', song_ids: ['target', 'fresh'] };
  const preview = await ok(await post({ ...request, action: 'preview' }));
  assert.equal((await db.select().from(schema.adminAuditLog)).length, 0);
  const restored = await ok(await post({ ...request, action: 'restore' }));
  assert.deepEqual(preview.counts, {
    songs: 2, songs_new: 1, songs_changed: 0, songs_skipped: 1, songs_excluded: 1,
    favorites: 1, collections: 1, covers: 1,
  });
  assert.deepEqual(preview.changes.filter((change: { kind: string }) => change.kind.startsWith('cover_')).map(
    ({ kind, id, reason }: { kind: string; id: string; reason: string }) => [kind, id, reason],
  ), [['cover_skip', 'target', 'merge_keep'], ['cover_set', 'fresh', 'included']]);
  assert.equal(restored.success, true);
  assert.deepEqual(restored.counts, preview.counts);

  const songs = await db.select().from(schema.songs).orderBy(schema.songs.id);
  assert.deepEqual(songs.map(({ id, title, coverUrl, coverPalette }) => [id, title, coverUrl, coverPalette]), [
    ['fresh', "Backup 'fresh' 歌", '/api/songs/fresh/cover-image?v=backup', BACKUP_PALETTE],
    ['target', 'Current title', COVER_URL, TARGET_PALETTE],
  ]);
  assert.deepEqual(songs.map(({ lyricsTranslation }) => JSON.parse(lyricsTranslation)), [['备份一', '备份二'], ['目标一', '目标二']]);
  assert.deepEqual(JSON.parse(songs[0].lyricsFurigana), [{ segments: [{ text: '一', reading: 'いち' }] }]);
  const translations = await db.select().from(schema.songTranslations).orderBy(schema.songTranslations.songId, schema.songTranslations.lang);
  assert.deepEqual(translations.map(({ songId, lang, lines, reasoning }) => [songId, lang, JSON.parse(lines), reasoning]), [
    ['fresh', 'en-US', ['Backup one', 'Backup two'], 'backup reasoning'],
    ['fresh', 'zh-CN', ['备份一', '备份二'], null],
    ['target', 'zh-CN', ['目标一', '目标二'], 'existing proofread text'],
  ]);
  const covers = await db.select().from(schema.songCovers).orderBy(schema.songCovers.songId);
  assert.deepEqual(covers.map(({ songId, data }) => [songId, Array.from(new Uint8Array(data as ArrayBuffer))]), [
    ['fresh', BACKUP_BYTES], ['target', TARGET_BYTES],
  ]);
  assert.deepEqual(await db.select().from(schema.favorites), [{ userEmail: OWNER, songId: 'fresh', inUnclassified: 0, createdAt: NOW }]);
  assert.deepEqual(await db.select().from(schema.collectionSongs), [{ collectionId: 'fixture-collection', songId: 'fresh' }]);
  const [audit] = await db.select().from(schema.adminAuditLog);
  assert.equal(audit.actorUserId, OWNER);
  assert.equal(audit.action, 'restore_library');
  assert.deepEqual(JSON.parse(audit.afterJson!), { mode: 'merge', include_favorites: true, include_covers: true, song_ids: ['target', 'fresh'], counts: preview.counts });

  const again = await ok(await post({ ...request, action: 'restore' }));
  assert.deepEqual([again.counts.songs_new, again.counts.songs_skipped, again.counts.covers], [0, 2, 0]);
});

test('real libSQL lightweight replacement updates translations and title without changing existing artwork', async (t) => {
  const { db, post } = await fixture(t);
  const light = { ...backup(), cover_mode: 'omitted', covers: [] };
  light.songs[0].cover_url = null;
  light.songs[2].cover_url = 'https://i.scdn.co/image/fixture';
  const request = {
    backup: JSON.stringify(light), mode: 'replace',
    include_covers: false, include_favorites: false,
  };
  const preview = await ok(await post({ ...request, action: 'preview' }));
  assert.deepEqual([preview.counts.songs_changed, preview.counts.songs_new], [1, 2]);
  const restored = await ok(await post({ ...request, action: 'restore' }));
  assert.deepEqual(restored.counts, preview.counts);
  const [fresh, target, external] = await db.select().from(schema.songs).orderBy(schema.songs.id);
  assert.equal(target.title, "Backup 'target' 歌");
  assert.deepEqual(JSON.parse(target.lyricsTranslation), ['备份一', '备份二']);
  assert.equal(target.coverUrl, COVER_URL);
  assert.equal(target.coverPalette, TARGET_PALETTE);
  assert.equal(fresh.coverUrl, null);
  assert.equal(external.coverUrl, light.songs[2].cover_url);
  const translations = await db.all<{ lang: string; lines: string }>(sql`SELECT lang, lines FROM song_translations WHERE song_id = 'target' ORDER BY lang`);
  assert.deepEqual(translations.map(({ lang, lines }) => [lang, JSON.parse(lines)]), [['en-US', ['Backup one', 'Backup two']], ['zh-CN', ['备份一', '备份二']]]);
  const [cover] = await db.select().from(schema.songCovers);
  assert.equal(cover.songId, 'target');
  assert.deepEqual(Array.from(new Uint8Array(cover.data as ArrayBuffer)), TARGET_BYTES);
  assert.deepEqual(await db.select().from(schema.favorites), []);
});

test('real libSQL replacement removes translations missing from backup for selected songs only', async (t) => {
  const { db, post } = await fixture(t);
  await db.insert(schema.songs).values({ id: 'untouched', title: 'Unselected song' }).run();
  await db.insert(schema.songTranslations).values([
    { songId: 'target', lang: 'en-US', lines: '["stale"]' },
    { songId: 'untouched', lang: 'en-US', lines: '["valid"]' },
  ]).run();
  const document = backup();
  const song = document.songs[0];
  song.lyrics = '新一\n新二';
  song.translations = song.translations.filter(({ lang }) => lang !== 'en-US');
  delete song.translations_by_lang['en-US'];
  const body = { mode: 'replace', song_ids: ['target'], include_covers: false, include_favorites: false };
  await ok(await post({ ...body, action: 'restore', backup: JSON.stringify(document) }));
  const after = await db.select().from(schema.songTranslations).orderBy(schema.songTranslations.songId);
  assert.deepEqual(after.map(({ songId, lang }) => [songId, lang]), [['target', 'zh-CN'], ['untouched', 'en-US']]);
  song.translation = [];
  song.translation_lang = null;
  song.translations = [];
  song.translations_by_lang = {};
  await ok(await post({ ...body, action: 'restore', backup: JSON.stringify(document) }));
  const cleared = await db.select().from(schema.songTranslations);
  assert.deepEqual(cleared.map(({ songId, lang }) => [songId, lang]), [['untouched', 'en-US']]);
});

test('D1 cover budget refuses oversized batches before preparing any statements', async (t) => {
  const { db } = await fixture(t);
  let prepared = 0;
  const post = loadRoute(new Proxy(db, {
    get(target, key, receiver) {
      if (key !== '$client') return Reflect.get(target, key, receiver);
      return { prepare() { prepared++; }, batch() { assert.fail('oversized D1 batch'); } };
    },
  }));
  const document = backup();
  const data = Buffer.alloc(1_500_000).toString('base64');
  document.covers.forEach((cover) => { cover.data = data; });
  const common = { mode: 'replace', backup: JSON.stringify(document) };
  for (const action of ['preview', 'restore']) {
    const response = await post({ ...common, action });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'backup_d1_cover_limit' });
  }
  assert.equal(prepared, 0);
  const limited = await ok(await post({ ...common, action: 'preview', song_ids: ['fresh'] }));
  assert.equal(limited.counts.covers, 1);
  const noCovers = await ok(await post({ ...common, action: 'preview', include_covers: false }));
  assert.equal(noCovers.counts.covers, 0);
  assert.deepEqual(await db.select().from(schema.adminAuditLog), []);
});

test('real libSQL rolls back songs, translations, covers and user data if audit write fails', async (t) => {
  const { db, client, post } = await fixture(t);
  await client.execute(`CREATE TRIGGER fixture_reject_audit BEFORE INSERT ON admin_audit_log
    BEGIN SELECT RAISE(ABORT, 'fixture: reject audit'); END`);
  const request = { action: 'restore', backup: JSON.stringify(backup()), mode: 'replace' };
  const response = await post(request);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'import_failed' });
  const [song, ...extra] = await db.select().from(schema.songs);
  assert.deepEqual(extra, []);
  assert.deepEqual([song.id, song.title, song.coverUrl], ['target', 'Current title', COVER_URL]);
  const [cover] = await db.select().from(schema.songCovers);
  assert.deepEqual(Array.from(new Uint8Array(cover.data as ArrayBuffer)), TARGET_BYTES);
  const [translation, ...additional] = await db.select().from(schema.songTranslations);
  assert.deepEqual(additional, []);
  assert.deepEqual(JSON.parse(translation.lines), ['目标一', '目标二']);
  assert.deepEqual(await db.select().from(schema.favorites), []);
  assert.deepEqual(await db.select().from(schema.collections), []);
  assert.deepEqual(await db.select().from(schema.collectionSongs), []);
  assert.deepEqual(await db.select().from(schema.adminAuditLog), []);
  await db.run(sql`DROP TRIGGER fixture_reject_audit`);
  await ok(await post(request)); // Prove the same fixture otherwise succeeds.
});

test('restore handler rejects non-admin and cross-origin requests before hitting the database', async () => {
  const body = { action: 'restore', backup: JSON.stringify(backup()), mode: 'merge' };
  let response = await loadRoute(null, false)(body);
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: 'forbidden' });
  response = await loadRoute(null)(body, 'https://other.invalid');
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: 'invalid_origin' });
});

test('restore validation rejects invalid actions, modes, selectors and unknown fields', async () => {
  const post = loadRoute(null);
  const body = { action: 'restore', backup: JSON.stringify(backup()), mode: 'merge' };
  for (const [override, error] of [
    [{ action: 'apply' }, 'invalid_action'],
    [{ mode: 'unknown' }, 'invalid_mode'],
    [{ song_ids: [''] }, 'invalid_song_ids'],
    [{ unsupported: true }, 'invalid_fields'],
  ] as const) {
    const response = await post({ ...body, ...override });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error });
  }
});

test('lightweight backup exposes its marker and refuses an explicit cover restore', async (t) => {
  const { db, post } = await fixture(t);
  const raw = { ...backup(), cover_mode: 'omitted', covers: [] };
  const body = { mode: 'merge', backup: JSON.stringify(raw), include_covers: true };
  const preview = await ok(await post({ ...body, action: 'preview' }));
  assert.equal(preview.coverMode, 'omitted');
  assert.equal(preview.collectionPolicy, 'selected_members_only');
  assert.deepEqual(preview.availableSongs.map((song: { id: string }) => song.id), ['target', 'fresh', 'unselected']);
  const response = await post({ ...body, action: 'restore' });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'backup_has_no_covers' });
  assert.deepEqual(await db.select().from(schema.adminAuditLog), []);
  const invalid = await post({ ...body, action: 'preview', backup: 'not JSON' });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'invalid_backup_json' });
});

test('full replacement writes valid covers, drops malformed ones and protects collection ownership', async (t) => {
  const { db, post } = await fixture(t);
  await db.insert(schema.collections).values([
    { id: 'fixture-collection', userEmail: OWNER, name: 'Existing' },
    { id: 'foreign-collection', userEmail: 'someone-else', name: 'Not ours' },
  ]).run();
  await db.insert(schema.collectionSongs).values({ collectionId: 'fixture-collection', songId: 'target' }).run();
  const document = backup();
  document.covers[1].data = 'AA?=';
  document.collections.push({ id: 'foreign-collection', user_email: OWNER, name: 'Not ours', created_at: NOW, song_ids: ['fresh'] });
  const body = { mode: 'replace', backup: JSON.stringify(document), song_ids: ['target', 'fresh'] };
  const preview = await ok(await post({ ...body, action: 'preview' }));
  assert.equal(preview.counts.covers, 1);
  assert.deepEqual(preview.changes.find(({ kind }: { kind: string }) => kind === 'cover_skip'),
    { kind: 'cover_skip', id: 'fresh', detail: 'fresh', reason: 'invalid_entry' });
  const restored = await ok(await post({ ...body, action: 'restore' }));
  assert.deepEqual(restored.counts, preview.counts);
  const [fresh, target] = await db.select().from(schema.songs).orderBy(schema.songs.id);
  assert.equal(fresh.coverUrl, null);
  assert.equal(target.coverUrl, '/api/songs/target/cover-image?v=backup');
  const [cover, ...extraCovers] = await db.select().from(schema.songCovers);
  assert.deepEqual(extraCovers, []);
  assert.equal(cover.songId, 'target');
  assert.deepEqual(Array.from(new Uint8Array(cover.data as ArrayBuffer)), BACKUP_BYTES);
  assert.deepEqual(await db.select().from(schema.collectionSongs).orderBy(schema.collectionSongs.songId), [
    { collectionId: 'fixture-collection', songId: 'fresh' },
    { collectionId: 'fixture-collection', songId: 'target' },
  ]);
});

test('real libSQL merge guards writes when a song appears after the library snapshot', async (t) => {
  const { db } = await fixture(t);
  const post = loadRoute(new Proxy(db, {
    get(target, key, receiver) {
      if (key !== 'all') return Reflect.get(target, key, receiver);
      return async (query: Parameters<typeof db.all>[0]) => {
        const snapshot = await target.all(query);
        await db.insert(schema.songs).values({
          id: 'fresh', title: 'Concurrent title', coverUrl: '/api/songs/fresh/cover-image?v=concurrent',
        }).run();
        await db.insert(schema.songCovers).values({
          songId: 'fresh', mime: 'image/png', data: new Uint8Array(TARGET_BYTES).buffer,
        }).run();
        return snapshot;
      };
    },
  }));
  await ok(await post({ action: 'restore', mode: 'merge', backup: JSON.stringify(backup()), song_ids: ['fresh'] }));
  const [fresh] = await db.all<{ title: string; cover_url: string }>(sql`SELECT title, cover_url FROM songs WHERE id = 'fresh'`);
  assert.deepEqual({ ...fresh }, { title: 'Concurrent title', cover_url: '/api/songs/fresh/cover-image?v=concurrent' });
  assert.deepEqual(await db.all(sql`SELECT lang FROM song_translations WHERE song_id = 'fresh'`), []);
  const [cover] = await db.all<{ data: ArrayBuffer }>(sql`SELECT data FROM song_covers WHERE song_id = 'fresh'`);
  assert.deepEqual(Array.from(new Uint8Array(cover.data)), TARGET_BYTES);
});
