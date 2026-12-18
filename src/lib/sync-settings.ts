/**
 * Client-side helpers for the cross-device sync master switch and for pulling
 * server-persisted settings into localStorage as a first-screen fast path.
 *
 * This module is client-only (guarded by `typeof window`) and shared by the
 * settings page and the AppShell bootstrap so both stay consistent about
 * which keys exist, when sync is enabled, and how a server payload is applied.
 */
'use client';

import { normalizeTheme, normalizeLocale } from './settings-utils';
import type { Locale } from './i18n';

/** LocalStorage key backing the cross-device sync master switch. */
export const SYNC_SETTINGS_LS_KEY = 'jplrc-sync-settings';

/** setting key → localStorage key, for writing a server payload into the fast path. */
export const SETTING_TO_LS: Record<string, string> = {
  theme: 'jplrc-theme',
  locale: 'jplrc-locale',
  font_size: 'jplrc-font-size',
  reading_mode: 'jplrc-reading-mode',
  romanize_furigana: 'jplrc-romanize-furigana',
  show_translation: 'jplrc-show-translation',
  follow_playing: 'jplrc-follow-playing',
  disable_video_pip: 'jplrc-disable-video-pip',
  translation_target_lang: 'jplrc-translation-target-lang',
  pip_theme: 'jplrc-pip-theme',
  auto_cache_lyrics: 'jplrc-auto-cache-lyrics',
  sync_settings: SYNC_SETTINGS_LS_KEY,
};

/**
 * The preference keys governed by the `sync_settings` master switch. The switch
 * itself is always uploaded (so it survives a device change); these keys are only
 * uploaded when sync is enabled.
 */
export const SYNCABLE_KEYS: readonly (keyof typeof SETTING_TO_LS)[] = [
  'theme',
  'locale',
  'font_size',
  'reading_mode',
  'romanize_furigana',
  'show_translation',
  'follow_playing',
  'disable_video_pip',
  'translation_target_lang',
  'pip_theme',
  'auto_cache_lyrics',
];

/** The GET /api/me/settings response shared by every client consumer. */
export interface MeSettingsResponse {
  settings?: SettingsPayload;
  effective_target_lang?: string;
}

/** A server-persisted settings payload (values are strings). */
export type SettingsPayload = Record<string, string | undefined>;

/**
 * A distinguishable result for the settings read. `unavailable` covers every
 * transient problem (5xx, timeout, offline, malformed body); `unauthenticated`
 * is reserved for an explicit 401 so only a confirmed session loss triggers
 * the login path (issue #625).
 */
export type MeSettingsResult =
  | { ok: true; data: MeSettingsResponse }
  | { ok: false; reason: 'unauthenticated' | 'unavailable' };

/**
 * One in-flight GET /api/me/settings per document. Every page that needs the
 * server settings (AppShell bootstrap, translation hook, /settings, share and
 * editor pages) awaits this same promise, so opening a page cannot fire the
 * identical request from several chunks (issue #537). PUT writes go through
 * their own channels and are deliberately not deduped here.
 *
 * Both public entry points share the same underlying request; the wrappers are
 * cached too so concurrent callers of either one observe the same promise.
 */
let meSettingsResultRequest: Promise<MeSettingsResult> | null = null;
let meSettingsRequest: Promise<MeSettingsResponse | null> | null = null;

function startMeSettingsRequest() {
  const result: Promise<MeSettingsResult> = fetch('/api/me/settings', { cache: 'no-store' })
    .then(async (res): Promise<MeSettingsResult> => {
      if (res.status === 401) return { ok: false, reason: 'unauthenticated' };
      if (!res.ok) return { ok: false, reason: 'unavailable' };
      try {
        const data = await res.json() as MeSettingsResponse;
        if (!data || typeof data !== 'object') return { ok: false, reason: 'unavailable' };
        return { ok: true, data };
      } catch {
        return { ok: false, reason: 'unavailable' };
      }
    })
    .catch((): MeSettingsResult => ({ ok: false, reason: 'unavailable' }))
    .finally(() => {
      meSettingsResultRequest = null;
      meSettingsRequest = null;
    });
  meSettingsResultRequest = result;
  meSettingsRequest = result.then((outcome) => (outcome.ok ? outcome.data : null));
}

/** Fetch settings with the failure reason preserved so callers can offer a retry. */
export function fetchMeSettingsResult(): Promise<MeSettingsResult> {
  if (typeof window === 'undefined') return Promise.resolve({ ok: false, reason: 'unavailable' });
  if (!meSettingsResultRequest) startMeSettingsRequest();
  const request = meSettingsResultRequest;
  if (!request) throw new Error('me settings request not initialized');
  return request;
}

/** Fetch the current user's settings once per document; resolves null on any failure. */
export function fetchMeSettings(): Promise<MeSettingsResponse | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (!meSettingsRequest) startMeSettingsRequest();
  const request = meSettingsRequest;
  if (!request) throw new Error('me settings request not initialized');
  return request;
}

