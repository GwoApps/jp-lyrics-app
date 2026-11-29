'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import type { FuriganaLine, ReadingMode, ReadingScheme, SongData } from '@/lib/types';
import type { SyncStage } from '@/lib/lyrics-fetcher';
import type { ProviderStage } from '@/lib/lyrics-provider/types';
import { mapTimelineTimestamps, parseLrc } from '@/lib/lrc';
import type { SpotifyState } from './useSpotifySync';
import type { TranslationProgress } from '@/lib/translation-stream';
import { useI18n } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';

import type { CantoneseDetectionResult } from '@/lib/lyrics-reading';
import { copyToClipboard } from '@/lib/clipboard';
import { useReadingPreferences } from './useReadingPreferences';
import { useImport } from './useImport';
import { useTranslation } from './useTranslation';
import { useSync } from './useSync';
import { matchSong, type SongMatchPurpose } from '@/lib/match-song';
import { updateReadingScheme } from '@/lib/reading-scheme';
import { usePiP } from './usePiP';
import { useFurigana } from './useFurigana';
import { useLyricsEntityRepair } from './useLyricsEntityRepair';
import type { ImportAlertState, ImportReviewState } from './models';
import type { LyricsDiff } from '@/lib/lyrics-diff';

// Extract the language-independent error code from a failed write response.
// Network errors and non-JSON bodies surface as `undefined`.
const readErrorCode = async (res: Response): Promise<string | undefined> => {
  try {
    const body = await res.json();
    return typeof body?.error === 'string' ? body.error : undefined;
  } catch {
    return undefined;
  }
};

// Map a `DELETE /api/songs/[id]` error code to an existing dictionary key.
// Everything unmapped falls back to the generic delete failure — raw error
// strings are never surfaced.
const deleteFailureMessageKey = (code: string | undefined): string => {
  const keyMap: Record<string, string> = {
    login_required: 'home.errorLoginRequired',
    unauthorized: 'home.errorLoginRequired',
    forbidden: 'home.errorForbidden',
    song_not_found: 'song.notFound',
  };
  return (code ? keyMap[code] : undefined) ?? 'home.deleteFailed';
};

interface ToastState {
  type: 'success' | 'error' | 'info';
  msg: string;
  actionLabel?: string;
  onAction?: () => void;
}

