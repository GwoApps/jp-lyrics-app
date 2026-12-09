import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test, { type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';
import { and, eq, sql } from 'drizzle-orm';
import ts from 'typescript';
import * as schema from './schema.ts';
import { createSongsTable, createTestDb } from './test-db.ts';
import type { AuthUser } from './auth';

const require = createRequire(import.meta.url);
const RAW = '花が咲く';
const LINES = [{ segments: [{ text: '花', reading: 'はな' }, { text: 'が咲く', reading: '' }] }];
const MANUAL = JSON.stringify([{ segments: [{ text: '花', reading: 'ハナ' }, { text: 'が咲く', reading: '' }] }]);
const ADMIN = { id: 'admin', isAdmin: true };
const OWNER = { id: 'owner', isAdmin: false };
const PARAMS = { params: Promise.resolve({ id: 'song' }) };
const VERSION = '2026-01-01T00:00:00.000Z';
const PAYLOAD = { public_backfill: true, expected_updated_at: VERSION, reading_scheme: 'ja-kana', source_lyrics: RAW, lyrics_furigana: LINES };

type Actor = Pick<AuthUser, 'id' | 'isAdmin'> | null;
type SongSeed = Partial<typeof schema.songs.$inferInsert>;
type Db = ReturnType<typeof createTestDb<typeof schema>>['db'];

function loadRoute<T>(path: string, db: Db, user: Actor, extra: Record<string, unknown> = {}) {
  const exports = {} as T;
  const code = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(code, {
    exports, console, URL, btoa, atob,
    require: (name: string) => {
      if (name === 'next/server') return { NextResponse: Response };
      if (name === '@/lib/db') return { getDB: () => db, schema, and, eq, sql };
      if (name === '@/lib/auth') return { getAuthUser: async () => user };
      if (Object.hasOwn(extra, name)) return extra[name];
      if (name.startsWith('@/lib/')) return require(`./${name.slice('@/lib/'.length)}.ts`);
      return require(name);
    },
  });
  return exports;
}

async function setup(t: TestContext, values: SongSeed = {}) {
  const { db, client, open } = createTestDb(t, 'public-furigana-backfill', schema);
  await createSongsTable(client);
  await db.insert(schema.songs).values({
    id: 'song', title: 'Fixture', isPublic: 1, lyricsRaw: RAW, createdBy: OWNER.id,
    updatedAt: VERSION, ...values,
  });
  const fixture = {
    db,
    open,
    row: () => db.select().from(schema.songs).where(eq(schema.songs.id, 'song')).get(),
    put: (user: Actor, body: unknown = PAYLOAD, routeDb = db) => {
      const request = new Request('http://localhost/api/songs/song/furigana', { method: 'PUT', body: JSON.stringify(body) });
      const { PUT } = loadRoute<{ PUT: (r: Request, p: typeof PARAMS) => Promise<Response> }>(
        'src/app/api/songs/[id]/furigana/route.ts', routeDb, user,
      );
      return PUT(request, PARAMS);
    },
  };
  return fixture;
}

test('the public backfill rejects guests, other users and even the song owner', async (t) => {
  const { put, row } = await setup(t);
  assert.equal((await put(null)).status, 401);
  assert.equal((await put({ id: 'other', isAdmin: false })).status, 403);
  assert.equal((await put(OWNER)).status, 403);
  assert.equal((await row())?.lyricsFurigana, '[]');
});

test('eligible admin backfill saves exact validated readings once, visible on the ordinary guest song API', async (t) => {
  const { db, put, row } = await setup(t);
  const { GET } = loadRoute<{ GET: (r: { nextUrl: URL }, p: typeof PARAMS) => Promise<Response> }>(
    'src/app/api/songs/[id]/route.ts', db, null, {
      '@/lib/offline-identity': { withOfflineIdentity: async (response: Response) => response },
      '@/lib/song-cover-cleanup': {},
    },
  );
  const request = { nextUrl: new URL('http://localhost/api/songs/song') };
  const before = await GET(request, PARAMS);
  assert.equal(before.status, 200);
  assert.equal((await before.json()).lyrics_furigana, '[]');
  const saved = await put(ADMIN, { ...PAYLOAD, only_if_empty: true });
  assert.equal(saved.status, 200);
  const updated = await row();
  assert.equal((await saved.json()).updated_at, updated?.updatedAt);
  const after = await GET(request, PARAMS);
  assert.equal(after.status, 200);
  const guestSong = await after.json();
  assert.equal(guestSong.permissions.can_edit, false);
  assert.deepEqual(JSON.parse(guestSong.lyrics_furigana), LINES);
  assert.equal((await put(ADMIN, { ...PAYLOAD, only_if_empty: false })).status, 409);
  assert.deepEqual(await row(), updated, 'retries do not mutate the winning write');
});

test('ineligible targets are not changed: private, Cantonese, unconfirmed likely Cantonese, no kanji, and any existing annotation', async (t) => {
  const cases: SongSeed[] = [
    { isPublic: 0 },
    { readingScheme: 'yue-jyutping' },
    { lyricsRaw: '佢哋唔係' },
    { lyricsRaw: '月亮代表我的心' },
    { lyricsRaw: 'さくら' },
    { lyricsFurigana: MANUAL },
    { lyricsFurigana: JSON.stringify([{ segments: [{ text: RAW, reading: '' }] }]) },
  ];
  for (const values of cases) {
    const { put, row } = await setup(t, values);
    const before = await row();
    const response = await put(ADMIN, {
      ...PAYLOAD,
      reading_scheme: before?.readingScheme,
      source_lyrics: before?.lyricsRaw,
      lyrics_furigana: [{ segments: [{ text: before?.lyricsRaw, reading: 'はな' }] }],
    });
    assert.equal(response.status, 409, JSON.stringify(values));
    assert.deepEqual(await row(), before);
  }
});

test('stale or invalid generation does not fill the slot; a valid retry can', async (t) => {
  const { put, row } = await setup(t);
  assert.equal((await put(ADMIN, { ...PAYLOAD, expected_updated_at: '' })).status, 400);
  assert.equal((await put(ADMIN, { ...PAYLOAD, expected_updated_at: '2025-01-01T00:00:00.000Z' })).status, 409);
  assert.equal((await put(ADMIN, { ...PAYLOAD, source_lyrics: '旧歌詞' })).status, 409);
  assert.equal((await put(ADMIN, { ...PAYLOAD, lyrics_furigana: [] })).status, 400);
  assert.equal((await put(ADMIN, { ...PAYLOAD, lyrics_furigana: [{ segments: [{ text: RAW, reading: '' }] }] })).status, 400);
  assert.equal((await row())?.lyricsFurigana, '[]');
  assert.equal((await put(ADMIN)).status, 200);
});

test('public backfill compares visibility, reading scheme, raw lyrics and empty slot at the actual write', async (t) => {
  for (const change of [
    { isPublic: 0 }, { readingScheme: 'yue-jyutping' }, { lyricsRaw: '新しい歌詞' }, { lyricsFurigana: MANUAL },
    { title: 'Someone edited the title', updatedAt: '2026-02-01T00:00:00.000Z' },
  ]) {
    const { db, open, put, row } = await setup(t);
    const other = open();
    const routeDb = Object.create(db) as Db;
    routeDb.update = ((table: typeof schema.songs) => {
      const update = db.update(table);
      return { set: (values: SongSeed) => ({ where: (condition: ReturnType<typeof and>) => ({
        returning: (fields: Parameters<ReturnType<ReturnType<typeof update.set>['where']>['returning']>[0]) => ({
          get: async () => {
            await other.db.update(schema.songs).set(change).where(eq(schema.songs.id, 'song'));
            return update.set(values).where(condition).returning(fields).get();
          },
        }),
      }) }) };
    }) as Db['update'];
    const before = await row();
    assert.equal((await put(ADMIN, PAYLOAD, routeDb)).status, 409, JSON.stringify(change));
    assert.deepEqual(await row(), { ...before, ...change });
  }
});

test('ambiguous Han-only lyrics qualify only after their Japanese reading scheme is confirmed', async (t) => {
  const raw = '東京';
  const { put, row } = await setup(t, { lyricsRaw: raw, readingSchemeConfirmed: 1 });
  const response = await put(ADMIN, {
    ...PAYLOAD, source_lyrics: raw, lyrics_furigana: [{ segments: [{ text: raw, reading: 'とうきょう' }] }],
  });
  assert.equal(response.status, 200);
  assert.notEqual((await row())?.lyricsFurigana, '[]');
});

test('ordinary owner edits and delayed only-if-empty saves keep their existing private and Jyutping scope', async (t) => {
  const raw = '歌';
  const { put, row } = await setup(t, { isPublic: 0, readingScheme: 'yue-jyutping', lyricsRaw: raw });
  const body = {
    reading_scheme: 'yue-jyutping', source_lyrics: raw,
    lyrics_furigana: [{ segments: [{ text: raw, reading: 'go1' }] }],
  };
  assert.equal((await put(OWNER, { ...body, only_if_empty: true })).status, 200);
  assert.equal((await put(OWNER, { ...body, only_if_empty: true })).status, 409);
  const manual = [{ segments: [{ text: raw, reading: 'go2' }] }];
  assert.equal((await put(OWNER, { ...body, lyrics_furigana: manual })).status, 200);
  assert.deepEqual(JSON.parse((await row())!.lyricsFurigana), manual);
});
