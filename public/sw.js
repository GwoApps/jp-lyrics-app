// v9: page HTML/RSC copies are scoped to the server-issued offline identity
// (issue #550). v8 stored private lyrics in a shared cache, readable after
// logout; v8 copies are discarded on activation.
const CACHE_NAME = 'jplrc-v9';
const SONG_CACHE = 'jplrc-songs-v1';
// Issue #594: search/filter snapshots and song bodies used to accumulate in
// SONG_CACHE without any limit until the account changed. Keep the newest
// entries and evict the oldest list snapshots first; song bodies are kept.
const SONG_CACHE_MAX_ENTRIES = 80;
const IMMUTABLE_CACHE = 'jplrc-immutable-v1';
const KUROMOJI_CACHE = 'jplrc-kuromoji-v1';
// Issue #607: Google Fonts CSS/woff2 live in their own long-lived cache. The
// identity-scoped page cache (CACHE_NAME) is purged on account switches, which
// used to drop every font too and force a full re-download on the next visit.
const FONTS_CACHE = 'jplrc-fonts-v1';
// Keep in sync with src/lib/app-icon.ts and public/manifest.json.
const APP_ICON_REVISION = 'lyrics-v1';
const ICON_URLS = [
  '/icon.svg',
  '/favicon.ico',
  '/icon-16x16.png',
  '/icon-32x32.png',
  '/icon-192x192.png',
  '/icon-512x512.png',
  '/icon-maskable-512x512.png',
  '/apple-touch-icon.png',
];

/**
 * Whether `response` may be persisted in the Cache Storage.
 *
 * Issue #298: song endpoints answer with personalized, ACL-gated data
 * (`/api/songs` + `/api/songs/:id`) and mark those responses
 * `Cache-Control: private, no-store` so shared/CDN and browser HTTP caches
 * never persist them. The service worker is a separate, per-browser store: it
 * may keep a local copy for offline reading only in the identity-scoped
 * SONG_CACHE, keyed by the server-issued `X-Offline-Identity`. A response with
 * no identity header is never stored, and this generic helper still refuses
 * any `no-store` response for the non-song caches below.
 */
function isCacheable(response) {
  if (!response || !response.ok) return false;
  const cacheControl = response.headers.get('Cache-Control') || '';
  return !/\bno-store\b/i.test(cacheControl);
}

/** Identity-scoped cache key: same URL never collides across accounts. */
function songCacheKey(request, identity) {
  return new Request(`${request.url}${request.url.includes('?') ? '&' : '?'}__offline=${encodeURIComponent(identity)}`, request);
}

/** Page HTML / RSC payloads carry ACL-filtered lyrics: scope them by identity too. */
function pageCacheKey(request, identity) {
  return songCacheKey(request, identity);
}

/** Drop every previously cached song payload — used on identity change. */
async function clearSongCache() {
  songCacheRecency.clear();
  await caches.delete(SONG_CACHE);
}

/**
 * In-memory access order for song-cache keys. A worker can be restarted at any
 * time, so this is only a hint: after a restart eviction falls back to the
 * order Cache Storage returns keys in (oldest write first). It needs no extra
 * cache entry, so the identity marker and the offline-copy listing stay clean.
 */
const songCacheRecency = new Map();
let songCacheClock = 0;

function touchSongCacheKey(key) {
  const url = typeof key === 'string' ? key : key.url;
  songCacheClock += 1;
  songCacheRecency.set(url, songCacheClock);
}

/**
 * Bound SONG_CACHE after a write. List snapshots (`/api/songs` with `?q=`,
 * `?mine=`, `?favorites=`, …) are evicted before song bodies
 * (`/api/songs/<id>`), and within each group the oldest / least recently used
 * goes first. The internal `/__identity__` marker has no `__offline` param and
 * is never counted or deleted. A song just saved offline has the highest
 * recency, so the "don't delete a freshly saved song" case is preserved.
 */
async function trimSongCache(cache) {
  const requests = await cache.keys();
  const entries = requests.map((request, index) => ({
    request,
    url: typeof request === 'string' ? request : request.url,
    index,
  }));
  const cached = entries.filter((entry) => {
    try {
      return new URL(entry.url, 'https://offline.invalid').searchParams.has('__offline');
    } catch {
      return false;
    }
  });
  const excess = cached.length - SONG_CACHE_MAX_ENTRIES;
  if (excess <= 0) return;

  const ranked = cached.map((entry) => ({
    ...entry,
    isSong: songIdFromKey(entry.url) !== null,
    recency: songCacheRecency.get(entry.url) ?? 0,
  }));
  ranked.sort((a, b) =>
    (Number(a.isSong) - Number(b.isSong)) || (a.recency - b.recency) || (a.index - b.index));
  const doomed = ranked.slice(0, excess);
  await Promise.all(doomed.map((entry) => cache.delete(entry.request)));

  const doomedUrls = new Set(doomed.map((entry) => entry.url));
  for (const key of songCacheRecency.keys()) {
    if (doomedUrls.has(key)) songCacheRecency.delete(key);
  }
}

