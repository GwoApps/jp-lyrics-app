/**
 * BCP-47 language tags of the song shown by `/songs/[id]` and its child pages.
 *
 * The root layout needs them to pick Google Font families, but it sits above the
 * song route's data. Pages publish the tags they already loaded here so the
 * stylesheet never has to re-fetch the whole song just to inspect two fields.
 */
'use client';

import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { sourceLyricsLang } from './lyrics-reading.ts';
import { resolveTranslationLang } from './target-lang.ts';

let currentTags: readonly (string | null)[] | null = null;
const listeners = new Set<() => void>();

function publish(tags: readonly (string | null)[] | null) {
  if (currentTags === tags) return;
  currentTags = tags;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

const getSnapshot = () => currentTags;
const getServerSnapshot = () => null;

/** Read the song tags as an effect dependency; the store is render-safe. */
export function useSongFontTags(): readonly (string | null)[] | null {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/** Minimal shape shared by every song payload (detail, share, edit). */
export interface SongFontSource {
  reading_scheme?: unknown;
  lyrics_translation_lang?: string | null;
}

/** Tags of the languages a song can put on screen. */
export function songFontTags(song: SongFontSource): readonly (string | null)[] {
  return [
    sourceLyricsLang(song.reading_scheme),
    resolveTranslationLang(song.lyrics_translation_lang),
  ];
}

/**
 * Publish the loaded song's tags while mounted. `null` clears them when the
 * page unmounts or has no song data. Effects keep the write off the render path.
 */
export function usePublishSongFontTags(song: SongFontSource | null | undefined) {
  const sourceLanguage = song ? sourceLyricsLang(song.reading_scheme) : null;
  const translationLanguage = song ? resolveTranslationLang(song.lyrics_translation_lang) : null;
  const tags = useMemo(
    () => sourceLanguage === null ? null : [sourceLanguage, translationLanguage] as const,
    [sourceLanguage, translationLanguage],
  );
  useEffect(() => {
    publish(tags);
    return () => { if (currentTags === tags) publish(null); };
  }, [tags]);
}
