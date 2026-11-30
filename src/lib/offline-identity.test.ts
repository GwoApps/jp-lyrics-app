import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveOfflineIdentity, OFFLINE_IDENTITY_HEADER, SONG_CACHE_NAME } from '@/lib/offline-identity';
import { offlineSongIdsFromKeys } from '@/lib/offline-copies';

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
