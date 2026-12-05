/**
 * Issue #588 — the visible song range must warm the identity-scoped offline
 * cache without turning into an unbounded prefetch (traffic/storage) or
 * touching cover images.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext, type Context } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('./song-lyrics-precache.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;

interface Deferred {
  resolve: () => void;
  promise: Promise<Response>;
}

function harness(options: { online?: boolean; saveData?: boolean; controller?: boolean } = {}) {
  const requests: string[] = [];
  const deferred: Deferred[] = [];
  const exports: Record<string, unknown> = {};

  const connection = options.saveData ? { saveData: true } : undefined;
  let controllerListener: (() => void) | null = null;
  let controller = options.controller === false ? null : {};
  const serviceWorker = {
    get controller() { return controller; },
    addEventListener: (_type: string, fn: () => void) => { controllerListener = fn; },
    gainControl: () => { controller = {}; controllerListener?.(); },
  };
  const navigator = {
    onLine: options.online !== false,
    serviceWorker,
    ...(connection ? { connection } : {}),
  };

  class FakeIntersectionObserver {
    static instances: FakeIntersectionObserver[] = [];
    callback: (entries: { isIntersecting: boolean; target: { dataset: { songCardId?: string } } }[]) => void;
    options: { rootMargin?: string } | undefined;
    observed: { dataset: { songCardId?: string } }[] = [];
    unobserved: unknown[] = [];
    disconnected = false;
    constructor(cb: FakeIntersectionObserver['callback'], opts?: { rootMargin?: string }) {
      this.callback = cb;
      this.options = opts;
      FakeIntersectionObserver.instances.push(this);
    }
    observe(el: { dataset: { songCardId?: string } }) { this.observed.push(el); }
    unobserve(el: { dataset: { songCardId?: string } }) {
      this.unobserved.push(el);
      const i = this.observed.indexOf(el);
      if (i >= 0) this.observed.splice(i, 1);
    }
    disconnect() { this.disconnected = true; this.observed = []; }
    fire(ids: string[], intersecting = true) {
      // Real IntersectionObserver never reports an unobserved target again.
      const targets = this.observed.filter((el) => ids.includes(el.dataset.songCardId ?? ''));
      this.callback(targets.map((target) => ({ isIntersecting: intersecting, target })));
    }
  }
  FakeIntersectionObserver.instances = [];

  const context: Context = {
    exports,
    navigator,
    IntersectionObserver: FakeIntersectionObserver,
    encodeURIComponent,
    fetch: (url: string) => {
      requests.push(url);
      let resolve!: () => void;
      const promise = new Promise<Response>((r) => { resolve = () => r({} as Response); });
      deferred.push({ resolve, promise });
      return promise;
    },
  };
  runInNewContext(code, context);
  const mod = exports as {
    precacheSongLyrics: (id: string) => void;
    observeVisibleSongs: (container: unknown, onVisible: (id: string) => void) => (() => void) | null;
    PRECACHE_ROOT_MARGIN: string;
  };

  return { mod, requests, deferred, FakeIntersectionObserver, serviceWorker, finishAll: () => deferred.forEach((d) => d.resolve()) };
}

test('one precache per song: JSON only, no cover URL, no second fetch', () => {
  const h = harness();
  h.mod.precacheSongLyrics('song-1');
  h.mod.precacheSongLyrics('song-1');
  assert.deepEqual(h.requests, ['/api/songs/song-1']);
  assert.ok(h.requests.every((url) => !url.includes('cover')));
  h.finishAll();
  h.mod.precacheSongLyrics('song-1');
  assert.deepEqual(h.requests, ['/api/songs/song-1']);
});

test('no traffic when offline, in Save-Data, or without a controlling worker', () => {
  for (const opts of [{ online: false }, { saveData: true }]) {
    const h = harness(opts);
    h.mod.precacheSongLyrics('song-x');
    assert.deepEqual(h.requests, []);
    // Offline / Save-Data are hard stops: even when the worker later takes
    // control, no request is issued.
    h.serviceWorker.gainControl();
    assert.deepEqual(h.requests, []);
  }
  const noWorker = harness({ controller: false });
  noWorker.mod.precacheSongLyrics('song-x');
  assert.deepEqual(noWorker.requests, []);
});

test('cards seen before the worker takes control are cached once it does', () => {
  const h = harness({ controller: false });
  h.mod.precacheSongLyrics('late-1');
  assert.deepEqual(h.requests, [], 'nothing fetched without a controller');
  h.serviceWorker.gainControl();
  assert.deepEqual(h.requests, ['/api/songs/late-1']);
  h.serviceWorker.gainControl();
  assert.deepEqual(h.requests, ['/api/songs/late-1'], 'no duplicate on repeated control changes');
});

test('in-flight requests are capped, then queued ones drain', async () => {
  const h = harness();
  ['a', 'b', 'c', 'd', 'e'].forEach((id) => h.mod.precacheSongLyrics(id));
  assert.deepEqual(h.requests, ['/api/songs/a', '/api/songs/b', '/api/songs/c']);
  h.deferred[0].resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(h.requests, ['/api/songs/a', '/api/songs/b', '/api/songs/c', '/api/songs/d']);
  h.finishAll();
});

test('visible-range observer unobserves after first sighting and stops on cleanup', () => {
  const h = harness();
  const cards = ['s1', 's2', 's3'].map((id) => ({ dataset: { songCardId: id } }));
  const container = {
    querySelectorAll: () => cards,
  };
  const seen: string[] = [];
  const stop = h.mod.observeVisibleSongs(container, (id) => seen.push(id))!;
  const observer = h.FakeIntersectionObserver.instances[0];
  assert.equal(observer.options?.rootMargin, h.mod.PRECACHE_ROOT_MARGIN);
  assert.deepEqual(observer.observed, cards);

  observer.fire(['s1', 's2'], true);
  observer.fire(['s1'], true); // already unobserved in real DOM; duplicate is inert here
  observer.fire(['s3'], false);
  assert.deepEqual(seen, ['s1', 's2']);
  assert.deepEqual(observer.unobserved, [cards[0], cards[1]]);

  stop();
  assert.equal(observer.disconnected, true);
});
