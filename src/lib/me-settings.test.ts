import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchMeSettings } from './sync-settings.ts';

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