/** Original URL of an identity-scoped copy; the `__offline` suffix is internal. */
function songUrlFromKey(key) {
  const url = new URL(key);
  url.searchParams.delete('__offline');
  return url.toString();
}

/** Song id encoded in a `/api/songs/<id>` copy path, or null for other paths. */
function songIdFromKey(key) {
  try {
    const { pathname } = new URL(key, 'https://offline.invalid');
    const match = /^\/api\/songs\/([^/]+)$/.exec(pathname);
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

/**
 * Only song responses the worker itself persisted may be listed or removed.
 * A foreign cache entry (e.g. the `/__identity__` marker) is never shown and
 * never taken as a removable copy; callers get a plain, structured snapshot.
 */
async function withSongCacheStore(handler) {
  const cache = await caches.open(SONG_CACHE);
  return handler(cache);
}

/** Only identity-scoped copies of a single song may be listed or removed. */
function isOfflineCopyKey(key) {
  try {
    return new URL(key, 'https://offline.invalid').searchParams.has('__offline')
      && songIdFromKey(key) !== null;
  } catch {
    return false;
  }
}

/** Summaries of the current account's offline copies, sorted by URL. */
async function listOfflineCopies() {
  return withSongCacheStore(async (cache) => {
    const entries = [];
    for (const key of await cache.keys()) {
      const url = typeof key === 'string' ? key : key.url;
      if (!isOfflineCopyKey(url)) continue;
      // The response body is not needed for the listing — headers alone give
      // the size estimate without pulling every cached lyric into memory.
      const response = await cache.match(url);
      let bytes = 0;
      try { bytes = Number((response?.headers.get('Content-Length')) || 0); } catch {}
      if (!Number.isFinite(bytes) || bytes < 0) bytes = 0;
      entries.push({
        url: songUrlFromKey(url),
        id: songIdFromKey(url),
        bytes,
      });
    }
    entries.sort((a, b) => a.url.localeCompare(b.url));
    return entries;
  });
}

/**
 * Delete one song's identity-scoped copies (every query variant), or all of
 * them when no url is supplied.
 */
async function clearOfflineCopies(url) {
  return withSongCacheStore(async (cache) => {
    const requests = await cache.keys();
    let targetId = null;
    if (url) {
      targetId = songIdFromKey(url);
      if (!targetId) return 0;
    }
    const doomed = requests.filter((request) => {
      const key = typeof request === 'string' ? request : request.url;
      if (!isOfflineCopyKey(key)) return false;
      return !targetId || songIdFromKey(key) === targetId;
    });
    await Promise.all(doomed.map((request) => cache.delete(request)));
    return doomed.length;
  });
}

/** Reply to a page message on the same channel, when one was supplied. */
function reply(port, payload) {
  if (port && typeof port.postMessage === 'function') port.postMessage(payload);
}

/** Current identity, mirrored from the app after each /api/me refresh. */
async function currentIdentity() {
  const cache = await caches.open(SONG_CACHE);
  const marker = await cache.match('/__identity__');
  return marker ? await marker.text() : null;
}

async function setCurrentIdentity(identity) {
  const cache = await caches.open(SONG_CACHE);
  await cache.put('/__identity__', new Response(identity));
}

/**
 * Reconcile the worker's cached identity with the signed-in account.
 * The app calls this through postMessage after resolving `/api/me`; a mismatch
 * means logout / login / account switch, so both song and page copies are
 * discarded rather than risk serving the previous account's lyrics offline.
 */
async function syncIdentity(identity) {
  const next = identity || 'anon';
  const previous = await currentIdentity();
  if (previous === next) return;
  await clearSongCache();
  await caches.delete(CACHE_NAME);
  await setCurrentIdentity(next);
  // A tab may already be offline, so its earlier probe can outlive the purge.
  const pages = await self.clients.matchAll({ type: 'window' });
  for (const page of pages) page.postMessage({ type: 'OFFLINE_CACHE_CHANGED' });
}

function precacheAppShell() {
  const urls = [
    ...ICON_URLS,
    ...ICON_URLS.map((url) => `${url}?v=${APP_ICON_REVISION}`),
    '/manifest.json',
  ];
  return caches.open(CACHE_NAME).then((cache) =>
    Promise.allSettled(urls.map((url) => cache.add(url)))
  );
}

// Install: precache icons only
self.addEventListener('install', (event) => {
  event.waitUntil(precacheAppShell());
  self.skipWaiting();
});

// Activate: clean old caches, notify clients
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== IMMUTABLE_CACHE && k !== KUROMOJI_CACHE && k !== SONG_CACHE && k !== FONTS_CACHE)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

// Identity reconciliation + offline copy management from the page (issues #467, #554).
self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'OFFLINE_IDENTITY') {
    const task = syncIdentity(data.identity || 'anon');
    if (event.waitUntil) event.waitUntil(task);
    return;
  }
  if (data.type === 'LIST_OFFLINE_COPIES') {
    // Every key in SONG_CACHE is already scoped to one browser identity, so
    // the page cannot ask for a different account's entries.
    const task = listOfflineCopies()
      .then((entries) => reply(data.replyTo, { type: 'OFFLINE_COPIES', entries }))
      .catch(() => reply(data.replyTo, { type: 'OFFLINE_COPIES', entries: [] }));
    if (event.waitUntil) event.waitUntil(task);
    return;
  }
  if (data.type === 'CLEAR_OFFLINE_COPIES') {
    // Only worker-written song keys are deletable; a crafted url never
    // touches the identity marker or any other cache.
    const task = clearOfflineCopies(data.url)
      .then((removed) => reply(data.replyTo, { type: 'OFFLINE_COPIES_CLEARED', removed }))
      .catch(() => reply(data.replyTo, { type: 'OFFLINE_COPIES_CLEARED', removed: 0 }));
    if (event.waitUntil) event.waitUntil(task);
  }
});