/**
 * Whether cross-device sync is currently enabled, read from localStorage.
 * Defaults to ON to preserve the existing always-sync behaviour for users who
 * have never touched the switch.
 */
export function isSyncEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  return localStorage.getItem(SYNC_SETTINGS_LS_KEY) !== 'false';
}

/**
 * Resolve the effective sync switch for a settings map. The server value wins
 * when present — an explicit `false` must keep an already-off account off —
 * otherwise fall back to the local master switch (which defaults to on).
 * Both the form display and the save path use this so they cannot disagree.
 */
export function resolveSyncSetting(settings: { sync_settings?: string }): string {
  const serverValue = settings.sync_settings;
  return serverValue === 'true' || serverValue === 'false'
    ? serverValue
    : String(isSyncEnabled());
}

/** Set the master switch in localStorage (immediate effect). */
export function setSyncEnabled(enabled: boolean) {
  if (typeof window === 'undefined') return;
  try { localStorage.setItem(SYNC_SETTINGS_LS_KEY, String(enabled)); } catch {}
}

/** Write a settings map into the corresponding localStorage keys. */
export function syncSettingsToLocalStorage(settings: SettingsPayload) {
  if (typeof window === 'undefined') return;
  for (const [key, value] of Object.entries(settings)) {
    const lsKey = SETTING_TO_LS[key];
    if (!lsKey || value === undefined) continue;
    try { localStorage.setItem(lsKey, value); } catch {}
    if (key === 'disable_video_pip') {
      window.dispatchEvent(new CustomEvent('jplrc-disable-video-pip-change', { detail: value === 'true' }));
    }
    // Issue #707: mirror the disable_video_pip channel so a server-pushed
    // value takes effect in open tabs and on a fresh device's first screen.
    if (key === 'auto_cache_lyrics') {
      window.dispatchEvent(new CustomEvent('jplrc-auto-cache-lyrics-change', { detail: value === 'true' }));
    }
  }
}

/**
 * Merge a server settings map with the browser's current local values. Local
 * values win: the song page may have changed a preference since the last
 * upload, and copying the server map into localStorage would reverse it
 * (issue #519). Keys absent locally fall back to the server.
 */
export function mergeSettingsWithLocal(
  server: SettingsPayload,
  readLocal: (lsKey: string) => string | null,
): SettingsPayload {
  const merged: SettingsPayload = { ...server };
  for (const [key, lsKey] of Object.entries(SETTING_TO_LS)) {
    let local: string | null;
    try { local = readLocal(lsKey); } catch { local = null; }
    if (local !== null) merged[key] = local;
  }
  return merged;
}

/**
 * Apply theme + locale immediately from a settings payload so a just-fetched
 * server value is reflected without a reload. Theme needs the ThemeProvider's
 * setTheme; locale needs the I18n setLocale. No-ops when not passed (the
 * localStorage fast path alone is enough for page reloads).
 */
export function applyLiveSettings(
  settings: SettingsPayload,
  apply: { setTheme?: (t: 'dark' | 'light') => void; setLocale?: (l: Locale) => void },
) {
  if (typeof window === 'undefined') return;
  // Only apply a value when the server actually provided one, so an unset
  // preference never overwrites the user's existing browser/system default.
  if (settings.theme !== undefined) {
    apply.setTheme?.(normalizeTheme(settings.theme));
  }
  if (settings.locale !== undefined) {
    apply.setLocale?.(normalizeLocale(settings.locale) as Locale);
  }
}

/**
 * Fetch the server-persisted settings once for the current user and sync them
 * into localStorage, optionally applying theme/locale live. Used on app boot so
 * new devices / fresh sessions render with the saved preferences immediately.
 *
 * Returns the settings payload, or null on failure / when sync is disabled.
 */
export async function fetchAndSyncSettings(
  apply?: { setTheme?: (t: 'dark' | 'light') => void; setLocale?: (l: Locale) => void },
): Promise<SettingsPayload | null> {
  if (typeof window === 'undefined') return null;
  if (!isSyncEnabled()) return null;
  try {
    const data = await fetchMeSettings();
    if (!data) return null;
    const settings: SettingsPayload = data.settings ?? {};
    // The switch itself always comes from the server so a fresh device learns
    // that sync was turned off elsewhere. Mirror only the switch and stop: the
    // remaining keys are stale leftovers and must not overwrite this device's
    // local/system defaults (issue #709).
    if (settings.sync_settings === 'false') {
      setSyncEnabled(false);
      return null;
    }
    // Do not persist a new locale ahead of its dictionary. The provider
    // updates localStorage and the SSR cookie together after it can render.
    if (apply?.setLocale) {
      const local = { ...settings };
      delete local.locale;
      syncSettingsToLocalStorage(local);
    } else {
      syncSettingsToLocalStorage(settings);
    }
    applyLiveSettings(settings, apply ?? {});
    return settings;
  } catch {
    return null;
  }
}
