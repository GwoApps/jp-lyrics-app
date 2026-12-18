'use client';

import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { useRawStoredString, useStoredPreference } from '@/lib/browser-storage';
import {
  AUTO_CACHE_LYRICS_LS_KEY,
  setPrecachingEnabled,
} from '@/lib/song-lyrics-precache';

/** Unset means the pre-existing behaviour (on); only 'false' opts out. */
export function parseAutoCacheLyrics(raw: string | null): boolean {
  return raw !== 'false';
}

/**
 * Reader-controlled "auto-cache lyrics" preference. `true` keeps the existing
 * behaviour; `false` stops every speculative lyric request (visible range,
 * hover, worker-takeover queue) without touching offline copies or direct song
 * opens. Persisted through `useStoredPreference`, so the switch is applied
 * after hydration and uploaded through the same best-effort channel as the
 * other preferences.
 */
export function useLyricsAutoCache(): readonly [boolean, Dispatch<SetStateAction<boolean>>] {
  const [enabled, setEnabled] = useStoredPreference<boolean>(
    AUTO_CACHE_LYRICS_LS_KEY,
    parseAutoCacheLyrics,
  );
  const stored = useRawStoredString(AUTO_CACHE_LYRICS_LS_KEY);
  // The library page may be mounted before the preference is known. Keep the
  // module gate closed (see song-lyrics-precache) until a value is available:
  // local storage after hydration, or the server sync event before that.
  useEffect(() => {
    if (stored !== null) setPrecachingEnabled(enabled);
  }, [enabled, stored]);

  useEffect(() => {
    const onSyncedSetting = (event: Event) => {
      const value = (event as CustomEvent<boolean>).detail;
      if (typeof value === 'boolean') setPrecachingEnabled(value);
    };
    window.addEventListener('jplrc-auto-cache-lyrics-change', onSyncedSetting);
    return () => window.removeEventListener('jplrc-auto-cache-lyrics-change', onSyncedSetting);
  }, []);

  return [enabled, setEnabled];
}
