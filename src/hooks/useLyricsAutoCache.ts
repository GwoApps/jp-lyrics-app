'use client';

import type { Dispatch, SetStateAction } from 'react';
import { useStoredPreference } from '@/lib/browser-storage';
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
  // A switch arriving from the server (settings page / another tab) must take
  // effect immediately; `useStoredPreference` re-renders on every write.
  setPrecachingEnabled(enabled);
  return [enabled, setEnabled];
}
