import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { deriveOfflineIdentity, OFFLINE_IDENTITY_HEADER, SONG_CACHE_NAME } from '@/lib/offline-identity';
import { groupBySong, offlineSongIdsFromKeys } from '@/lib/offline-copies';

test('anonymous requests share one non-reversible identity', async () => {
  assert.equal(await deriveOfflineIdentity(undefined), 'anon');
  assert.equal(await deriveOfflineIdentity(''), 'anon');
});

test('a signed-in user gets a stable, hashed identity', async () => {
  const userId = 'spotify:alice@example.test';
  const identity = await deriveOfflineIdentity(userId);
  assert.match(identity, /^u-[A-Za-z0-9_-]+$/);
  assert.equal(await deriveOfflineIdentity(userId), identity);
  assert.notEqual(await deriveOfflineIdentity('spotify:bob@example.test'), identity);
  // The raw user id must never be exposed as the cache key.
  assert.ok(!identity.includes(userId));
  assert.ok(!identity.includes('alice'));
});

test('identity header name is the documented constant', () => {
  assert.equal(OFFLINE_IDENTITY_HEADER, 'X-Offline-Identity');
});

test('song cache name matches the service worker', async () => {
  const { readFileSync } = await import('node:fs');
  const sw = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');
  assert.equal(SONG_CACHE_NAME, /const SONG_CACHE = '([^']+)'/.exec(sw)?.[1]);
});

test('offline badge keys match the identity-scoped song copies only', () => {
  const keys = [
    'https://lyrics.example/api/songs/song-1?__offline=u-alice',
    'https://lyrics.example/api/songs/song-2?translation_lang=ja&__offline=u-alice',
    'https://lyrics.example/api/songs/song-3?__offline=u-bob',
    'https://lyrics.example/api/songs/song-4',
    'https://lyrics.example/songs/song-5?__offline=u-alice',
    '/__identity__',
  ];
  const alice = offlineSongIdsFromKeys(keys, 'u-alice');
  assert.deepEqual([...alice].sort(), ['song-1', 'song-2']);
  assert.deepEqual([...offlineSongIdsFromKeys(keys, 'anon')], []);
  assert.deepEqual([...offlineSongIdsFromKeys(keys, 'u-alice', { defaultRequestOnly: true })], ['song-1']);
});

/** Read the worker source once for the tests that execute its real helpers. */
function readSw(): string {
  return readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');
}

/** Run the real `listOfflineCopies()` from sw.js against a fake Cache Storage. */
function loadListOfflineCopies(caches: unknown): () => Promise<Array<{ id: string | null; url: string; bytes: number }>> {
  const sw = readSw();
  const start = sw.indexOf('function songUrlFromKey(key)');
  const end = sw.indexOf('/**\n * Delete one');
  assert.ok(start >= 0 && end > start, 'sw.js must define the offline-copy helpers');
  const cacheName = /const SONG_CACHE = '([^']+)'/.exec(sw)?.[1];
  assert.ok(cacheName, 'sw.js must declare SONG_CACHE');
  const source = `const SONG_CACHE = '${cacheName}';\n${sw.slice(start, end)}\nreturn listOfflineCopies;`;
  const load = new Function('caches', source) as (caches: unknown) => () => Promise<Array<{ id: string | null; url: string; bytes: number }>>;
  return load(caches);
}

test('sw.js LIST_OFFLINE_COPIES replies with a song id when cache keys are Request objects', async () => {
  const songUrl = 'https://lyrics.example/api/songs/9a169390-1eb0-4de5-88e9-9baf04f08ee4?translation_lang=zh-CN&__offline=u-1af8';
  // cache.keys() yields Request objects; only .url is a parseable string.
  const key = { url: songUrl } as const;
  const caches = {
    open: async (name: string) => {
      assert.equal(name, 'jplrc-songs-v1');
      return {
        keys: async () => [key],
        match: async () => ({ headers: { get: () => null } }),
      };
    },
  };

  const entries = await loadListOfflineCopies(caches)();
  assert.deepEqual(entries, [{
    url: 'https://lyrics.example/api/songs/9a169390-1eb0-4de5-88e9-9baf04f08ee4?translation_lang=zh-CN',
    id: '9a169390-1eb0-4de5-88e9-9baf04f08ee4',
    bytes: 0,
  }]);
  // The panel groups by id and drops empty ids; a null id would hide the copy.
  assert.equal(groupBySong(entries as Array<{ id: string; url: string; bytes: number }>).length, 1);
});
