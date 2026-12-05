/**
 * Issue #594 — SONG_CACHE must stay bounded. Search/filter snapshots used to
 * accumulate forever until the identity changed. We execute the real helpers
 * out of `public/sw.js` against a fake Cache Storage so the eviction policy
 * (list snapshots first, song bodies kept, marker untouched) is pinned.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const sw = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');

const capMatch = /const SONG_CACHE_MAX_ENTRIES = (\d+)/.exec(sw);
assert.ok(capMatch, 'sw.js must declare SONG_CACHE_MAX_ENTRIES');
const CAP = Number(capMatch![1]);

/** Load the real song-cache helpers from sw.js into a function scope. */
function loadHelpers(): {
  trimSongCache: (cache: FakeCache) => Promise<void>;
  touchSongCacheKey: (key: string) => void;
  clearSongCache: () => Promise<void>;
} {
  const clearStart = sw.indexOf('async function clearSongCache()');
  const recencyStart = sw.indexOf('const songCacheRecency = new Map();');
  const end = sw.indexOf('/** Original URL of an identity-scoped copy');
  const songIdStart = sw.indexOf('function songIdFromKey(key)');
  const songIdEnd = sw.indexOf('/**\n * Only song responses the worker itself persisted', songIdStart);
  assert.ok(clearStart >= 0 && recencyStart > clearStart && end > recencyStart,
    'sw.js must define the song-cache cap helpers');
  assert.ok(songIdStart >= 0 && songIdEnd > songIdStart, 'sw.js must define songIdFromKey');
  const songCacheName = /const SONG_CACHE = '([^']+)'/.exec(sw)?.[1];
  assert.ok(songCacheName);
  const source = [
    `const SONG_CACHE = '${songCacheName}';`,
    `const SONG_CACHE_MAX_ENTRIES = ${CAP};`,
    sw.slice(clearStart, recencyStart), // clearSongCache
    sw.slice(recencyStart, end),        // recency map + trimSongCache
    sw.slice(songIdStart, songIdEnd),   // songIdFromKey
    'return { trimSongCache, touchSongCacheKey, clearSongCache };',
  ].join('\n');
  const factory = new Function('caches', source) as (caches: unknown) => {
    trimSongCache: (cache: FakeCache) => Promise<void>;
    touchSongCacheKey: (key: string) => void;
    clearSongCache: () => Promise<void>;
  };
  return factory({
    delete: async () => true,
  });
}

type StoredRequest = { url: string };

class FakeCache {
  keysResult: StoredRequest[];
  deleted: string[] = [];
  constructor(urls: string[]) {
    this.keysResult = urls.map((url) => ({ url }));
  }
  async keys(): Promise<StoredRequest[]> { return this.keysResult; }
  async delete(request: StoredRequest | string): Promise<boolean> {
    const url = typeof request === 'string' ? request : request.url;
    this.deleted.push(url);
    return true;
  }
}

const BASE = 'https://lyrics.example';
function listKey(tag: string): string {
  return `${BASE}/api/songs?q=${tag}&__offline=u-alice`;
}
function songKey(id: string): string {
  return `${BASE}/api/songs/${id}?__offline=u-alice`;
}
const MARKER = '/__identity__';

function urlSet(count: number): { urls: string[]; lists: string[]; songs: string[] } {
  const lists: string[] = [];
  const songs: string[] = [];
  for (let i = 0; i < count; i += 1) {
    if (i % 2 === 0) lists.push(listKey(`q${i}`));
    else songs.push(songKey(`song-${i}`));
  }
  return { urls: [MARKER, ...lists, ...songs], lists, songs };
}

test('trimSongCache keeps the cache at or below the cap', async () => {
  const helpers = loadHelpers();
  const { urls } = urlSet(CAP + 10);
  const cache = new FakeCache(urls);
  await helpers.trimSongCache(cache);
  assert.equal(cache.deleted.length, 10);
  // Marker stays; cacheable entries are capped at CAP.
  assert.equal(urls.length - 1 - cache.deleted.length, CAP);
});

test('list snapshots are evicted before song bodies', async () => {
  const helpers = loadHelpers();
  // Over the cap by 1; the oldest list snapshot must go, no song body.
  const { urls, lists, songs } = urlSet(CAP + 1);
  const cache = new FakeCache(urls);
  await helpers.trimSongCache(cache);
  assert.deepEqual(cache.deleted, [lists[0]]);
  assert.ok(songs.every((key) => !cache.deleted.includes(key)));
});

test('when only songs exist, the least-recently-used ones are evicted', async () => {
  const helpers = loadHelpers();
  const urls = [MARKER];
  const songs: string[] = [];
  for (let i = 0; i < CAP + 3; i += 1) {
    const key = songKey(`song-${i}`);
    songs.push(key);
    urls.push(key);
  }
  // Touch the newest song so the oldest three are the clear LRU victims.
  for (const key of songs.slice(-3)) helpers.touchSongCacheKey(key);
  const cache = new FakeCache(urls);
  await helpers.trimSongCache(cache);
  assert.equal(cache.deleted.length, 3);
  assert.deepEqual([...cache.deleted].sort(), songs.slice(0, 3).sort());
  assert.ok(!cache.deleted.includes(MARKER));
});

test('least-recently-touched list snapshot is evicted first', async () => {
  const helpers = loadHelpers();
  const { urls, lists } = urlSet(CAP + 2);
  // Touch the second list snapshot, making the first the LRU victim.
  helpers.touchSongCacheKey(lists[1]);
  const cache = new FakeCache(urls);
  await helpers.trimSongCache(cache);
  assert.deepEqual(cache.deleted, [lists[0], lists[2]]);
});

test('the identity marker is never counted or evicted', async () => {
  const helpers = loadHelpers();
  const { urls } = urlSet(CAP + 10);
  const cache = new FakeCache(urls);
  await helpers.trimSongCache(cache);
  assert.ok(!cache.deleted.includes(MARKER));
});

test('clearSongCache resets recency state', async () => {
  const helpers = loadHelpers();
  // Without a reset the touched key would survive eviction in a later trim.
  helpers.touchSongCacheKey(listKey('stale'));
  await helpers.clearSongCache();
  const { urls, lists } = urlSet(CAP + 1);
  const cache = new FakeCache(urls);
  await helpers.trimSongCache(cache);
  assert.deepEqual(cache.deleted, [lists[0]]);
});

test('sw.js trims SONG_CACHE on every song write (put awaited before trim)', () => {
  const apiBranch = sw.slice(
    sw.indexOf("if (url.pathname.startsWith('/api/'))"),
    sw.indexOf("if (url.pathname.startsWith('/_next/static/'))"),
  );
  assert.match(apiBranch, /touchSongCacheKey\(key\)/);
  // The put must be awaited before trimming, otherwise the new key is missed.
  assert.match(apiBranch, /await c\.put\(key, clone\);\s*await trimSongCache\(c\)/);
  // Page snapshots live in a separate identity-scoped cache and are not part
  // of the unbounded SONG_CACHE growth this fix addresses (issue #594).
  const pageBranch = sw.slice(
    sw.indexOf("if (request.mode === 'navigate'"),
    sw.indexOf('// Other same-origin static'),
  );
  assert.doesNotMatch(pageBranch, /trimSongCache/);
});
