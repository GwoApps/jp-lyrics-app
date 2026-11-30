'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FuriganaLine, ReadingMode, SongData } from '@/lib/types';
import {
  convertLyricsReading,
  detectCantoneseLyrics,
  normalizeReadingScheme,
} from '@/lib/lyrics-reading';
import { createPlainFuriganaLines } from '@/lib/furigana-plain';

interface UseFuriganaDeps {
  id: string;
  song: SongData | null;
  t: (key: string, params?: Record<string, string>) => string;
  /** Reading mode is a display preference: annotations are only needed when it is `furigana`. */
  readingMode: ReadingMode;
}

/**
 * Issue #520: the ~17MB dictionary is worth downloading only when annotations
 * will be shown, or when an editor can persist them for future readers.
 * Pure so the gate can be proven without a DOM test setup.
 */
export function shouldConvertFurigana(input: {
  lyricsRaw: string;
  hasServerFurigana: boolean;
  hasHanCharacters: boolean;
  hasCantoneseSuggestion: boolean;
  readingMode: ReadingMode;
  canEdit: boolean;
}): boolean {
  if (!input.lyricsRaw.trim() || input.hasServerFurigana || !input.hasHanCharacters || input.hasCantoneseSuggestion) return false;
  return input.readingMode === 'furigana' || input.canEdit;
}

export function useFurigana(deps: UseFuriganaDeps) {
  const { id, song, t, readingMode } = deps;

  const serverFurigana = useMemo<FuriganaLine[]>(() => {
    if (!song?.lyrics_furigana) return [];
    try { return JSON.parse(song.lyrics_furigana); } catch { return []; }
  }, [song]);


  // Client-side furigana (lazy-loaded from kuromoji-es CDN when needed)
  const requestedLyricsRef = useRef('');
  const [clientFuriganaState, setClientFuriganaState] = useState<{
    source: string;
    lines: FuriganaLine[];
    loading: boolean;
    error: string;
  }>({ source: '', lines: [], loading: false, error: '' });
  const lyricsRaw = song?.lyrics_raw ?? '';
  const readingScheme = normalizeReadingScheme(song?.reading_scheme);
  const hasHanCharacters = /[\u3400-\u4DBF\u4E00-\u9FFF]/.test(lyricsRaw);
  const detectedCantonese = useMemo(() => detectCantoneseLyrics(lyricsRaw), [lyricsRaw]);
  const cantoneseSuggestion = song?.permissions?.can_edit
    && readingScheme === 'ja-kana'
    && song.reading_scheme_confirmed !== 1
    && detectedCantonese.confidence === 'high'
    ? detectedCantonese
    : null;
  const readingSourceKey = `${readingScheme}\u0000${lyricsRaw}`;
  const plainFuriganaLines = useMemo(() => createPlainFuriganaLines(lyricsRaw), [lyricsRaw]);
  // Issue #280: a retry must show its loading state immediately. The effect only
  // sets `loading` after an async tick (after the stale-request cleanup window),
  // so without this the retry button stayed enabled and its spinner frozen.
  // The ref mirrors the state so the effect can drop a stale flag without a
  // setState-in-effect (which would trigger a cascading re-render).
  const [retryPending, setRetryPending] = useState(false);
  const retryPendingRef = useRef(false);
  const isCurrentClientResult = clientFuriganaState.source === readingSourceKey;
  const furiganaLoading = (isCurrentClientResult && clientFuriganaState.loading) || retryPending;
  const furiganaError = isCurrentClientResult ? clientFuriganaState.error : '';

  const furiganaLines = useMemo<FuriganaLine[]>(() => {
    // Prefer server-side pre-computed data (existing songs)
    if (serverFurigana.length > 0) return serverFurigana;
    // Fall back to client-side computed data for this exact lyrics value.
    if (clientFuriganaState.source === readingSourceKey && clientFuriganaState.lines.length > 0) {
      return clientFuriganaState.lines;
    }
    // Korean and kana can be romanized immediately without loading the Japanese tokenizer.
    return plainFuriganaLines;
  }, [serverFurigana, clientFuriganaState, readingSourceKey, plainFuriganaLines]);

  // Issue #520: opening a song in original mode (especially as a visitor)
  // must not pull the dictionary; switching to furigana mode is the new
  // trigger. Editors still convert on open so results get persisted.
  const canEdit = song?.permissions?.can_edit === true;
  const needsConversion = shouldConvertFurigana({
    lyricsRaw,
    hasServerFurigana: serverFurigana.length > 0,
    hasHanCharacters,
    hasCantoneseSuggestion: cantoneseSuggestion !== null,
    readingMode,
    canEdit,
  });
  const [furiganaRetryTick, setFuriganaRetryTick] = useState(0);
  useEffect(() => {
    if (!needsConversion) {
      // Nothing to load for this input, so a pending retry can never resolve itself.
      retryPendingRef.current = false;
      return;
    }
    const requestKey = `${id}\u0000${readingSourceKey}`;
    if (requestedLyricsRef.current === requestKey) return;
    retryPendingRef.current = false;
    requestedLyricsRef.current = requestKey;
    let cancelled = false;
    let settled = false;

    const convert = async () => {
      // Cross an async boundary so this state transition belongs to the conversion request.
      await Promise.resolve();
      if (cancelled) return;
      retryPendingRef.current = false;
      setRetryPending(false);
      setClientFuriganaState({ source: readingSourceKey, lines: [], loading: true, error: '' });
      try {
        const lines = await convertLyricsReading(lyricsRaw, readingScheme);
        if (cancelled) return;
        settled = true;
        setClientFuriganaState({ source: readingSourceKey, lines, loading: false, error: '' });
        // Persist to server so next load skips kuromoji entirely
        if (lines.length > 0 && id && canEdit) {
          fetch(`/api/songs/${id}/furigana`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              lyrics_furigana: lines,
              reading_scheme: readingScheme,
              source_lyrics: lyricsRaw,
              only_if_empty: true,
            }),
          }).catch(() => {}); // fire-and-forget
        }
      } catch (error) {
        if (cancelled) return;
        settled = true;
        console.error('Client furigana conversion failed:', error);
        setClientFuriganaState({ source: readingSourceKey, lines: [], loading: false, error: t('song.furiganaLoadFailed') });
      }
    };

    void convert();
    return () => {
      cancelled = true;
      if (!settled && requestedLyricsRef.current === requestKey) requestedLyricsRef.current = '';
    };
  }, [needsConversion, id, readingSourceKey, lyricsRaw, readingScheme, canEdit, t, furiganaRetryTick]);

  // Retry a failed client-side furigana conversion: the effect only runs once
  // per lyrics value, so clear the guard and bump the tick to re-run it.
  // `retryPending` keeps the button in its loading state until the effect has
  // actually taken over (or bailed out), so clicking retry always gives feedback.
  const retryFurigana = useCallback(() => {
    requestedLyricsRef.current = '';
    retryPendingRef.current = true;
    setRetryPending(true);
    setFuriganaRetryTick((n) => n + 1);
  }, [setFuriganaRetryTick, setRetryPending]);

  // Reset client furigana state after a reading-scheme change invalidates it.
  const resetFurigana = useCallback(() => {
    requestedLyricsRef.current = '';
    retryPendingRef.current = false;
    setRetryPending(false);
    setClientFuriganaState({ source: '', lines: [], loading: false, error: '' });
  }, [setRetryPending, setClientFuriganaState]);

  return {
    furiganaLines,
    furiganaLoading,
    furiganaError,
    retryFurigana,
    cantoneseSuggestion,
    resetFurigana,
  };
}
