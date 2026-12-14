import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveSyncSetting, SYNC_SETTINGS_LS_KEY } from './sync-settings.ts';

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