// Fetch handler
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Cross-origin: kuromoji-es + zlib.js CDN → cache-first (persistent)
  if (url.hostname.includes('code4fukui.github.io') || url.hostname.includes('taisukef.github.io')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(KUROMOJI_CACHE).then((c) => c.put(request, clone));
          }
          return response;
        });
      })
    );
    return;
  }

  // Skip other cross-origin (Spotify, Google Fonts handled separately)
  if (url.origin !== self.location.origin) {
    // Google Fonts: cache-first, in a cache that survives identity changes.
    if (url.hostname.includes('fonts.googleapis.com') || url.hostname.includes('fonts.gstatic.com')) {
      event.respondWith(
        caches.match(request).then((cached) => {
          if (cached) return cached;
          return fetch(request).then((response) => {
            if (response.ok) {
              const clone = response.clone();
              caches.open(FONTS_CACHE).then((c) => c.put(request, clone));
            }
            return response;
          });
        })
      );
    }
    return;
  }

  // API: song data → network-first, persisted per identity for offline reading.
  // Other API endpoints stay network-only (issue #298).
  if (url.pathname.startsWith('/api/')) {
    if (url.pathname === '/api/songs' || /^\/api\/songs\/[^/]+$/.test(url.pathname)) {
      event.respondWith(
        (async () => {
          const identity = await currentIdentity();
          try {
            const response = await fetch(request);
            // The server attaches X-Offline-Identity only to song payloads the
            // current caller is allowed to read. No header → never persisted.
            const serverIdentity = response.headers.get('X-Offline-Identity');
            // Song payloads are deliberately `private, no-store` so shared
            // caches never persist them. The identity header is the server's
            // explicit opt-in for this per-browser offline copy; `response.ok`
            // still guards against caching error bodies.
            if (response.ok && serverIdentity) {
              // Only write when the page has already told us which account is
              // active. Without that, the server response belongs to whoever
              // holds the cookie right now, and the next user could read it
              // offline — exactly the leak #298 guarded against.
              if (identity === serverIdentity) {
                const key = songCacheKey(request, serverIdentity);
                const clone = response.clone();
                touchSongCacheKey(key);
                caches.open(SONG_CACHE).then(async (c) => {
                  await c.put(key, clone);
                  await trimSongCache(c);
                });
              }
            }
            return response;
          } catch (error) {
            if (!identity) throw error;
            const cached = await caches.match(songCacheKey(request, identity));
            if (cached) {
              touchSongCacheKey(songCacheKey(request, identity));
              // A 200 from the offline copy is not a successful revalidation.
              const headers = new Headers(cached.headers);
              headers.set('X-Offline-Copy', '1');
              return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers });
            }
            throw error;
          }
        })()
      );
    }
    return;
  }

  // Next.js immutable static assets (/_next/static/*): cache-first
  // These have content hashes in filenames — safe to cache forever
  if (url.pathname.startsWith('/_next/static/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        if (cached) return cached;
        return fetch(request).then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(IMMUTABLE_CACHE).then((c) => c.put(request, clone));
          }
          return response;
        });
      })
    );
    return;
  }

  // HTML pages (navigation) and RSC payloads: network-first. A page carries
  // ACL-filtered song HTML/metadata (issue #550), so only cache it under the
  // identity the page was rendered for — never under the bare URL.
  if (request.mode === 'navigate' || url.pathname === '/' || url.searchParams.has('_rsc')) {
    event.respondWith(
      (async () => {
        const identity = await currentIdentity();
        try {
          const response = await fetch(request);
          // Next marks every dynamic page `private, no-store`, public ones
          // included. The identity-scoped key is what makes this safe: a page
          // rendered for alice is never readable as anon or bob.
          if (identity && response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((c) => c.put(pageCacheKey(request, identity), clone));
          }
          return response;
        } catch (error) {
          if (!identity) throw error;
          const cached = await caches.match(pageCacheKey(request, identity));
          if (cached) return cached;
          throw error;
        }
      })()
    );
    return;
  }

  // Other same-origin static (icons, manifest, etc.): stale-while-revalidate
  event.respondWith(
    caches.match(request).then((cached) => {
      const fetchPromise = fetch(request)
        .then((response) => {
          if (isCacheable(response)) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((c) => c.put(request, clone));
          }
          return response;
        })
        .catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