export interface UseSongDataReturn {
  song: SongData | null;
  loading: boolean;
  loadError: boolean;
  retryLoad: () => void;
  refreshSong: (translationLang?: string) => Promise<SongData | undefined>;
  syncLines: ReturnType<typeof parseLrc>;
  furiganaLines: FuriganaLine[];
  translations: string[];
  hasTranslation: boolean;
  // The stored cache is in a recorded language other than the current target
  // language (issue #281) — it is shown, but does not count as coverage.
  translationLangMismatch: boolean;
  /** Recorded language of the stored translation, or null when unrecorded. */
  storedTranslationLang: string | null;
  // Number of lyric lines still missing a translation in the current target
  // language (used to surface partial translations and offer a resume entry).
  untranslatedCount: number;
  // Number of lyric lines that have a non-empty translation in that language.
  translatedCount: number;
  showTranslation: boolean;
  setShowTranslation: React.Dispatch<React.SetStateAction<boolean>>;
  disableVideoPiP: boolean;
  translating: boolean;
  // True briefly after a cancellation/error while the client re-reads the
  // server's final persisted result to show a reliable coverage number.
  translationSaving: boolean;
  translationError: string | null;
  translationProgress: TranslationProgress | null;
  /** Opaque preparation stage reported by the server before streaming starts
   *  (e.g. glossary extraction) — surfaced to the user as a generic
   *  "preparing" notice, never the internal stage name (issue #172). */
  translationStage: string | null;
  translationReasoning: string;
  showTranslationReasoning: boolean;
  setShowTranslationReasoning: (show: boolean) => void;
  toggleTranslationReasoning: () => void;
  hasSavedReasoning: boolean;
  openSavedReasoning: () => void;
  copyReasoning: () => Promise<void>;
  exportReasoning: () => void;
  dismissTranslationError: () => void;
  clearReasoning: () => Promise<void>;
  handleTranslate: (force?: boolean) => Promise<void>;
  cancelTranslate: () => void;
  /** Effective target language for translation (user setting → global default). */
  targetLang: string | null;
  /** The user's own translation-target override ('' when using the system default). */
  targetLangOverride: string;
  /** Persist a new translation target language and refresh the effective value. */
  setTargetLang: (code: string) => Promise<void>;
  /** BCP-47 tags with a stored cache for this song (ISSUE #485). */
  availableTranslationLangs: string[];
  furiganaLoading: boolean;
  furiganaError: string;
  retryFurigana: () => void;
  lineTimestamps: (number | null)[];
  syncing: boolean;
  /** Current lyrics source being queried during a sync (SSE stage), for the progress line. */
  syncStage: SyncStage | ProviderStage | null;
  /** Abort the in-flight sync fetch (cancel button next to the spinner). */
  cancelSync: () => void;
  importing: boolean;
  copied: boolean;
  readingMode: ReadingMode;
  setReadingMode: React.Dispatch<React.SetStateAction<ReadingMode>>;
  romanizeFurigana: boolean;
  setRomanizeFurigana: React.Dispatch<React.SetStateAction<boolean>>;
  cantoneseSuggestion: CantoneseDetectionResult | null;
  setSongReadingScheme: (scheme: ReadingScheme) => Promise<void>;
  dismissCantoneseSuggestion: () => Promise<void>;
  /** The stored lyrics still carry provider HTML entities and the owner is being asked (issue #428). */
  lyricsEntityRepair: {
    needsRepair: boolean;
    repairing: boolean;
    repair: () => Promise<void>;
    decline: () => void;
  };
  debug: boolean;
  setDebug: React.Dispatch<React.SetStateAction<boolean>>;
  deleteConfirm: boolean;
  setDeleteConfirm: React.Dispatch<React.SetStateAction<boolean>>;
  /** A DELETE request is in flight — disables the confirm dialog actions. */
  deleting: boolean;
  /** Localized reason the last delete attempt failed, shown inside the dialog. */
  deleteError: string | null;
  importAlert: ImportAlertState | null;
  setImportAlert: React.Dispatch<React.SetStateAction<ImportAlertState | null>>;
  importReview: ImportReviewState | null;
  setImportReview: React.Dispatch<React.SetStateAction<ImportReviewState | null>>;
  confirmImportReview: () => Promise<void>;
  fontSize: number;
  setFontSize: React.Dispatch<React.SetStateAction<number>>;
  toast: ToastState | null;
  /** Server-side "now playing" match: returns the best DB song for a Spotify track
   *  (or null), fetching only the winning candidate instead of the full list.
   *  `excludeId` skips the song rendered on this page (the "other song" match). */
  matchSong: (track: { id?: string; name: string; artist: string }, excludeId?: string, purpose?: SongMatchPurpose) => Promise<{
    id: string; title: string; artist: string; spotify_track_id?: string | null;
  } | null>;
  handleSync: () => Promise<void>;
  lowConfidenceSync: { source: string; confidence: number; lines: number; lrc: string; candidate: string; diff?: LyricsDiff; match?: ImportReviewState['match'] } | null;
  confirmLowConfidenceSync: () => void;
  cancelLowConfidenceSync: () => void;
  plainHitSync: { source: string; confidence: number; plain: string; candidate: string; diff?: LyricsDiff; match?: ImportReviewState['match'] } | null;
  confirmPlainSync: () => void;
  cancelPlainSync: () => void;
  diffConfirm: { source: string; confidence: number; diff: LyricsDiff; candidate: string } | null;
  confirmDiffSync: () => void;
  cancelDiffSync: () => void;
  handleDelete: () => void;
  confirmDelete: () => Promise<void>;
  handleCopy: (mode?: 'original' | 'translation') => Promise<void>;
  handleImportPlaying: (spotify: SpotifyState | null) => Promise<void>;
  openPiP: (
    furiganaLines: FuriganaLine[],
    song: SongData | null,
    highlightLine: number,
    pipWindowRef: React.MutableRefObject<Window | null>,
    timestamps?: (number | null)[],
  ) => Promise<void>;
  showToast: (type: 'success' | 'error' | 'info', msg: string, actionLabel?: string, onAction?: () => void) => void;
}

