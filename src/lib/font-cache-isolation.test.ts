/**
 * Issue #607 — Google Fonts CSS/woff2 must live in a cache that survives
 * identity switches, and activation must not evict that cache. Previously the
 * worker wrote fonts into CACHE_NAME, which `syncIdentity()` deletes on every
 * account change, forcing a full font re-download on the next cold visit.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const swSource = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8');
const fontsCache = /const FONTS_CACHE = '([^']+)'/.exec(swSource)?.[1];
assert.ok(fontsCache, 'sw.js must declare FONTS_CACHE');
const pageCache = /const CACHE_NAME = '([^']+)'/.exec(swSource)?.[1];
assert.ok(pageCache, 'sw.js must declare CACHE_NAME');

interface WorkerEvent {
  request?: Request;
  waitUntil: (promise: Promise<unknown>) => void;
  respondWith: (promise: Promise<Response | undefined>) => void;
}

/** Minimal worker harness: tracks cache writes, deletions and activations. */
function worker() {
  const handlers: Record<string, (event: WorkerEvent) => void> = {};
  const deleted: string[] = [];
  const written: { cache: string; url: string }[] = [];
  const stores = new Map<string, Map<string, Response>>();

  runInNewContext(swSource, {
    URL,
    Request,
    Response,
    Headers,
    console,
    self: {
      location: { origin: 'https://lyrics.example' },
      addEventListener: (name: string, handler: (event: WorkerEvent) => void) => { handlers[name] = handler; },
      skipWaiting: () => {},
      clients: {
        claim: async () => {},
        matchAll: async () => [],
      },
    },
    caches: {
      open: async (name: string) => {
        let store = stores.get(name);
        if (!store) { store = new Map(); stores.set(name, store); }
        return {
          put: async (request: Request | string, response: Response) => {
            const url = typeof request === 'string' ? request : request.url;
            written.push({ cache: name, url });
            store!.set(url, response.clone());
          },
          match: async () => undefined,
        };
      },
      keys: async () => [...stores.keys()],
      delete: async (name: string) => { deleted.push(name); stores.delete(name); return true; },
      match: async () => undefined,
    },
    fetch: async () => new Response('body'),
  });

  return {
    deleted,
    written,
    async fetch(path: string) {
      let result: Promise<Response | undefined> | undefined;
      handlers.fetch({
        request: new Request(new URL(path, 'https://lyrics.example')),
        waitUntil: () => {},
        respondWith: (promise) => { result = promise; },
      });
      return result;
    },
    async activate(cacheKeys: string[]) {
      const pending: Promise<unknown>[] = [];
      for (const key of cacheKeys) stores.set(key, new Map());
      handlers.activate({
        waitUntil: (promise) => { pending.push(promise); },
        respondWith: () => {},
      });
      await Promise.all(pending);
    },
    async message(data: unknown) {
      const pending: Promise<unknown>[] = [];
      handlers.message({
        data,
        waitUntil: (promise) => { pending.push(promise); },
        respondWith: () => {},
      } as WorkerEvent & { data: unknown });
      await Promise.all(pending);
    },
  };
}

test('Google Fonts requests are written to the dedicated font cache', async () => {
  const sw = worker();
  await sw.fetch('https://fonts.googleapis.com/css2?family=Inter:wght@400;500');
  await sw.fetch('https://fonts.gstatic.com/s/inter/v20/abc.woff2');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sw.written, [
    { cache: fontsCache, url: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500' },
    { cache: fontsCache, url: 'https://fonts.gstatic.com/s/inter/v20/abc.woff2' },
  ]);
  assert.equal(sw.written.every((entry) => entry.cache !== pageCache), true);
});

test('identity switch purges the page cache but never the font cache', async () => {
  const sw = worker();
  await sw.message({ type: 'OFFLINE_IDENTITY', identity: 'u-alice' });
  await sw.message({ type: 'OFFLINE_IDENTITY', identity: 'anon' });
  assert.ok(sw.deleted.includes(pageCache));
  assert.equal(sw.deleted.includes(fontsCache), false);
});

test('activation keeps the font cache alongside other long-lived caches', async () => {
  const sw = worker();
  await sw.activate([
    pageCache,
    fontsCache,
    'jplrc-immutable-v1',
    'jplrc-kuromoji-v1',
    'jplrc-songs-v1',
    'jplrc-stale-v1',
  ]);
  assert.ok(sw.deleted.includes('jplrc-stale-v1'));
  assert.equal(sw.deleted.includes(fontsCache), false);
  assert.equal(sw.deleted.includes(pageCache), false);
  assert.equal(sw.deleted.includes('jplrc-immutable-v1'), false);
});
