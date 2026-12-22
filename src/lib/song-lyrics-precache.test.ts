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

function harnessWithCode(codeToRun: string, options: { online?: boolean; saveData?: boolean; controller?: boolean; gateOpen?: boolean } = {}) {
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
  const listeners = new Map<string, ((event: { detail?: boolean }) => void)[]>();
  const navigator = {
    onLine: options.online !== false,
    serviceWorker,
    ...(connection ? { connection } : {}),
  };
  const window = {
    addEventListener: (type: string, fn: (event: { detail?: boolean }) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatchEvent: (event: { type: string; detail?: boolean }) => {
      for (const fn of listeners.get(event.type) ?? []) fn(event);
    },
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

  class FakeCustomEvent<T> {
    type: string;
    detail: T;
    constructor(type: string, options: { detail: T }) {
      this.type = type;
      this.detail = options.detail;
    }
  }
  const context: Context = {
    exports,
    window,
    CustomEvent: FakeCustomEvent,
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
  runInNewContext(codeToRun, context);
  // Tests that call the helpers directly have no settings bootstrap; open the
  // first-screen gate so their original assertions stay meaningful. The
  // fresh-device regression below closes it again for its own scenario.
  if (options.gateOpen !== false) {
    (exports as { unlockPrecachingForFirstScreen: () => void }).unlockPrecachingForFirstScreen();
  }
  const mod = exports as {
    precacheSongLyrics: (id: string) => void;
    observeVisibleSongs: (container: unknown, onVisible: (id: string) => void) => (() => void) | null;
    setPrecachingEnabled: (enabled: boolean) => void;
    broadcastPrecachingEnabled: (enabled: boolean) => void;
    unlockPrecachingForFirstScreen: () => void;
    PRECACHE_ROOT_MARGIN: string;
  };

  return { mod, requests, deferred, FakeIntersectionObserver, serviceWorker, window, finishAll: () => deferred.forEach((d) => d.resolve()) };
}

function harness(options: { online?: boolean; saveData?: boolean; controller?: boolean } = {}) {
  return harnessWithCode(code, options);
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


test('turning precaching off drops queued work and blocks hover/visible fetches', () => {
  const h = harness({ controller: false });
  // Cards seen before the worker takes control wait in a queue.
  h.mod.precacheSongLyrics('waiting-1');
  h.mod.setPrecachingEnabled(false);
  h.serviceWorker.gainControl();
  assert.deepEqual(h.requests, [], 'the waiting queue was cleared');
  h.mod.precacheSongLyrics('hover-1');
  assert.deepEqual(h.requests, [], 'hover prefetch is blocked');
  const cards = [{ dataset: { songCardId: 'visible-1' } }];
  const seen: string[] = [];
  h.mod.observeVisibleSongs({ querySelectorAll: () => cards }, (id) => {
    seen.push(id);
    h.mod.precacheSongLyrics(id);
  });
  h.FakeIntersectionObserver.instances[0].fire(['visible-1']);
  assert.deepEqual(seen, ['visible-1']);
  assert.deepEqual(h.requests, [], 'visible-range callback is a no-op when disabled');
});

test('the settings page toggle takes effect through the change event', () => {
  const h = harness({ controller: false });
  h.mod.precacheSongLyrics('a'); // waiting for the worker
  h.mod.broadcastPrecachingEnabled(false);
  h.serviceWorker.gainControl();
  assert.deepEqual(h.requests, [], 'the waiting request was dropped');
  h.mod.precacheSongLyrics('b');
  assert.deepEqual(h.requests, []);
  h.mod.broadcastPrecachingEnabled(true);
  h.mod.precacheSongLyrics('c');
  assert.deepEqual(h.requests, ['/api/songs/c']);
  h.finishAll();
});

test('a fresh document holds first-screen precaching until the settings read settles (issue #707)', () => {
  // Fresh module instance with a client document present: this is the real
  // fresh-device state, where the gate starts closed until the preference is
  // resolved. gateOpen:false leaves the module in its just-loaded state with a client
  // document present and no preference resolved yet.
  const fresh = harnessWithCode(code, { gateOpen: false });
  fresh.mod.broadcastPrecachingEnabled(true); // local default is on; gate still closed

  fresh.mod.precacheSongLyrics('first-screen-1');
  assert.deepEqual(fresh.requests, [], 'no speculative request before the preference is known');

  const cards = [{ dataset: { songCardId: 'first-screen-2' } }];
  fresh.mod.observeVisibleSongs({ querySelectorAll: () => cards }, (id) => fresh.mod.precacheSongLyrics(id));
  fresh.FakeIntersectionObserver.instances[0].fire(['first-screen-2']);
  assert.deepEqual(fresh.requests, [], 'visible-range precache is also held');

  // The server sync event turns the switch off before the hold is released.
  fresh.mod.broadcastPrecachingEnabled(false);
  fresh.mod.unlockPrecachingForFirstScreen();
  fresh.mod.precacheSongLyrics('first-screen-3');
  fresh.FakeIntersectionObserver.instances[0].fire(['first-screen-2']);
  assert.deepEqual(fresh.requests, [], 'a saved false keeps the gate closed after resolution');

  fresh.mod.broadcastPrecachingEnabled(true);
  fresh.mod.precacheSongLyrics('after-resolution');
  assert.deepEqual(fresh.requests, ['/api/songs/after-resolution'], 'prefetch resumes once enabled');
  fresh.finishAll();
});