export function useSongData(id: string): UseSongDataReturn {
  const router = useRouter();
  const { t } = useI18n();
  // Issue #374: the PiP palette is its own setting, but a 'system' preference
  // resolves against the main theme — so PiP still needs the live main theme.
  const { theme } = useTheme();
  const {
    readingMode, setReadingMode,
    romanizeFurigana, setRomanizeFurigana,
    showTranslation, setShowTranslation,
    disableVideoPiP,
    debug, setDebug,
    fontSize, setFontSize,
  } = useReadingPreferences();

  const [song, setSong] = useState<SongData | null>(null);
  const [loading, setLoading] = useState(true);
  // Only the newest song request may apply its result: the language reproject
  // (issue #551) can finish before the initial unprojected fetch it replaces.
  const songRequestSeqRef = useRef(0);
  // The language the mount request actually used (null = unprojected).
  const mountLangRef = useRef<string | null | undefined>(undefined);
  // Kept in a ref so refreshSong/fetchSong stay stable (useTranslation calls
  // them from its own callbacks; changing identity would restart effects).
  const targetLangRef = useRef<string | null>(null);
  // True when the detail fetch failed for a retryable reason (HTTP 5xx/429 or
  // network/timeout). A 404 (genuinely absent song) keeps `song=null` and is
  // shown as "not found" — distinct from a load error.
  const [loadError, setLoadError] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((type: 'success' | 'error' | 'info', msg: string, actionLabel?: string, onAction?: () => void) => {
    // Clear any pending timer from a previous toast so it cannot dismiss the new one early.
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ type, msg, actionLabel, onAction });
    // Action toasts stay longer so the user has time to react.
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, actionLabel ? 8000 : 3000);
  }, []);

  const dismissToast = useCallback(() => setToast(null), []);

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
  }, []);

  // ── Sub-hooks ───────────────────────────────────────────
  const {
    importing, importAlert, setImportAlert, importReview, setImportReview,
    confirmImportReview, handleImportPlaying,
  } = useImport({ showToast, t });

  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Persist font size

  // Derived
  const {
    furiganaLines, furiganaLoading, furiganaError, retryFurigana,
    cantoneseSuggestion, resetFurigana,
  } = useFurigana({ id, song, t, readingMode });
  const lineTimestamps = useMemo(() => {
    if (!song || !furiganaLines.length) return [] as (number | null)[];
    const renderedRows = furiganaLines.map((line) => line.segments.map((segment) => segment.text).join(''));
    return mapTimelineTimestamps(renderedRows, song.lyrics_raw || '', song.lyrics_synced || '');
  }, [song, furiganaLines]);

  const updateReadingPreference = useCallback(async (payload: {
    reading_scheme?: ReadingScheme;
    reading_scheme_confirmed: boolean;
  }) => {
    const updated = await updateReadingScheme(id, payload);
    resetFurigana();
    setSong(updated);
  }, [id, resetFurigana]);

  const setSongReadingScheme = useCallback(async (scheme: ReadingScheme) => {
    try {
      await updateReadingPreference({ reading_scheme: scheme, reading_scheme_confirmed: true });
      showToast('success', t(scheme === 'yue-jyutping' ? 'song.jyutpingEnabled' : 'song.japaneseReadingEnabled'));
    } catch {
      showToast('error', t('song.readingSchemeUpdateFailed'));
    }
  }, [showToast, t, updateReadingPreference]);

  const dismissCantoneseSuggestion = useCallback(async () => {
    try {
      await updateReadingPreference({ reading_scheme_confirmed: true });
    } catch {
      showToast('error', t('song.readingSchemeUpdateFailed'));
    }
  }, [showToast, t, updateReadingPreference]);

  // Refresh song data (e.g. after request-public). Resolves with the fresh
  // song payload (or undefined on failure) so callers can compute derived
  // numbers synchronously without relying on async state propagation.
  const refreshSong = useCallback(async (translationLang?: string) => {
    try {
      // ISSUE #485: the requested translation language is a view parameter,
      // not a different song — the API projects that language's cache onto the
      // legacy fields the client already reads.
      const lang = translationLang ?? targetLangRef.current;
      const url = `/api/songs/${id}${lang ? `?translation_lang=${encodeURIComponent(lang)}` : ''}`;
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        setSong(data);
        return data;
      }
    } catch (error) {
      console.error('刷新歌曲数据失败', error);
    }
    return undefined;
  }, [id]);

  // Issue #428: the HTML-entity repair is an edit of user-visible lyrics, so it
  // is offered here and never applied by itself (no startup sweep, no script).
  const lyricsEntityRepair = useLyricsEntityRepair({ id, song, refreshSong, showToast, t });

  // ── Translation sub-hook ────────────────────────────────
  const {
    translations, hasTranslation, translationLangMismatch, storedTranslationLang,
    untranslatedCount, translatedCount,
    translating, translationSaving, translationError, translationProgress,
    translationStage, translationReasoning, showTranslationReasoning,
    setShowTranslationReasoning, toggleTranslationReasoning, hasSavedReasoning,
    openSavedReasoning, copyReasoning, exportReasoning, dismissTranslationError, clearReasoning,
    handleTranslate, cancelTranslate, targetLang, targetLangOverride, setTargetLang, availableTranslationLangs,
    seedFromLoad,
  } = useTranslation({
    id, song, furiganaLinesLength: furiganaLines.length, showTranslation,
    setShowTranslation, showToast, dismissToast, t, refreshSong, setSong,
  });

  // Keep the latest effective target language in a ref so the stable song
  // fetchers always project the right per-language cache (ISSUE #485).
  useEffect(() => {
    targetLangRef.current = targetLang;
  }, [targetLang]);

  // Issue #331: PiP follows the same "show translation" preference as the main
  // lyric list — no separate switch. `undefined` keeps PiP source-only when the
  // preference is off or nothing has been translated yet; the partial-coverage
  // placeholder then mirrors the detail page (`showUntranslatedHint`).
  const { openPiP } = usePiP({
    fontSize, theme, readingMode, romanizeFurigana, song, furiganaLines, lineTimestamps,
    disableVideoPiP,
    translationLines: showTranslation && hasTranslation ? translations : undefined,
    // A wrong-language cache still renders its lines, so the "not translated"
    // placeholder would contradict them (issue #281).
    showUntranslatedHint: untranslatedCount > 0 && !translationLangMismatch,
    showToast, t,
  });

  // Fetch the single song. Distinguishes a genuine 404 (song absent) from
  // every other failure (HTTP 5xx/429, network or timeout). Pure fetch — no
  // setState — so callers can apply the result inside a promise `.then`
  // callback (avoids synchronous setState in an effect).
  const fetchSong = useCallback(async (translationLang?: string): Promise<{ data?: SongData; notFound?: boolean }> => {
    if (!id) return {};
    try {
      const lang = translationLang ?? targetLangRef.current;
      const url = `/api/songs/${id}${lang ? `?translation_lang=${encodeURIComponent(lang)}` : ''}`;
      const res = await fetch(url);
      if (res.status === 404) return { notFound: true };
      if (!res.ok) return {};
      const data = await res.json() as SongData;
      return { data };
    } catch {
      // Network failure / timeout / invalid body — retryable.
      return {};
    }
  }, [id]);

  // Apply the fetched result to state. Called from promise `.then` callbacks
  // (mount + retry) so setState never runs synchronously inside an effect.
  const applySongResult = useCallback((result: { data?: SongData; notFound?: boolean }) => {
    if (result.notFound) {
      setLoadError(false);
      setSong(null);
      return;
    }
    const data = result.data;
    if (!data) {
      setLoadError(true);
      return;
    }
    setLoadError(false);
    setSong(data);
    if (data.lyrics_translation_reasoning) {
      seedFromLoad(data);
    }
  }, [seedFromLoad]);

  // ── Sync sub-hook ──────────────────────────────────────
  const {
    syncLines, syncing, syncStage,
    lowConfidenceSync, confirmLowConfidenceSync, cancelLowConfidenceSync,
    plainHitSync, confirmPlainSync, cancelPlainSync,
    diffConfirm, confirmDiffSync, cancelDiffSync,
    handleSync, cancelSync,
  } = useSync({
    id, song, setSong, setImportAlert, fetchSong, applySongResult, showToast, t,
  });

  // Retry entry for the error state: re-runs the exact same fetch as mount.
  const retryLoad = useCallback(() => {
    setLoading(true);
    void fetchSong().then((result) => { applySongResult(result); setLoading(false); });
  }, [fetchSong, applySongResult]);

  // Fetch the single song on mount. The previous full public-song list fetch
  // was removed — the detail page no longer needs the entire catalogue for a
  // single "now playing" match; callers use `matchSong` on demand instead.
  // ISSUE #551: the target language is still resolving from /api/me/settings
  // at this point, so the first request has no `translation_lang`. The effect
  // below re-projects the song once that language is known; both requests use
  // this same fetch/apply path so no extra request is stacked on #537's dedup.
  useEffect(() => {
    if (!id) return;
    // Capture the language the mount request actually used. If settings resolve
    // first, this includes the projection and no follow-up request is needed.
    const mountLang = targetLangRef.current;
    mountLangRef.current = mountLang;
    const seq = ++songRequestSeqRef.current;
    void fetchSong(mountLang ?? undefined).then((result) => {
      if (seq === songRequestSeqRef.current) applySongResult(result);
      setLoading(false);
    });
  }, [id, fetchSong, applySongResult]);

  // ISSUE #551: on first load `targetLangRef` is null while useTranslation is
  // awaiting the shared /api/me/settings request, so the mount fetch falls back
  // to the legacy columns (last writer's language). Re-project the song as soon
  // as that first language resolves. `setTargetLang` already refetches on an
  // explicit switch, so only the initial resolution gets a follow-up request.
  const initialLangSyncRef = useRef<string | null>(null);
  useEffect(() => {
    if (!id || !targetLang || initialLangSyncRef.current === id) return;
    initialLangSyncRef.current = id;
    if (mountLangRef.current === targetLang) return; // mount fetch already projected
    const seq = ++songRequestSeqRef.current;
    void fetchSong(targetLang).then((result) => {
      if (seq === songRequestSeqRef.current) applySongResult(result);
    });
  }, [id, targetLang, fetchSong, applySongResult]);

  const handleDelete = useCallback(() => {
    if (!song) return;
    setDeleteError(null);
    setDeleteConfirm(true);
  }, [song]);

  // Destructive and irreversible: a failed DELETE must never look like a
  // success. The dialog stays open with an inline, localized reason
  // (issue #395) so the user can retry instead of being bounced home.
  const confirmDelete = useCallback(async () => {
    if (!song || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch(`/api/songs/${id}`, { method: 'DELETE' });
      if (res.ok) {
        setDeleteConfirm(false);
        showToast('success', t('home.deleted'));
        setTimeout(() => router.push('/'), 800);
        return;
      }
      setDeleteError(t(deleteFailureMessageKey(await readErrorCode(res))));
    } catch {
      // Network failure / timeout / connection reset — retryable as-is.
      setDeleteError(t('song.networkErrorAlert'));
    } finally {
      setDeleting(false);
    }
  }, [id, song, deleting, router, t, showToast]);

  const handleCopy = useCallback(async (mode: 'original' | 'translation' = 'original') => {
    if (!song) return;
    let text: string;
    if (mode === 'translation') {
      const lines = translations.filter((tr) => tr.trim() !== '');
      if (lines.length === 0) {
        showToast('error', t('song.copyTranslationEmpty'));
        return;
      }
      text = lines.join('\n');
    } else {
      text = song.lyrics_raw || furiganaLines.map(l => l.segments.map(s => s.text).join('')).join('\n');
    }
    const ok = await copyToClipboard(text);
    if (!ok) {
      showToast('error', t('song.copyFailed'));
      return;
    }
    setCopied(true);
    showToast('success', t('share.copied'));
    setTimeout(() => setCopied(false), 2000);
  }, [song, furiganaLines, translations, t, showToast]);



  return {
    song,
    loading,
    loadError,
    retryLoad,
    refreshSong,
    syncLines,
    furiganaLines,
    translations,
    hasTranslation,
    translationLangMismatch,
    storedTranslationLang,
    untranslatedCount,
    translatedCount,
    showTranslation,
    setShowTranslation,
    disableVideoPiP,
    translating,
    translationSaving,
    translationError,
    translationProgress,
    translationStage,
    translationReasoning,
    showTranslationReasoning,
    setShowTranslationReasoning,
    toggleTranslationReasoning,
    hasSavedReasoning,
    openSavedReasoning,
    copyReasoning,
    exportReasoning,
    dismissTranslationError,
    clearReasoning,
    handleTranslate,
    cancelTranslate,
    targetLang,
    targetLangOverride,
    setTargetLang,
    availableTranslationLangs,
    furiganaLoading,
    furiganaError,
    retryFurigana,
    lineTimestamps,
    syncing,
    syncStage,
    cancelSync,
    importing,
    copied,
    readingMode,
    setReadingMode,
    romanizeFurigana,
    setRomanizeFurigana,
    cantoneseSuggestion,
    setSongReadingScheme,
    dismissCantoneseSuggestion,
    lyricsEntityRepair,
    debug,
    setDebug,
    deleteConfirm,
    setDeleteConfirm,
    deleting,
    deleteError,
    importAlert,
    setImportAlert,
    importReview,
    setImportReview,
    confirmImportReview,
    fontSize,
    setFontSize,
    toast,
    matchSong,
    handleSync,
    lowConfidenceSync,
    confirmLowConfidenceSync,
    cancelLowConfidenceSync,
    plainHitSync,
    confirmPlainSync,
    cancelPlainSync,
    diffConfirm,
    confirmDiffSync,
    cancelDiffSync,
    handleDelete,
    confirmDelete,
    handleCopy,
    handleImportPlaying,
    openPiP,
    showToast,
  };
}
