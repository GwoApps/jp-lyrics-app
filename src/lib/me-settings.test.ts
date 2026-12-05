import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchMeSettings, fetchMeSettingsResult } from './sync-settings.ts';

test('concurrent consumers share one GET /api/me/settings (issue #537)', async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const urls: string[] = [];
  let resolveFetch: (value: Response) => void = () => {};
  Object.defineProperty(globalThis, 'window', { value: {} as Window & typeof globalThis, configurable: true });
  globalThis.fetch = ((input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Promise<Response>((resolve) => { resolveFetch = resolve; });
  }) as typeof fetch;
  try {
    const first = fetchMeSettings();
    const second = fetchMeSettings();
    assert.equal(first, second, 'same in-flight promise is reused');
    assert.equal(urls.length, 1, 'only one network request is started');

    resolveFetch({ ok: true, json: async () => ({ settings: { theme: 'dark' }, effective_target_lang: 'ja' }) } as Response);
    const data = await Promise.all([first, second]);
    assert.deepEqual(data[0], data[1]);

    // A later call starts a fresh request; the cached result is not reused.
    const third = fetchMeSettings();
    assert.equal(urls.length, 2);
    resolveFetch({ ok: false } as Response);
    await third;
  } finally {
    globalThis.fetch = previousFetch;
    Object.defineProperty(globalThis, 'window', { value: previousWindow, configurable: true });
  }
});

test('settings read distinguishes 401 / 5xx / offline and keeps retryable dedupe (issue #625)', async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  let fetchImpl: typeof fetch = (() => Promise.resolve({} as Response)) as typeof fetch;
  Object.defineProperty(globalThis, 'window', { value: {} as Window & typeof globalThis, configurable: true });
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    get: () => fetchImpl,
    set: (v) => { fetchImpl = v; },
  });
  const json = (body: unknown, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response);

  try {
    fetchImpl = (() => Promise.resolve(json({ error: 'login_required' }, 401))) as typeof fetch;
    assert.deepEqual(await fetchMeSettingsResult(), { ok: false, reason: 'unauthenticated' });

    fetchImpl = (() => Promise.resolve(json({ error: 'boom' }, 500))) as typeof fetch;
    assert.deepEqual(await fetchMeSettingsResult(), { ok: false, reason: 'unavailable' });

    fetchImpl = (() => Promise.reject(new Error('offline'))) as typeof fetch;
    assert.deepEqual(await fetchMeSettingsResult(), { ok: false, reason: 'unavailable' });

    // Retry: one in-flight request shared by both wrappers, no stale cache.
    let calls = 0;
    fetchImpl = (() => {
      calls += 1;
      return Promise.resolve(json({ settings: { theme: 'light' } }));
    }) as typeof fetch;
    const retried = fetchMeSettingsResult();
    const legacy = fetchMeSettings();
    assert.equal(calls, 1, 'dedupe across wrappers');
    assert.deepEqual(await retried, { ok: true, data: { settings: { theme: 'light' } } });
    assert.deepEqual(await legacy, { settings: { theme: 'light' } });
  } finally {
    Object.defineProperty(globalThis, 'fetch', { value: previousFetch, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: previousWindow, configurable: true });
  }
});
