import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveSyncSetting, SYNC_SETTINGS_LS_KEY } from './sync-settings.ts';
import type { Locale } from './i18n.ts';

function withLocal(value: string | null, run: () => void) {
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  Object.defineProperty(globalThis, 'window', { value: {} as Window & typeof globalThis, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: () => value },
    configurable: true,
  });
  try { run(); } finally {
    Object.defineProperty(globalThis, 'window', { value: previousWindow, configurable: true });
    Object.defineProperty(globalThis, 'localStorage', { value: previousStorage, configurable: true });
  }
}

test('sync switch falls back to the local default when the server has no value (issue #636)', () => {
  withLocal(null, () => {
    assert.equal(resolveSyncSetting({}), 'true');
  });
  withLocal('false', () => {
    assert.equal(resolveSyncSetting({}), 'false');
  });
});

test('an explicit server value wins, including false (issue #636)', () => {
  withLocal(null, () => {
    assert.equal(resolveSyncSetting({ sync_settings: 'false' }), 'false');
  });
  withLocal('true', () => {
    assert.equal(resolveSyncSetting({ sync_settings: 'false' }), 'false');
    assert.equal(resolveSyncSetting({ sync_settings: 'true' }), 'true');
  });
  assert.equal(SYNC_SETTINGS_LS_KEY, 'jplrc-sync-settings');
});

test('lyric precache preference uses the well-known localStorage key and is syncable', async () => {
  const { SETTING_TO_LS, SYNCABLE_KEYS } = await import('./sync-settings.ts');
  assert.equal(SETTING_TO_LS.auto_cache_lyrics, 'jplrc-auto-cache-lyrics');
  assert.ok(SYNCABLE_KEYS.includes('auto_cache_lyrics'));
});

test('a server-side off switch only turns this device off and applies nothing else (issue #709)', async () => {
  const { fetchAndSyncSettings } = await import('./sync-settings.ts');
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const previousFetch = globalThis.fetch;
  const store: Record<string, string> = {};
  const applied = { theme: [] as string[], locale: [] as string[] };
  Object.defineProperty(globalThis, 'window', { value: {} as Window & typeof globalThis, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => { store[key] = value; },
    },
    configurable: true,
  });
  const response = {
    ok: true,
    status: 200,
    json: async () => ({
      settings: {
        sync_settings: 'false',
        font_size: '30',
        theme: 'light',
        reading_mode: 'original',
        auto_cache_lyrics: 'false',
        locale: 'en',
      },
      effective_target_lang: 'zh-CN',
    }),
  };
  globalThis.fetch = (() => Promise.resolve(response as Response)) as typeof fetch;
  try {
    // A fresh device has no local switch yet: the read must still happen so the
    // account-level off switch can be learned.
    const apply = {
      setTheme: (t: 'dark' | 'light') => { applied.theme.push(t); },
      setLocale: (l: Locale) => { applied.locale.push(l); },
    };
    assert.equal(await fetchAndSyncSettings(apply), null);
    assert.deepEqual(store, { [SYNC_SETTINGS_LS_KEY]: 'false' }, 'only the sync switch is written locally');
    assert.deepEqual(applied.theme, [], 'theme is not applied live');
    assert.deepEqual(applied.locale, [], 'locale is not applied live');
    assert.equal(await fetchAndSyncSettings(apply), null);
    assert.deepEqual(store, { [SYNC_SETTINGS_LS_KEY]: 'false' }, 'a local off switch short-circuits the next boot');
  } finally {
    globalThis.fetch = previousFetch;
    Object.defineProperty(globalThis, 'localStorage', { value: previousStorage, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: previousWindow, configurable: true });
  }
});


test('syncing a server auto_cache_lyrics value fires the shared change event (issue #707)', async () => {
  const { syncSettingsToLocalStorage } = await import('./sync-settings.ts');
  const previousWindow = globalThis.window;
  const previousStorage = globalThis.localStorage;
  const store: Record<string, string> = {};
  const events: { type: string; detail?: boolean }[] = [];
  Object.defineProperty(globalThis, 'window', {
    value: {
      dispatchEvent: (event: { type: string; detail?: boolean }) => { events.push(event); },
    } as unknown as Window & typeof globalThis,
    configurable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => { store[key] = value; },
    },
    configurable: true,
  });
  try {
    syncSettingsToLocalStorage({ auto_cache_lyrics: 'false' });
    assert.equal(store['jplrc-auto-cache-lyrics'], 'false');
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'jplrc-auto-cache-lyrics-change');
    assert.equal(events[0].detail, false);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: previousStorage, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: previousWindow, configurable: true });
  }
});
