'use client';

import ArtistLinks from '@/components/ArtistLinks';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, useCallback } from 'react';
import { useRouter, useParams, useSearchParams } from 'next/navigation';
import { useTransitionRouter } from '@/components/navigation/ViewTransitions';
import Link from 'next/link';
import { MicVocal, RefreshCw, Bug, Clock3, Pencil, Trash2, ArrowLeft, Minus, Plus, Download, HardDriveDownload, Loader2, ExternalLink, PictureInPicture, Maximize2, Repeat, Copy, Check, Languages, ChevronDown, CornerDownRight, ListOrdered, Share2, Info, X, Palette, SlidersHorizontal, FlaskConical, Tags } from 'lucide-react';
import ConfirmDialog, { ARTIST_LINK_MARKER, artistLinkedDialogBody } from '@/components/ConfirmDialog';
import CoverImage from '@/components/CoverImage';
import FuriganaLineView from '@/components/FuriganaLine';
import LyricsDotGrid, { DEFAULT_DOT_GRID_PARAMS, type DotGridParams } from '@/components/LyricsDotGrid';
import LyricsDotParamsPanel from '@/components/LyricsDotParamsPanel';
import { useSpectrumCapture } from '@/hooks/useSpectrumCapture';
import ExperimentsPanel from '@/components/ExperimentsPanel';
import Toast from '@/components/Toast';
import TranslationStatusOverlay from '@/components/TranslationStatusOverlay';
import SyncStatusOverlay from '@/components/SyncStatusOverlay';
import SongTopStatusStack, { StatusLayer } from '@/components/SongTopStatusStack';
import { ToolbarMenu, buildReadingMenuItems, type ToolbarMenuItem } from '@/components/song/ToolbarMenu';
import { MobileMenu } from '@/components/song/MobileMenu';
import FuriganaLineDialog from '@/components/song/FuriganaLineDialog';
import GoToLineDialog from '@/components/song/GoToLineDialog';
import FavoriteCategoriesDialog from '@/components/home/FavoriteCategoriesDialog';
import LyricsDiffPreview from '@/components/song/LyricsDiffPreview';
import DownloadDialog from '@/components/song/DownloadDialog';
import ImmersiveLyricsControls from '@/components/song/ImmersiveLyricsControls';
import LyricTimeAxis from '@/components/song/LyricTimeAxis';
import SongPlayer from '@/components/song/SongPlayer';
import SongPlaybackStatus from '@/components/song/SongPlaybackStatus';
import MeterDice from '@/components/song/MeterDice';
import { getOddDiceMap, getOddDiceGlowIntensity, ODD_DICE_GLOW_WINDOWS } from '@/lib/odd-dice';
import { useSimulatedPlayback } from '@/hooks/useSimulatedPlayback';
import { previewTimeline } from '@/lib/simulated-playback';
import Dialog from '@/components/ui/dialog';
import { isEmptyAfterTrim } from '@/lib/lyrics-export';
import { emptyLyricsReason, hasLyricsContent } from '@/lib/empty-lyrics';
import SpotifyLoginButton from '@/components/SpotifyLoginButton';
import { useI18n } from '@/lib/i18n';
import { fmtMs, fmtTime, findActiveLine } from '@/lib/lrc';
import { targetLangDisplay } from '@/lib/target-lang';
import { useSongData } from '@/hooks/useSongData';
import { useLyricRangeSelection } from '@/hooks/useLyricRangeSelection';
import { useSpotifySync } from '@/hooks/useSpotifySync';
import { useImmersiveLyrics } from '@/hooks/useImmersiveLyrics';
import { animateSmoothScroll, cancelSmoothScroll, earliestTimedLyricMs } from '@/lib/scroll-ease';
import { centeredLyricScrollTop } from '@/lib/immersive-lyrics';
import { isSameSpotifyTrack } from '@/lib/match';
import { trackIdentity } from '@/lib/spotify-seek-override';
import type { CoverColor } from '@/lib/cover-color';
import type { CoverPalette } from '@/lib/cover-color';
import { useCoverTheme } from '@/hooks/useCoverPalette';
import { useCachedSongCover, cacheSongCover, clearCachedSongPalette } from '@/lib/song-cover-cache';
import { useCachedSong } from '@/lib/song-list-cache';
import { useSongOfflineStatus } from '@/lib/offline-copies';
import type { FuriganaLine } from '@/lib/types';
import { useAuthSession } from '@/lib/auth-session';
import { useStoredPreference } from '@/lib/browser-storage';
import type { SyncRefs } from '@/hooks/useSpotifySync';
import { LYRICS_SOURCE_KEYS } from '@/lib/lyrics-source';
import { copyToClipboard } from '@/lib/clipboard';
import { glossaryLangOf, parseLyricsGlossary } from '@/lib/lyrics-glossary';
import { getPiPCapabilities } from '@/lib/pip-support';
import { formatDbDateTime } from '@/lib/db-time';
import { resolveSharedLyricLine, sourceLineVisibleNumber, visibleLineNumbersForSource } from '@/lib/shared-line';
import { copySelectedLyrics, lyricSelectionQuery } from '@/lib/lyric-range';
import {
  clampLineIndex, isLineCopyShortcut, isLineNavigationShortcut,
  NATIVE_SCROLL_KEYS, readingViewOwnsKey,
} from '@/lib/lyrics-keyboard-nav';
import InitialLyrics, { useInitialLyrics } from '@/components/song/InitialLyrics';
import { usePublishSongFontTags } from '@/lib/song-font-tags';

const LYRIC_NUMBERS_STORAGE_KEY = 'jplrc-show-visible-line-numbers';

/** Reusable button class builder */
function btnCls(active?: boolean, variant?: 'danger') {
  const base = 'inline-flex items-center justify-center rounded-xl transition-colors disabled:opacity-50';
  const size = 'h-11 w-11 sm:h-8 sm:w-8 sm:rounded-md';
  const colors = variant === 'danger'
    ? 'text-[var(--destructive)] bg-[var(--destructive)]/10 hover:bg-[var(--destructive)]/20'
    : active
      ? 'song-accent-button song-accent-button--active'
      : 'song-accent-button';
  return `${base} ${size} ${colors}`;
}


/**
 * Build the lyric preview block shown inside the low-confidence / plain-text
 * sync confirmation dialogs so the user sees exactly what they are about to
 * accept (source, confidence, line count and the first few lines).
 */
function SyncCandidatePreview({
  sourceLabel,
  confidence,
  lines,
  text,
}: {
  sourceLabel: string;
  confidence: number;
  lines: number;
  text: string;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const previewLines = text
    .split('\n')
    .map((line) => line.replace(/^\[\d{2}:\d{2}(?:\.\d{1,3})?\]\s*/g, '').trim())
    .filter((line) => line && !/^\[[a-z]+:[^\]]*\]$/i.test(line));
  const total = previewLines.length;
  // Show all lines once expanded; otherwise default to a compact 6-line preview
  // so the user can review the full candidate before the destructive write-back.
  const shown = expanded ? previewLines : previewLines.slice(0, 6);
  return (
    <>
      <div className="preview-meta">
        {t('song.syncCandidatePreview', { source: sourceLabel, confidence: String(confidence), lines: String(lines) })}
      </div>
      <div className="preview-lines">{shown.join('\n')}{!expanded && total > 6 ? '\n…' : ''}</div>
      {total > 6 && (
        <button
          type="button"
          className="preview-toggle"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded
            ? t('song.syncCandidatePreviewCollapse')
            : t('song.syncCandidatePreviewExpand', { count: String(total) })}
        </button>
      )}
    </>
  );
}

/** HSL saturation gives vibrant cover art a gentler ambient-light profile. */
function colorSaturation({ r, g, b }: CoverColor) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const lightness = (max + min) / 2;
  if (max === min) return 0;
  return (max - min) / (1 - Math.abs(2 * lightness - 1));
}

/** Relative luminance lets ambient light remain visible across dark covers without letting bright art bloom. */
function colorLuminance({ r, g, b }: CoverColor) {
  const linear = (channel: number) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

const subscribeStaticCapability = () => () => {};
const getDocumentPiPSupport = () => getPiPCapabilities().document;
const getVideoPiPSupport = () => getPiPCapabilities().video && getPiPCapabilities().canvasCapture;

/** Normalizes source output to a restrained range: dim art gets a modest lift, bright art is capped. */
function ambientBrightness(color: CoverColor) {
  return clamp(1.14 - colorLuminance(color) * 0.46, 0.82, 1.12);
}

/** RGB separation determines whether a second palette colour can read as a distinct light. */
function colorDistance(a: CoverColor, b: CoverColor) {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

export default function SongViewPage() {
  const router = useRouter();
  const transitionRouter = useTransitionRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const { t, bcp47 } = useI18n();
  const id = params?.id as string;
  // Issue #566: whether this song's own payload is cached for offline reading.
  const offlineStatus = useSongOfflineStatus(id ? [id] : []);
  // Post-hydration only: sessionStorage is invisible to the server (issue #419).
  const cachedSong = useCachedSong(id);

  // Data + handlers hook
  const data = useSongData(id);
  const initialLyrics = useInitialLyrics();
  usePublishSongFontTags(data?.song ?? { reading_scheme: initialLyrics?.lang, lyrics_translation_lang: null });
  const [showSyncConfirm, setShowSyncConfirm] = useState(false);
  // Best existing lyric page for manual viewing (including this page when a
  // different Spotify release uses the same title/artist). Never drives sync.
  // Resolved by the lightweight endpoint, without downloading the catalogue.
  const [otherSongMatch, setOtherSongMatch] = useState<{
    id: string; title: string; artist: string; spotify_track_id?: string | null;
  } | null>(null);
  const lyricsRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);
  // Serialize device-wide seeks: response order must match execution order.
  const seekQueueRef = useRef<Promise<void>>(Promise.resolve());
  const seekContextRef = useRef({ active: false, songId: id, trackKey: '' });

  // Mutable ref bag for the rAF sync loop (avoids stale closures)
  const songInfoCloseRef = useRef<HTMLButtonElement>(null);
  const syncRefs = useRef<SyncRefs>({
    songTitle: '',
    songArtist: '',
    spotifyTrackId: null,
    furiganaLines: [],
    lineTimestamps: [],
    debug: false,
    followPlaying: true,
    matchSong: null,
    currentSongId: id,
    currentUserEmail: '',
    immersiveLyrics: false,
    shouldFollowLyrics: () => true,
  });

  // Cached login state renders immediately; useAuthSession revalidates it on every entry.
  const { session } = useAuthSession();
  const currentUserEmail = session?.user?.email || '';
  const isAdmin = session?.user?.isAdmin === true;
  const spotifyConnected = session ? session.spotify.connected : null;

  const [playerExpanded, setPlayerExpanded] = useState(false);
  // Admin publish/unpublish runs inline on the detail header (see setSongVisibility).
  const [visibilityBusy, setVisibilityBusy] = useState(false);
  // Line index whose reading is being corrected in the single-line dialog (null = closed).
  const [correctLine, setCorrectLine] = useState<number | null>(null);
  const preview = useMemo(() => previewTimeline(data.lineTimestamps, data.furiganaLines, data.song?.spotify_duration_ms),
    [data.lineTimestamps, data.furiganaLines, data.song?.spotify_duration_ms]);
  const simulated = spotifyConnected === false;
  const simulation = useSimulatedPlayback(data.song, simulated, preview.durationMs);
  const playbackTimestamps = simulated ? preview.timestamps : data.lineTimestamps;
  // Both sources use the same lyric interpolation, highlight, scroll and PiP controller.
  const sync = useSpotifySync(syncRefs, lineRefs, lyricsRef, spotifyConnected === true, simulation.playback);
  const sharedLine = useMemo(
    () => resolveSharedLyricLine(searchParams?.get('line'), data.song?.lyrics_raw),
    [searchParams, data.song?.lyrics_raw],
  );
  useEffect(() => {
    const context = seekContextRef.current;
    context.active = true;
    return () => { context.active = false; };
  }, []);
  useEffect(() => {
    seekContextRef.current.songId = id;
    seekContextRef.current.trackKey = sync.spotify?.connected ? trackIdentity(sync.spotify.track) : '';
  }, [id, sync.spotify?.connected, sync.spotify?.track]);
  // Focus returns to whichever entry control the current viewport shows.
  const immersiveTriggerRef = useRef<HTMLButtonElement>(null);
  const immersive = useImmersiveLyrics(lyricsRef, lineRefs, sync.activeLine,
    data.debug, !!sync.isSameSong, immersiveTriggerRef);
  const rawLyrics = data.song?.lyrics_raw ?? '';
  const sourceLines = useMemo(() => rawLyrics.split('\n'), [rawLyrics]);
  const visibleLineNumbers = useMemo(() => visibleLineNumbersForSource(rawLyrics), [rawLyrics]);
  const canSelectLyrics = !immersive.active && data.furiganaLines.length === sourceLines.length && !!rawLyrics.trim();
  const rangeSelection = useLyricRangeSelection(lyricsRef, `${id}\n${rawLyrics}`, sourceLines, canSelectLyrics);
  const { isSelecting, isDragging, selectedRows, toggle: toggleLyric, clear: clearRange, shouldFollow: shouldFollowRange } = rangeSelection;
  const { active: immersiveActive, shouldFollow: shouldFollowImmersive } = immersive;
  useEffect(() => {
    syncRefs.current.immersiveLyrics = immersiveActive;
    syncRefs.current.shouldFollowLyrics = () => shouldFollowRange() && shouldFollowImmersive();
  }, [immersiveActive, shouldFollowImmersive, shouldFollowRange]);
  const [highlightedLine, setHighlightedLine] = useState<number | null>(null);
  const [showGoToLine, setShowGoToLine] = useState(false);
  // Optional gutter of 1-based visible numbers. Off by default so ordinary
  // reading layout never changes; selection mode opts in while it is active.
  const [showLineNumbers, setShowLineNumbers] = useStoredPreference(
    LYRIC_NUMBERS_STORAGE_KEY, (raw) => raw === 'true',
  );
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // One-shot landing: scroll the shared line into view once the lyrics have
  // rendered, without touching playback follow or immersive mode (issue #463).
  useEffect(() => {
    if (sharedLine === null || immersive.active) return;
    const line = lineRefs.current[sharedLine];
    const container = lyricsRef.current;
    if (!line || !container) return;
    const lineTop = line.getBoundingClientRect().top - container.getBoundingClientRect().top;
    animateSmoothScroll(container,
      centeredLyricScrollTop(container.scrollTop, container.clientHeight, lineTop, line.getBoundingClientRect().height));
    // Hold the landed row until the shared follow window expires (issue #500).
    immersive.pauseFollowingForSharedLine();
    setHighlightedLine(sharedLine);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setHighlightedLine(null), 2500);
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    };
  // pauseFollowingForSharedLine is a stable hook callback; adding it to deps
  // makes the hook object appear as a dependency and re-trigger this one-shot.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the stable callback is intentionally omitted.
  }, [sharedLine, data.furiganaLines.length, immersive.active]);

  const priorLyricsScroll = useRef<number | null>(null);
  const wasImmersive = useRef(false);
  const enterImmersive = () => {
    clearRange();
    priorLyricsScroll.current = lyricsRef.current?.scrollTop ?? 0;
    immersive.enter();
  };
  useEffect(() => {
    if (immersive.active) {
      wasImmersive.current = true;
      const raf = requestAnimationFrame(immersive.centerCurrent);
      return () => cancelAnimationFrame(raf);
    }
    if (!wasImmersive.current) return;
    wasImmersive.current = false;
    const raf = requestAnimationFrame(() => {
      const container = lyricsRef.current;
      const line = lineRefs.current[sync.activeLine];
      if (!container) return;
      if (sync.activeLine >= 0 && sync.isSameSong && line) {
        animateSmoothScroll(container,
          line.offsetTop - container.offsetTop - container.clientHeight / 2 + line.offsetHeight / 2);
      } else if (priorLyricsScroll.current != null) {
        container.scrollTop = priorLyricsScroll.current;
      }
      priorLyricsScroll.current = null;
    });
    return () => cancelAnimationFrame(raf);
  // The normal view already follows active-line changes in useSpotifySync.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [immersive.active, immersive.centerCurrent, immersive.fontStep, data.fontSize, data.readingMode, data.romanizeFurigana, data.showTranslation]);

  // Keep syncRefs in sync with state
  useEffect(() => { syncRefs.current.songTitle = data.song?.title || ''; }, [data.song?.title]);
  useEffect(() => { syncRefs.current.songArtist = data.song?.artist || ''; }, [data.song?.artist]);
  useEffect(() => { syncRefs.current.spotifyTrackId = data.song?.spotify_track_id || null; }, [data.song?.spotify_track_id]);
  useEffect(() => { syncRefs.current.furiganaLines = data.furiganaLines; }, [data.furiganaLines]);
  useEffect(() => { syncRefs.current.lineTimestamps = playbackTimestamps; }, [playbackTimestamps]);
  useEffect(() => { syncRefs.current.debug = data.debug; }, [data.debug]);
  useEffect(() => { syncRefs.current.followPlaying = sync.followPlaying; }, [sync.followPlaying]);
  useEffect(() => { syncRefs.current.matchSong = data.matchSong; }, [data.matchSong]);
  useEffect(() => { syncRefs.current.currentSongId = id; }, [id]);
  useEffect(() => { syncRefs.current.currentUserEmail = currentUserEmail; }, [currentUserEmail]);

  // Manual lyric discovery may select this page across release IDs; in that
  // case suppress the redundant import action. Auto-follow uses its separate,
  // strict playback request in useSpotifySync.
  const playingTrack = sync.spotify?.is_playing ? (sync.spotify?.track ?? null) : null;
  const playingTrackKey = playingTrack
    ? `${playingTrack.id || ''}||${playingTrack.name}||${playingTrack.artist}`
    : '';
  useEffect(() => {
    let cancelled = false;
    const applyMatch = (match: { id: string; title: string; artist: string; spotify_track_id?: string | null } | null) => {
      if (!cancelled) setOtherSongMatch(match);
    };
    if (!playingTrack || sync.isSameSong) {
      // Defer the reset out of the effect body (matches the async pattern the
      // rest of the codebase uses to avoid cascading synchronous renders).
      queueMicrotask(() => applyMatch(null));
      return () => { cancelled = true; };
    }
    void data.matchSong(
      { id: playingTrack.id || undefined, name: playingTrack.name, artist: playingTrack.artist },
      undefined,
      'lyrics',
    ).then(applyMatch);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playingTrackKey, sync.isSameSong, data.matchSong, id]);

  // Re-center on the active line when debug toggles off; in the untimed intro
  // there is no active line, so restore the beginning of the lyric container.
  useEffect(() => {
    if (data.debug) return;
    const container = lyricsRef.current;
    if (!container) return;
    if (sync.activeLine >= 0) {
      const lineEl = lineRefs.current?.[sync.activeLine];
      if (lineEl) {
        const lineTop = lineEl.offsetTop - container.offsetTop;
        animateSmoothScroll(container, lineTop - container.clientHeight / 2 + lineEl.offsetHeight / 2);
      }
    } else if (sync.activeLine === -1 && data.song && sync.spotify?.track
      && isSameSpotifyTrack(data.song, sync.spotify.track)) {
      const firstTimed = earliestTimedLyricMs(data.lineTimestamps);
      if (firstTimed != null && sync.spotify.progress_ms < firstTimed) animateSmoothScroll(container, 0);
    }
  // activeLine changes are already scrolled by useSpotifySync; this effect is
  // intentionally only for the debug toggle transition.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.debug]);

  // PiP detection
  const documentPiPSupported = useSyncExternalStore(subscribeStaticCapability, getDocumentPiPSupport, () => false);
  const videoPiPSupported = useSyncExternalStore(subscribeStaticCapability, getVideoPiPSupport, () => false);
  const pipSupported = documentPiPSupported || (!data.disableVideoPiP && videoPiPSupported);

  // Start with the list's cached cover so the shared element has real visual
  // content from the first rendered frame. Read after hydration, since
  // localStorage takes no part in the server render (issue #419).
  const cachedCoverUrl = useCachedSongCover(id);
  const fallbackCoverUrl = cachedCoverUrl;

  const [showSongInfo, setShowSongInfo] = useState(false);
  const [showDownloadDialog, setShowDownloadDialog] = useState(false);
  // The favorite is otherwise only reachable from the home list's star; the
  // detail page had no favorites/category entry at all (#392).
  const [showFavoriteCategories, setShowFavoriteCategories] = useState(false);
  const [coverRefresh, setCoverRefresh] = useState(0);
  const [showDotParams, setShowDotParams] = useState(false);
  const [showExperiments, setShowExperiments] = useState(false);
  // Dismissal of the "partial translation" banner (issue #100). We remember
  // the untranslated-count at dismissal time so the banner only stays hidden
  // for that exact partial state; if the count changes (e.g. a resume adds a
  // few lines, or a new translate is interrupted midway) the banner reappears.
  const [partialBannerDismissedAt, setPartialBannerDismissedAt] = useState<number | null>(null);
  // A wrong-language cache is its own state, not a "partial" one — the partial
  // banner would read 「已翻译 0/N 行」, which explains nothing (issue #281).
  const showPartialBanner = data.hasTranslation
    && !data.translationLangMismatch
    && data.untranslatedCount > 0
    && !data.translating
    && partialBannerDismissedAt !== data.untranslatedCount;
  // Dismissal of the wrong-language banner, remembered per (stored, target) pair
  // so it comes back if either language changes again.
  const [langBannerDismissedAt, setLangBannerDismissedAt] = useState<string | null>(null);
  const langBannerKey = `${data.storedTranslationLang ?? ''}>${data.targetLang ?? ''}`;
  const showLangMismatchBanner = data.translationLangMismatch && !data.translating
    && langBannerDismissedAt !== langBannerKey;
  const spectrum = useSpectrumCapture();

  const closeExperiments = useCallback(() => {
    // Keep the toggle and the capture running — closing the panel only hides
    // it; the mic stops on page leave (cleanup effect) or manual toggle-off.
    setShowExperiments(false);
  }, [setShowExperiments]);
  const [dotParams, setDotParams] = useState<DotGridParams>(DEFAULT_DOT_GRID_PARAMS);
  const coverUrl = data.song?.cover_url ?? fallbackCoverUrl;
  const paletteSong = data.song;
  const refreshSong = data.refreshSong;

  /** Persist a freshly extracted palette to the server (editors only; readers keep it in localStorage). */
  const handlePaletteExtracted = useCallback((palette: CoverPalette | null) => {
    // Readers cannot write; the palette has already been cached locally by useCoverPalette.
    if (!palette || !paletteSong || paletteSong.permissions?.can_edit !== true) return;
    const server = paletteSong.cover_palette;
    if (server && JSON.stringify(server) === JSON.stringify(palette)) return;
    void fetch(`/api/songs/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cover_palette: palette }),
    }).then((res) => {
      if (!res.ok) return null;
      return res.json();
    }).then((updated) => {
      if (updated?.cover_palette) {
        void refreshSong();
      }
    }).catch(() => { /* server cache is best-effort; localStorage already has it */ });
  }, [id, paletteSong, refreshSong]);

  const coverTheme = useCoverTheme(coverUrl, coverRefresh, data.song?.cover_palette ?? null, id, handlePaletteExtracted);
  const coverColor = coverTheme.palette;
  useEffect(() => {
    if (data.song?.cover_url) {
      cacheSongCover(id, data.song.cover_url);
    }
  }, [data.song?.cover_url, id]);
  // Roving keyboard focus on one row (issue #473): the container stays the only
  // Tab stop, while aria-current names the row j/k/Enter operate on. Playback
  // follow owns the same attribute for the active line, so browsing pauses it
  // just like a wheel scroll instead of fighting over the highlight.
  const [focusedLine, setFocusedLine] = useState(-1);
  const [keyboardHint, setKeyboardHint] = useState(false);
  const focusedLineRef = useRef(focusedLine);
  const noteScrollRef = useRef(immersive.noteManualScroll);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => { focusedLineRef.current = focusedLine; }, [focusedLine]);
  useEffect(() => { noteScrollRef.current = immersive.noteManualScroll; }, [immersive.noteManualScroll]);
  useEffect(() => () => { if (hintTimerRef.current) clearTimeout(hintTimerRef.current); }, []);

  const setFocusedLineIndex = useCallback((next: number, focusRow = false) => {
    const clamped = clampLineIndex(next, data.furiganaLines.length);
    if (clamped < 0) return;
    setFocusedLine(clamped);
    focusedLineRef.current = clamped;
    noteScrollRef.current();
    const container = lyricsRef.current;
    const line = lineRefs.current[clamped];
    if (!container || !line) return;
    if (focusRow) line.focus({ preventScroll: true });
    const box = line.getBoundingClientRect();
    cancelSmoothScroll(container);
    container.scrollTop = centeredLyricScrollTop(
      container.scrollTop, container.clientHeight,
      box.top - container.getBoundingClientRect().top, box.height,
    );
  }, [data.furiganaLines.length]);

  // Manual line jump reuses the deep-link landing path: center the row and
  // borrow its follow pause. It never seeks playback or toggles any preference.
  const landOnLine = useCallback((sourceLine: number) => {
    setShowGoToLine(false);
    noteScrollRef.current();
    setFocusedLine(sourceLine);
    focusedLineRef.current = sourceLine;
    const line = lineRefs.current[sourceLine];
    const container = lyricsRef.current;
    if (!line || !container) return;
    line.focus({ preventScroll: true });
    const lineTop = line.getBoundingClientRect().top - container.getBoundingClientRect().top;
    animateSmoothScroll(container,
      centeredLyricScrollTop(container.scrollTop, container.clientHeight, lineTop, line.getBoundingClientRect().height));
    immersive.pauseFollowingForSharedLine();
    setHighlightedLine(sourceLine);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setHighlightedLine(null), 2500);
  // noteScrollRef and highlightTimerRef are stable refs; pausing is owned by
  // the stable immersive callback.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [immersive.pauseFollowingForSharedLine]);

  const handleLyricsKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || readingViewOwnsKey(event.target)) return;
    const count = data.furiganaLines.length;
    const noModifiers = !event.altKey && !event.ctrlKey && !event.metaKey;
    const focused = event.target instanceof HTMLElement && event.target.hasAttribute('data-lyric-row')
      ? Number(event.target.dataset.lyricRow) : focusedLineRef.current;
    if (canSelectLyrics && noModifiers && !event.shiftKey
      && (event.key.toLowerCase() === 'x' || (isSelecting && event.key === ' '))) {
      event.preventDefault();
      if (event.repeat || isDragging) return;
      const target = focused >= 0 ? focused : sync.activeLine;
      const index = sourceLines[target]?.trim() ? target : sourceLines.findIndex(line => line.trim());
      if (index < 0) return;
      toggleLyric(index);
      setFocusedLineIndex(index, true);
      return;
    }
    if (NATIVE_SCROLL_KEYS.has(event.key)) {
      noteScrollRef.current();
    }
    if (noModifiers && isLineNavigationShortcut(event.key)) {
      if (count === 0) return;
      event.preventDefault();
      const step = event.key.toLowerCase() === 'j' ? 1 : -1;
      let next = focused < 0
        ? (step > 0 ? 0 : count - 1)
        : focused + step;
      if (isSelecting) {
        while (next >= 0 && next < count && !sourceLines[next].trim()) next += step;
        if (next < 0 || next >= count) return;
      }
      setFocusedLineIndex(next, isSelecting);
      setKeyboardHint(true);
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      hintTimerRef.current = setTimeout(() => setKeyboardHint(false), 3000);
      return;
    }
    if (isLineCopyShortcut(event.key)) {
      if (isSelecting) return;
      const target = focusedLineRef.current >= 0 ? focusedLineRef.current : sync.activeLine;
      const line = target >= 0 ? data.furiganaLines[target] : null;
      if (!line) return;
      event.preventDefault();
      const text = line.segments.map((segment) => segment.text).join('');
      if (!text) return;
      void copyToClipboard(text).then((ok) => {
        data.showToast(ok ? 'success' : 'error', ok ? t('share.copied') : t('song.copyFailed'));
      });
    }
  }, [canSelectLyrics, data, isDragging, isSelecting, setFocusedLineIndex, sourceLines, sync.activeLine, t, toggleLyric]);

  if (data.loading) {
    return (
      <div className="fade-in flex flex-col h-[calc(100dvh-2.75rem)] pb-24 overflow-hidden sm:block sm:h-auto sm:pb-0">
        {/* Breadcrumb */}
        <div className="song-print-hide shrink-0 mb-3 sm:mb-8 flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
          <button onClick={() => transitionRouter.push('/')} className="hover:text-[var(--foreground)] transition-colors inline-flex items-center gap-1">
            <ArrowLeft className="h-3 w-3" /> {t('common.list')}
          </button>
        </div>
        {/* Header placeholder with named cover */}
        <div className="shrink-0 mb-4 sm:mb-6">
          <div className="flex flex-col sm:flex-row items-start justify-between gap-3 sm:gap-4">
            <div className="flex items-start gap-3 sm:gap-4 min-w-0 flex-1">
              <CoverImage src={coverUrl} alt="" size="md" viewTransitionName={`song-cover-${id}`} />
              <div className="space-y-0.5 sm:space-y-1 min-w-0 flex-1 py-0.5">
                {cachedSong ? (
                  <>
                    <div className="text-lg sm:text-xl font-semibold tracking-tight truncate">{cachedSong.title}</div>
                    <div className="text-sm text-[var(--muted-foreground)] truncate"><ArtistLinks artist={cachedSong.artist} fallback={t('common.unknownArtist')} /></div>
                  </>
                ) : (
                  <>
                    <div className="h-6 w-48 bg-[var(--muted)] rounded animate-pulse" />
                    <div className="h-4 w-32 bg-[var(--muted)] rounded animate-pulse" />
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
        {/* First paint (issue #465): read-only lyric text from the server,
            rendered on both SSR and the first hydration render. Replaced by
            the interactive list once the song fetch settles. */}
        {initialLyrics && initialLyrics.lines.length > 0 ? (
          <InitialLyrics payload={initialLyrics} />
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <div className="h-5 w-5 border-2 border-[var(--muted-foreground)]/30 border-t-[var(--muted-foreground)] rounded-full animate-spin" />
          </div>
        )}
      </div>
    );
  }

  if (!data.song) {
    // A retryable load failure (network/5xx) is NOT a "not found" — show a
    // network error with a retry entry instead of pretending the song vanished.
    // When cached list metadata exists, surface it so the user sees the song
    // they came for (with a hint that cached data is being shown).
    if (data.loadError) {
      return (
        <div className="flex flex-col items-center justify-center py-32 text-center">
          <RefreshCw className="h-10 w-10 mb-4 text-[var(--muted-foreground)] opacity-20" />
          {cachedSong ? (
            <div className="mb-2 flex flex-col items-center gap-1">
              <p className="text-sm text-[var(--muted-foreground)]">{cachedSong.title}</p>
              {cachedSong.artist && (
                <p className="text-xs text-[var(--muted-foreground)]"><ArtistLinks artist={cachedSong.artist} /></p>
              )}
            </div>
          ) : null}
          <p className="text-sm text-[var(--muted-foreground)]">{t('song.loadFailed')}</p>
          <div className="mt-4 flex items-center gap-3">
            <button onClick={data.retryLoad} className="mt-0 inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors">
              <RefreshCw className="h-3.5 w-3.5" /> {t('song.retry')}
            </button>
            <button onClick={() => transitionRouter.push('/')} className="mt-0 inline-flex items-center gap-1 text-xs text-[var(--song-accent-text)] hover:underline">
              <ArrowLeft className="h-3 w-3" /> {t('song.backToList')}
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="flex flex-col items-center justify-center py-32 text-center">
        <p className="text-sm text-[var(--muted-foreground)]">{t('song.notFound')}</p>
        <button onClick={() => transitionRouter.push('/')} className="mt-4 text-xs text-[var(--song-accent-text)] hover:underline inline-flex items-center gap-1">
          <ArrowLeft className="h-3 w-3" /> {t('song.backToList')}
        </button>
      </div>
    );
  }

  // Spotify seek — click lyrics line to jump to that time.
  // fetch() only rejects on network errors, so we must inspect res.ok to surface
  // HTTP failures (401 token expiry / 4xx / 5xx) instead of silently dropping them.
  const handleSeek = (positionMs: number, lineIndex = -1) => {
    if (simulated) {
      simulation.seek(positionMs);
      immersive.clearManualScroll();
      return;
    }
    const clickedTrackKey = trackIdentity(sync.spotify?.track ?? null);
    const clickedSongId = id;
    const stillOnTrack = () => {
      const context = seekContextRef.current;
      return context.active && context.songId === clickedSongId && context.trackKey === clickedTrackKey;
    };
    const performSeek = async () => {
      // A queued click may outlive this page or the Spotify track it targeted.
      if (!stillOnTrack()) return;
      let res: Response;
      try {
        res = await fetch('/api/spotify/seek', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ position_ms: positionMs, expected_track_id: clickedTrackKey }),
        });
      } catch {
        if (stillOnTrack()) data.showToast('error', t('song.seekFailed'));
        return;
      }
      if (!stillOnTrack()) return;
      if (res.ok) {
        const receipt = await res.json().catch(() => null) as { track_id?: string | null; seek_applied_at?: number } | null;
        // Spotify's seek response has no identity. The server checks the
        // clicked track before PUT and uses a post-seek read-back when available.
        if (!stillOnTrack() || receipt?.track_id !== clickedTrackKey || typeof receipt.seek_applied_at !== 'number'
          || !sync.confirmSeek(positionMs, clickedTrackKey, receipt.seek_applied_at)) return;
        if (immersive.active) {
          immersive.clearManualScroll();
          const container = lyricsRef.current;
          const line = lineRefs.current[lineIndex];
          if (container && line) {
            const box = line.getBoundingClientRect();
            cancelSmoothScroll(container);
            container.scrollTop = centeredLyricScrollTop(container.scrollTop,
              container.clientHeight, box.top - container.getBoundingClientRect().top, box.height);
          }
        }
        return;
      }

      if (res.status === 401) {
        data.showToast('error', t('song.seekAuthFailed'), t('song.reconnect'), () => {
          // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- /api/auth/login is an OAuth API route: client-side routing would fetch it as a page instead of following the 302 to Spotify.
          window.location.assign('/api/auth/login');
        });
        return;
      }
      data.showToast('error', t('song.seekFailed'));
    };
    // A later click waits for the first Spotify operation to finish. Otherwise
    // responses can arrive in reverse order and leave the local clock wrong.
    seekQueueRef.current = seekQueueRef.current.then(performSeek, performSeek);
    return seekQueueRef.current;
  };

  // Derived state
  const { song, furiganaLines, syncLines, lineTimestamps } = data;
  const canEdit = song?.permissions?.can_edit === true;
  const canPractice = !!currentUserEmail || song.permissions?.guest_practice === true;
  const glossary = parseLyricsGlossary(song?.lyrics_glossary, glossaryLangOf(data.targetLang) ?? undefined);
  // Issue #420: branch on the lyric text, never on `furiganaLines.length` —
  // `createdPlainFuriganaLines('')` yields one empty line, so an empty song used
  // to render a blank panel and skip the "no lyrics" state entirely.
  const hasLyrics = hasLyricsContent(song?.lyrics_raw);
  const emptyReason = emptyLyricsReason(song);
  const lyricsSourceKey = song ? LYRICS_SOURCE_KEYS[song.lyrics_source] : undefined;
  const lyricsSourceLabel = song ? (lyricsSourceKey ? t(lyricsSourceKey) : song.lyrics_source) : '';
  const { spotify, syncState, resumeSync, activeLine, isSameSong, followPlaying, setFollowPlaying, pipWindowRef, playbackMsRef } = sync;
  const playerPlayback = simulated ? simulation.playback : spotify;
  const oddDiceMap = getOddDiceMap(song, isSameSong ? playerPlayback?.duration_ms : undefined);
  const handlePlaybackToggle = () => {
    if (simulated) { simulation.toggle(); return; }
    const clickedTrackKey = trackIdentity(spotify?.track ?? null);
    const clickedSongId = id;
    const stillCurrent = () => seekContextRef.current.active && seekContextRef.current.songId === clickedSongId
      && seekContextRef.current.trackKey === clickedTrackKey;
    const perform = async () => {
      if (!clickedTrackKey || !stillCurrent()) return;
      try {
        const response = await fetch('/api/spotify/playback', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: spotify?.is_playing ? 'pause' : 'play', expected_track_id: clickedTrackKey }),
        });
        if (!stillCurrent()) return;
        if (!response.ok) {
          const body = await response.json().catch(() => null) as { error?: string } | null;
          const key = response.status === 401 ? 'player.authFailed' : response.status === 403 ? 'player.premiumRequired'
            : response.status === 404 ? 'player.noDevice' : response.status === 409 || body?.error === 'track_changed' ? 'player.trackChanged'
              : response.status === 429 ? 'player.rateLimited' : 'player.controlFailed';
          data.showToast('error', t(key));
          return;
        }
        await sync.refreshPlayback();
      } catch {
        if (stillCurrent()) data.showToast('error', t('player.controlFailed'));
      }
    };
    seekQueueRef.current = seekQueueRef.current.then(perform, perform);
    return seekQueueRef.current;
  };
  const handleOpenPiP = () => data.openPiP(furiganaLines, song, activeLine, pipWindowRef, lineTimestamps);
  const isSynced = isSameSong && activeLine >= 0;
  const immersiveSynced = !!(isSynced && !data.debug);
  const hasSyncData = syncLines.length > 0;
  const debugSyncActive = spotify?.is_playing && syncLines.length > 0 ? findActiveLine(syncLines, spotify.progress_ms) : -1;
  // Manual lyric destination; equal to id means the user is already viewing it.
  const playingMatch = otherSongMatch;
  const songThemeStyle = coverTheme.style;
  const coverSaturation = coverColor ? Math.max(colorSaturation(coverColor.primary), colorSaturation(coverColor.secondary), colorSaturation(coverColor.tertiary)) : 0;
  // Near-monochrome covers retain the main halo without manufacturing a second,
  // muddy source. A clearly separated tertiary colour earns a visible rim light.
  const paletteSeparation = coverColor
    ? Math.max(
        colorDistance(coverColor.primary, coverColor.tertiary),
        colorDistance(coverColor.secondary, coverColor.tertiary),
      )
    : 0;
  const sideLightPresence = Math.max(0, Math.min(1, (paletteSeparation - 36) / 112));
  const ambientProfile = coverSaturation >= 0.68
    ? { opacity: 0.62, core: '64%', mid: '40%', edge: '14%', blur: '38px', shadow: '24%', staticShadow: '48%', sideOpacity: 0.30 + sideLightPresence * 0.28, breathOpacity: 0.62, breathMinOpacity: 0.36 }
    : coverSaturation >= 0.42
      ? { opacity: 0.68, core: '66%', mid: '44%', edge: '16%', blur: '33px', shadow: '26%', staticShadow: '52%', sideOpacity: 0.32 + sideLightPresence * 0.30, breathOpacity: 0.68, breathMinOpacity: 0.40 }
      : { opacity: 0.78, core: '72%', mid: '50%', edge: '18%', blur: '28px', shadow: '30%', staticShadow: '56%', sideOpacity: 0.34 + sideLightPresence * 0.32, breathOpacity: 0.74, breathMinOpacity: 0.44 };
  // Clamp alpha separately from color luminance: the minimum keeps muted covers readable,
  // while maximums prevent saturated/light covers from overpowering the lyric card.
  const mainOpacity = clamp(ambientProfile.opacity, 0.62, 0.70);
  const sideOpacity = clamp(ambientProfile.sideOpacity, 0.32, 0.52);
  const breathOpacity = clamp(ambientProfile.breathOpacity, 0.58, 0.68);
  const breathMinOpacity = clamp(ambientProfile.breathMinOpacity, 0.34, 0.42);
  const mainBrightness = coverColor ? ambientBrightness(coverColor.secondary) : 1;
  const sideBrightness = coverColor ? ambientBrightness(coverColor.tertiary) : 1;
  const edgeBrightness = coverColor ? ambientBrightness(coverColor.primary) : 1;
  const staticShadow = `${clamp(Number.parseFloat(ambientProfile.staticShadow) * edgeBrightness, 44, 54)}%`;
  const shadow = `${clamp(Number.parseFloat(ambientProfile.shadow) * edgeBrightness, 22, 28)}%`;
  const lyricPanelStyle = coverColor
    ? {
        ['--lyric-accent' as string]: `rgb(${coverColor.primary.r} ${coverColor.primary.g} ${coverColor.primary.b})`,
        ['--lyric-orbit-accent' as string]: `rgb(${coverColor.secondary.r} ${coverColor.secondary.g} ${coverColor.secondary.b})`,
        ['--lyric-orbit-accent-2' as string]: `rgb(${coverColor.tertiary.r} ${coverColor.tertiary.g} ${coverColor.tertiary.b})`,
        ['--lyric-ambient-opacity' as string]: String(mainOpacity),
        ['--lyric-ambient-main-brightness' as string]: String(mainBrightness),
        ['--lyric-ambient-side-brightness' as string]: String(sideBrightness),
        ['--lyric-ambient-edge-brightness' as string]: String(edgeBrightness),
        ['--lyric-ambient-core' as string]: ambientProfile.core,
        ['--lyric-ambient-mid' as string]: ambientProfile.mid,
        ['--lyric-ambient-edge' as string]: ambientProfile.edge,
        ['--lyric-ambient-blur' as string]: ambientProfile.blur,
        ['--lyric-shadow-strength' as string]: shadow,
        ['--lyric-static-shadow-strength' as string]: staticShadow,
        ['--lyric-ambient-secondary-opacity' as string]: String(sideOpacity),
        ['--lyric-ambient-breath-opacity' as string]: String(breathOpacity),
        ['--lyric-ambient-breath-min-opacity' as string]: String(breathMinOpacity),
      }
    : undefined;

  const copyLyricLine = async (line: FuriganaLine) => {
    const text = line.segments.map((segment) => segment.text).join('');
    if (!text) return;
    const ok = await copyToClipboard(text);
    data.showToast(ok ? 'success' : 'error', ok ? t('share.copied') : t('song.copyFailed'));
  };

  const copyLineNumber = async (index: number) => {
    const visible = sourceLineVisibleNumber(rawLyrics, index);
    if (visible === null) return;
    const ok = await copyToClipboard(String(visible));
    data.showToast(ok ? 'success' : 'error', ok ? t('song.goToLineCopied', { n: String(visible) }) : t('song.copyFailed'));
  };

  const copyLineLink = async (index: number) => {
    const link = `${window.location.origin}/songs/${id}?line=${index}`;
    const ok = await copyToClipboard(link);
    data.showToast(ok ? 'success' : 'error', ok ? t('share.copied') : t('song.copyFailed'));
  };

  const copyLyricTranslation = async (index: number) => {
    const text = data.translations[index]?.trim();
    if (!text) {
      data.showToast('error', t('song.copyTranslationEmpty'));
      return;
    }
    const ok = await copyToClipboard(text);
    data.showToast(ok ? 'success' : 'error', ok ? t('share.copied') : t('song.copyFailed'));
  };

  const firstSelected = Math.min(...selectedRows);
  const lastSelected = Math.max(...selectedRows);
  const continuousSelection = selectedRows.size > 0 && sourceLines.slice(firstSelected, lastSelected + 1)
    .every((text, index) => !text.trim() || selectedRows.has(firstSelected + index));
  const rangeTranslation = copySelectedLyrics(data.translations, sourceLines, selectedRows);
  const copyRange = async (text: string) => {
    if (!text) return;
    const ok = await copyToClipboard(text);
    data.showToast(ok ? 'success' : 'error', ok ? t('share.copied') : t('song.copyFailed'));
  };
  const closeRange = () => {
    clearRange();
    lyricsRef.current?.focus({ preventScroll: true });
  };
  const rangeButton = 'song-accent-button inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-50';

  // Map request-public API error codes to localized messages. Unknown codes
  // fall back to a localized generic message (never surface raw error strings).
  const requestPublicErrorMsg = (error: string | undefined, fallbackKey: string): string => {
    const keyMap: Record<string, string> = {
      already_public: 'song.requestPublicAlreadyPublic',
      already_requested: 'song.requestPublicAlreadyRequested',
      not_owner: 'song.requestPublicNotOwner',
      song_not_found: 'song.notFound',
      unauthorized: 'song.requestPublicUnauthorized',
    };
    const key = typeof error === 'string' ? keyMap[error] : undefined;
    return key ? t(key) : t(fallbackKey);
  };

  // Admins publish directly through the audited moderation API; songs they own are
  // covered by this path too, so the queue stays for non-admin owners only.
  const setSongVisibility = async (nextPublic: boolean) => {
    if (!song || visibilityBusy) return;
    setVisibilityBusy(true);
    try {
      const res = await fetch(`/api/admin/songs/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: nextPublic ? 'publish' : 'unpublish',
          expected_updated_at: song.updated_at,
        }),
      });
      if (res.ok) {
        data.refreshSong();
        data.showToast('success', t(nextPublic ? 'song.setPublicSuccess' : 'song.setPrivateSuccess'));
        return;
      }
      const body = await res.json().catch(() => null) as { error?: string } | null;
      // A stale optimistic lock is recoverable: reload the row so the next click carries a fresh stamp.
      if (body?.error === 'stale_resource') data.refreshSong();
      data.showToast('error', t('song.setVisibilityFailed'));
    } catch (error) {
      console.error('更新公开状态失败', error);
      data.showToast('error', t('song.setVisibilityFailed'));
    } finally {
      setVisibilityBusy(false);
    }
  };

  return (
    <div className={`song-view fade-in flex flex-col h-[calc(100dvh-2.75rem)] pb-24 overflow-visible sm:block sm:h-auto sm:pb-0${coverColor ? ' song-view--accented' : ''}${immersive.active ? ' lyrics-immersive-active' : ''}`} style={{ ...songThemeStyle, ['--immersive-font-mobile' as string]: `${immersive.fontSize.mobile}px`, ['--immersive-font-desktop' as string]: `${immersive.fontSize.desktop}px` }} data-player-expanded={playerExpanded} role={immersive.active ? 'region' : undefined} aria-label={immersive.active ? t('song.immersiveEnter') : undefined}>
      {/* Breadcrumb */}
      <div className="song-print-hide shrink-0 mb-3 sm:mb-8 flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
        <button onClick={() => transitionRouter.push('/')} className="hover:text-[var(--foreground)] transition-colors inline-flex items-center gap-1">
          <ArrowLeft className="h-3 w-3" /> {t('common.list')}
        </button>
        <span className="opacity-40">/</span>
        <span className="text-[var(--foreground)] truncate max-w-[200px] sm:max-w-[320px]">{song.title}</span>
        {canPractice && (
          <Link href={`/songs/${id}/practice`} className="song-editor-primary-button ml-auto inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium">
            <MicVocal className="size-3.5" />{t('practice.title')}
          </Link>
        )}
      </div>

      {/* Header */}
      <div className="song-detail-header shrink-0 mb-3 sm:mb-8">
        <div className="flex flex-col items-start gap-3 sm:gap-4">
          <div className="flex items-start gap-3 sm:gap-4 min-w-0 w-full">
            <button
              type="button"
              onClick={() => setShowSongInfo(true)}
              onPointerDown={(event) => {
                if (event.pointerType !== 'mouse') event.currentTarget.dataset.pressed = 'true';
              }}
              onPointerUp={(event) => { delete event.currentTarget.dataset.pressed; }}
              onPointerCancel={(event) => { delete event.currentTarget.dataset.pressed; }}
              onPointerLeave={(event) => { delete event.currentTarget.dataset.pressed; }}
              aria-label={t('song.info')}
              aria-haspopup="dialog"
              className="song-cover-info-trigger group relative shrink-0 overflow-hidden rounded-xl text-white transition-transform duration-150 active:scale-[0.96] motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]"
            >
              <CoverImage src={coverUrl} alt="" size="md" viewTransitionName={`song-cover-${id}`} />
              <span aria-hidden="true" className="song-cover-info-overlay pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55 opacity-0 transition-opacity duration-[320ms] ease-in-out motion-reduce:transition-none group-hover:opacity-100 group-focus-visible:opacity-100 group-active:opacity-100">
                <Info className="h-6 w-6 scale-90 drop-shadow-sm transition-transform duration-[320ms] ease-in-out motion-reduce:transition-none group-hover:scale-100 group-focus-visible:scale-100 group-active:scale-100" />
              </span>
            </button>
            <div className="flex-1 w-fit max-w-full min-w-0 sm:min-w-24 space-y-0.5 sm:space-y-1">
              <h1 className="text-base sm:text-xl font-semibold tracking-tight break-words">{song.title}</h1>
              {song.artist && <p className="text-xs sm:text-sm text-[var(--muted-foreground)]"><ArtistLinks artist={song.artist} /></p>}
              {/* Visibility badge + request/cancel public actions */}
              <div
                className="flex items-center gap-2 mt-1"
                data-song-visibility=""
                data-public={song.is_public === 1 ? '1' : '0'}
                data-requested={song.public_requested === 1 ? '1' : '0'}
              >
              {song.is_public === 1 ? (
                <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium bg-[var(--success)]/20 text-[var(--success)]">{t('admin.public')}</span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-medium bg-[var(--muted)] text-[var(--muted-foreground)]">
                  {t('admin.private')}
                </span>
              )}
              {song.is_public === 0 && song.public_requested === 1 && (
                <span className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium bg-[var(--warning)]/20 text-[var(--warning)]">{t('song.requestPublicPending')}</span>
              )}
              {/* Issue #566: a first-paint list cache is not a copy of this
                  song's lyrics, so only the identity-scoped probe counts. */}
              {offlineStatus[id] === true && (
                <span
                  data-offline-status="available"
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium bg-[var(--success)]/15 text-[var(--success)]"
                >
                  <HardDriveDownload className="h-3 w-3" aria-hidden="true" />
                  {t('song.cached')}
                </span>
              )}
              {/* Admin moderation from the header: private songs get 设为公开, public ones 设为私密. */}
              {isAdmin && canEdit && (
                <button
                  type="button"
                  onClick={() => setSongVisibility(song.is_public !== 1)}
                  disabled={visibilityBusy}
                  className="text-[10px] text-[var(--song-accent-text)] hover:text-[var(--song-accent-text)]/80 underline transition-colors disabled:opacity-50 disabled:pointer-events-none"
                >
                  {song.is_public === 1 ? t('song.setPrivate') : t('song.setPublic')}
                </button>
              )}
              {canEdit && !isAdmin && song.is_public === 0 && (
                song.public_requested === 1 ? (
                  <button
                    onClick={async () => {
                      try {
                        const res = await fetch(`/api/songs/${id}/request-public`, { method: 'DELETE' });
                        if (res.ok) {
                          data.refreshSong();
                          data.showToast('success', t('song.requestPublicCancelled'));
                        } else {
                          const body = await res.json().catch(() => null);
                          data.refreshSong();
                          data.showToast('error', requestPublicErrorMsg(body?.error, 'song.requestPublicFailed'));
                        }
                      } catch (error) {
                        console.error('取消申请公开失败', error);
                        data.showToast('error', t('song.requestPublicFailed'));
                      }
                    }}
                    className="text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] underline transition-colors"
                  >
                    {t('song.requestPublicCancel')}
                  </button>
                ) : (
                  <button
                    onClick={async () => {
                      try {
                        const res = await fetch(`/api/songs/${id}/request-public`, { method: 'POST' });
                        if (res.ok) {
                          data.refreshSong();
                          data.showToast('success', t('song.requestPublicSuccess'));
                        } else {
                          const body = await res.json().catch(() => null);
                          data.refreshSong();
                          data.showToast('error', requestPublicErrorMsg(body?.error, 'song.requestPublicFailed'));
                        }
                      } catch (error) {
                        console.error('申请公开失败', error);
                        data.showToast('error', t('song.requestPublicFailed'));
                      }
                    }}
                    className="text-[10px] text-[var(--song-accent-text)] hover:text-[var(--song-accent-text)]/80 underline transition-colors"
                  >
                    {t('song.requestPublic')}
                  </button>
                )
              )}
            </div>
          </div>
          {hasLyrics && furiganaLines.length > 0 && (
            /* Icon-only so the entry control does not push the title aside on a phone. */
            <button type="button" onClick={enterImmersive} ref={immersiveTriggerRef}
              className="sm:hidden ml-auto inline-flex h-10 w-10 shrink-0 self-start items-center justify-center rounded-md border border-[var(--border)] bg-[var(--card)] text-[var(--foreground)]"
              aria-label={t('song.immersiveEnter')} title={t('song.immersiveEnter')}>
              <Maximize2 className="h-4 w-4" />
            </button>
          )}
          {/* Desktop toolbar */}
          <div className="song-detail-toolbar song-print-hide hidden self-end sm:flex flex-col items-end gap-3">
            <div className="flex flex-wrap items-center justify-end gap-2 [&>*]:shrink-0">
            <ToolbarMenu
              label={<span className="inline-flex items-center">{data.copied ? <Check className="h-4 w-4 text-[var(--success)]" /> : <Copy className="h-4 w-4" />}</span>}
              triggerLabel={t('song.copyLyrics')}
              triggerClassName={btnCls(data.copied)}
              items={[
                {
                  icon: <Copy className="h-3.5 w-3.5" />,
                  label: t('song.copyOriginal'),
                  onClick: () => data.handleCopy('original'),
                },
                {
                  icon: <Languages className="h-3.5 w-3.5" />,
                  label: t('song.copyTranslation'),
                  onClick: () => data.handleCopy('translation'),
                  disabled: !data.hasTranslation,
                },
              ]}
            />
            {hasLyrics && furiganaLines.length > 0 && !immersive.active && (
              <button type="button" onClick={() => setShowLineNumbers((v) => !v)} className={btnCls(showLineNumbers)}
                aria-label={t('song.showLineNumbers')} aria-pressed={showLineNumbers} title={t('song.showLineNumbers')}>
                <ListOrdered className="h-4 w-4" />
              </button>
            )}
            {hasLyrics && furiganaLines.length > 0 && (
              <button type="button" onClick={() => setShowGoToLine(true)} className={btnCls()}
                aria-label={t('song.goToLineTitle')} title={t('song.goToLineTitle')}>
                <CornerDownRight className="h-4 w-4" />
              </button>
            )}
            {hasLyrics && furiganaLines.length > 0 && (
              <button type="button" onClick={enterImmersive} ref={immersiveTriggerRef} className={btnCls()}
                aria-label={t('song.immersiveEnter')} title={t('song.immersiveEnter')}>
                <Maximize2 className="h-4 w-4" />
              </button>
            )}
            {hasLyrics && furiganaLines.length > 0 && pipSupported && (
              <button
                onClick={handleOpenPiP}
                className={btnCls()}
                aria-label={t('song.pipBtn')}
                title={t('song.pipBtn')}
              >
                <PictureInPicture className="h-4 w-4" />
              </button>
            )}
            <Link
              href={isSynced && activeLine >= 0 ? `/songs/${id}/share?line=${activeLine}` : `/songs/${id}/share`}
              className={btnCls()}
              aria-label={t('song.share')}
              title={t('song.share')}
            >
              <Share2 className="h-4 w-4" />
            </Link>

            {/* Favorites are per-account, so a guest gets no entry that could only 401. */}
            {currentUserEmail && (
              <button type="button" onClick={() => setShowFavoriteCategories(true)}
                className={btnCls()} aria-label={t('home.favoriteCategoriesAction')} title={t('home.favoriteCategoriesAction')}>
                <Tags className="h-4 w-4" />
              </button>
            )}

            <ToolbarMenu
              label={<span className="inline-flex items-center gap-1"><Languages className="h-3.5 w-3.5" /> {t(data.readingMode === 'original' ? 'song.readingOriginal' : song.reading_scheme === 'yue-jyutping' ? 'song.readingJyutping' : 'song.readingFurigana')} <ChevronDown className="h-3 w-3 opacity-60" /></span>}
              items={buildReadingMenuItems(data, song, t, canEdit)}
            />

            {/* A guest must not see dead editor rows: hide the whole menu instead of
                rendering four disabled items (the mobile menu already hides it). */}
            {(canEdit || data.debug) && (
            <ToolbarMenu
              label={<span className="inline-flex items-center gap-1">{t('common.edit')} <ChevronDown className="h-3 w-3 opacity-60" /></span>}
              items={[
                ...(canEdit ? [
                {
                  icon: <Pencil className="h-3.5 w-3.5" />,
                  label: t('common.edit'),
                  onClick: () => router.push(`/songs/${id}/edit`),
                },
                {
                  icon: <Languages className="h-3.5 w-3.5" />,
                  label: t('furigana.title'),
                  onClick: () => router.push(`/songs/${id}/furigana/edit`),
                },
                {
                  icon: <Languages className="h-3.5 w-3.5" />,
                  label: t('song.translationEdit'),
                  onClick: () => router.push(`/songs/${id}/translation/edit`),
                },
                ...(song.lyrics_raw ? [{
                  icon: <Clock3 className="h-3.5 w-3.5" />,
                  label: t('song.timelineEdit'),
                  onClick: () => router.push(`/songs/${id}/timeline/edit`),
                }] : []),
                {
                  icon: <RefreshCw className={`h-3.5 w-3.5 ${data.syncing ? 'animate-spin' : ''}`} />,
                  label: data.syncing ? t('song.syncing') : t('song.sync'),
                  onClick: () => setShowSyncConfirm(true),
                  disabled: data.syncing,
                },
                ] : []),
                ...(data.debug ? [
                  {
                    icon: <Palette className="h-3.5 w-3.5" />,
                    label: t('song.recolorCover'),
                    onClick: () => {
                      clearCachedSongPalette(id);
                      setCoverRefresh((n) => n + 1);
                    },
                  },
                  {
                    icon: <SlidersHorizontal className="h-3.5 w-3.5" />,
                    label: t('song.dotParams'),
                    onClick: () => setShowDotParams((v) => !v),
                  },
                ] : []),
              ] as ToolbarMenuItem[]}
            />
            )}

            <ToolbarMenu
              label={<span className="inline-flex items-center gap-1">{t('song.more')} <ChevronDown className="h-3 w-3 opacity-60" /></span>}
              items={[
                {
                  icon: <Bug className="h-3.5 w-3.5" />,
                  label: t('song.debug'),
                  status: t(data.debug ? 'common.on' : 'common.off'),
                  onClick: () => data.setDebug(!data.debug),
                },
                {
                  icon: <FlaskConical className="h-3.5 w-3.5" />,
                  label: t('song.experimentsTitle'),
                  onClick: () => setShowExperiments(true),
                },
                {
                  icon: <Download className="h-3.5 w-3.5" />,
                  label: t('song.downloadWithEllipsis'),
                  onClick: () => setShowDownloadDialog(true),
                },
                ...(canEdit ? [{
                  icon: <Trash2 className="h-3.5 w-3.5" />,
                  label: t('common.delete'),
                  danger: true,
                  onClick: data.handleDelete,
                }] : []),
              ] as ToolbarMenuItem[]}
            />
            </div>
            <div className="song-detail-font-size song-accent-surface inline-flex items-center justify-center gap-0.5 rounded-md px-1.5" title={t('song.fontSize')}>
              {/* 24×32 hit areas (WCAG 2.5.8) matching the sibling buttons; the glyphs stay 14px. */}
              <button type="button" onClick={() => data.setFontSize(s => Math.max(14, s - 2))}
                className="inline-flex h-8 w-6 items-center justify-center text-[var(--foreground)] hover:text-[var(--primary)] transition-colors"
                aria-label={t('song.fontSizeDecrease')} title={t('song.fontSizeDecrease')}><Minus className="h-3.5 w-3.5" /></button>
              <span className="w-5 text-center text-xs font-medium tabular-nums" style={{ color: 'color-mix(in srgb, var(--foreground) 90%, var(--song-accent))' }}>{data.fontSize}</span>
              <button type="button" onClick={() => data.setFontSize(s => Math.min(32, s + 2))}
                className="inline-flex h-8 w-6 items-center justify-center text-[var(--foreground)] hover:text-[var(--primary)] transition-colors"
                aria-label={t('song.fontSizeIncrease')} title={t('song.fontSizeIncrease')}><Plus className="h-3.5 w-3.5" /></button>
            </div>
          </div>
          {oddDiceMap && (
            <MeterDice key={id} map={oddDiceMap} glowWindows={ODD_DICE_GLOW_WINDOWS} getGlowIntensity={getOddDiceGlowIntensity} playbackMsRef={playbackMsRef}
              playback={playerPlayback} matching={isSameSong} label={t('meterDice.label')} soundLabels={{ start: t('meterDice.start'), stop: t('meterDice.stop'), unlock: t('meterDice.unlock'), unavailable: t('meterDice.unavailable') }} />
          )}
        </div>
      </div>

        {/* Spotify playback status stays mounted so loading/resolved state cannot move the lyrics layout. */}
        <div className="song-print-hide mt-2 sm:mt-4 flex min-h-7 items-center gap-2">
            <SongPlaybackStatus connected={spotifyConnected} spotify={spotify} syncState={syncState}
              matching={!simulated && isSameSong} simulatedPlaying={simulation.playback?.is_playing === true}
              expanded={playerExpanded} onToggle={() => setPlayerExpanded((value) => !value)} onResume={() => void resumeSync()}
              otherTrackAction={playingMatch?.id === id ? null : playingMatch ? (
                <button type="button" onClick={() => router.push(`/songs/${playingMatch.id}`)} className="song-playing-action inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium text-[var(--foreground)] transition-colors shrink-0">
                  <ExternalLink className="h-3 w-3" /><span>{t('song.show')}</span>
                </button>
              ) : spotifyConnected && spotify?.track ? (
                <button type="button" onClick={() => data.handleImportPlaying(spotify)} disabled={data.importing} className="song-playing-action--primary inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium transition-opacity hover:opacity-90 disabled:opacity-50 shrink-0">
                  {data.importing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}<span>{data.importing ? t('home.importing') : t('song.importBtn')}</span>
                </button>
              ) : null} />
            {spotify?.connected && (
              <button
                onClick={() => setFollowPlaying((v) => !v)}
                className={`song-follow-button shrink-0 inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-medium transition-colors ${followPlaying ? 'song-follow-button--active' : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'}`}
                title={followPlaying ? t('song.followOn') : t('song.followOff')}
              >
                <Repeat className="h-3 w-3" />
                <span className="hidden sm:inline">{followPlaying ? t('song.followOn') : t('song.followOff')}</span>
              </button>
            )}
          </div>

        {/* Debug panel */}
        {data.debug && (
          <div className="song-print-hide mt-3 rounded-md bg-[var(--muted)] border border-[var(--border)] p-2 sm:p-3 text-[10px] sm:text-[11px] font-mono space-y-1 overflow-x-auto">
            <div className="text-[var(--song-accent-text)] font-medium mb-1.5">{t('song.debugInfo')}</div>
            <div>{t('song.debugConnection', {
              connection: spotify?.connected ? `✓ ${t('song.debugConnected')}` : `✗ ${t('song.debugDisconnected')}`,
              playing: String(!!spotify?.is_playing),
              same: String(isSameSong),
              synced: String(isSynced),
            })}</div>
            <div>{t('song.debugProgress')}: {spotify ? `${spotify.progress_ms}ms (${fmtTime(spotify.progress_ms)})` : '—'} / {spotify ? `${spotify.duration_ms}ms (${fmtTime(spotify.duration_ms)})` : '—'}</div>
            <div>{t('song.debugCounts', {
              sync: String(syncLines.length),
              furigana: String(furiganaLines.length),
              active: `#${activeLine} (${activeLine >= 0 && lineTimestamps[activeLine] != null ? fmtMs(lineTimestamps[activeLine]!) : '—'})`,
              syncActive: `#${debugSyncActive}`,
            })}</div>
            <div>{t('song.debugTrack', { track: spotify?.track?.name || '—', song: song.title })}</div>
            {syncLines.length > 0 && (
              <div className="pt-1.5 mt-1.5 border-t border-[var(--border)]">
                <div className="text-[var(--muted-foreground)] mb-1">{t('song.debugTimestamps', { count: String(syncLines.length) })}</div>
                <div className="max-h-40 overflow-y-auto space-y-0.5">
                  {syncLines.map((sl, i) => (
                    <div key={i} className={i === debugSyncActive ? 'text-[var(--success)] font-medium' : 'text-[var(--muted-foreground)]'}>[{fmtMs(sl.timeMs)}] {sl.text}</div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

      </div>
      {data.cantoneseSuggestion && (
        <div className="song-print-hide mb-3 flex shrink-0 flex-col gap-3 rounded-lg border border-[var(--song-accent)]/25 bg-[var(--accent)]/60 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[var(--foreground)]">{t('song.cantoneseSuggestionTitle')}</p>
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--muted-foreground)]">{t('song.cantoneseSuggestionDescription')}</p>
          </div>
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              onClick={() => void data.setSongReadingScheme('yue-jyutping')}
              className="song-editor-primary-button rounded-md px-3 py-2 text-xs font-medium"
            >
              {t('song.useJyutping')}
            </button>
            <button
              type="button"
              onClick={() => void data.dismissCantoneseSuggestion()}
              className="rounded-md px-3 py-2 text-xs text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            >
              {t('common.notNow')}
            </button>
          </div>
        </div>
      )}
      {/* Issue #428: provider HTML entities in the stored lyrics are offered as
          a repair, never applied silently. A refusal is remembered per song, so
          this banner cannot nag about the same lyrics twice.
          Editor-only: a guest cannot repair, so the banner is not shown at all. */}
      {canEdit && data.lyricsEntityRepair.needsRepair && (
        <div className="song-print-hide mb-3 flex shrink-0 flex-col gap-3 rounded-lg border border-[var(--song-accent)]/25 bg-[var(--accent)]/60 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-medium text-[var(--foreground)]">{t('song.entityRepairTitle')}</p>
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--muted-foreground)]">{t('song.entityRepairDescription')}</p>
          </div>
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              disabled={data.lyricsEntityRepair.repairing}
              onClick={() => void data.lyricsEntityRepair.repair()}
              className="song-editor-primary-button inline-flex items-center gap-1 rounded-md px-3 py-2 text-xs font-medium disabled:opacity-50"
            >
              {data.lyricsEntityRepair.repairing && <Loader2 className="h-3 w-3 animate-spin" />}
              {t('song.entityRepairAction')}
            </button>
            <button
              type="button"
              disabled={data.lyricsEntityRepair.repairing}
              onClick={data.lyricsEntityRepair.decline}
              className="rounded-md px-3 py-2 text-xs text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)] disabled:opacity-50"
            >
              {t('song.entityRepairLater')}
            </button>
          </div>
        </div>
      )}
      {!immersive.active && (
        <div className="song-player-disclosure" data-expanded={playerExpanded}
          aria-hidden={!playerExpanded} inert={!playerExpanded}>
          <div className="song-player-disclosure__clip">
            <SongPlayer active={playerExpanded} playback={playerPlayback} playbackMsRef={playbackMsRef} matching={isSameSong}
              simulated={simulated} estimated={preview.estimated} loading={spotifyConnected === null || (!simulated && !spotify)}
              unavailable={!simulated && (!!spotify?.error || syncState !== 'connected')}
              onToggle={handlePlaybackToggle} onSeek={handleSeek} />
          </div>
        </div>
      )}
      <div className="lyrics-panel-shell relative isolate flex-1 min-h-0" style={lyricPanelStyle}>
        <div className="lyrics-ambient-breath" aria-hidden="true" />
        <div className="lyrics-ambient-orbit" aria-hidden="true" />
        <div className="lyrics-ambient-orbit lyrics-ambient-orbit--secondary" aria-hidden="true" />
        <div className="lyrics-panel relative isolate h-full rounded-lg overflow-hidden" onKeyDown={(event) => {
          if (!isSelecting || event.key !== 'Escape' || event.defaultPrevented || readingViewOwnsKey(event.target)) return;
          event.preventDefault();
          event.stopPropagation();
          closeRange();
        }}>
          <LyricsDotGrid
            accent={coverColor
              ? `${coverColor.primary.r} ${coverColor.primary.g} ${coverColor.primary.b}`
              : undefined}
            params={dotParams}
            spectrumRef={spectrum.captureOn ? spectrum.spectrumRef : undefined}
          />
          <div ref={lyricsRef} className="lyrics-scroll relative z-10 h-full sm:h-auto sm:max-h-[70vh] overflow-y-auto overflow-x-hidden"
            data-follow-paused={immersive.active && immersive.manualBrowsing ? true : undefined}
            data-following-line={isSynced ? true : undefined}
            data-range-mode={isSelecting ? true : undefined}
            data-line-numbers={showLineNumbers || isSelecting ? true : undefined}
            style={immersive.active ? undefined : { fontSize: `${data.fontSize}px` }}
            tabIndex={0}
            role="region"
            aria-label={t('song.lyricsRegion')}
            aria-keyshortcuts={isSelecting ? 'j k x Space Escape' : canSelectLyrics ? 'j k Enter x' : 'j k Enter'}
            onWheel={immersive.noteManualScroll}
            onTouchMove={immersive.noteManualScroll}
            onPointerDown={(event) => { immersive.noteManualScroll(); rangeSelection.onPointerDown(event); }}
            onClickCapture={rangeSelection.onClickCapture}
            onContextMenuCapture={(event) => {
              if (!isSelecting || !(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
              event.preventDefault();
              event.stopPropagation();
            }}
            onKeyDown={handleLyricsKeyDown}>
            {hasLyrics && furiganaLines.length > 0 ? (
              furiganaLines.map((line, i) => (
                <div key={i} ref={(el) => { lineRefs.current[i] = el; }}
                  data-lyric-row={i}
                  data-range-selected={selectedRows.has(i) ? true : undefined}
                  role={isSelecting && sourceLines[i]?.trim() ? 'checkbox' : undefined}
                  aria-checked={isSelecting && sourceLines[i]?.trim() ? selectedRows.has(i) : undefined}
                  tabIndex={canSelectLyrics && sourceLines[i]?.trim() ? -1 : undefined}
                  data-shared-highlight={highlightedLine === i && !immersive.active ? true : undefined}
                  data-lyric-distance={immersive.active && immersiveSynced ? Math.min(2, Math.abs(i - activeLine)) : undefined}
                  data-keyboard-focused={focusedLine === i ? true : undefined}
                  aria-current={focusedLine === i || (immersive.active && immersiveSynced && i === activeLine) ? true : undefined}>
                  <FuriganaLineView
                    line={line}
                    isActive={i === activeLine && !!isSynced}
                    debugTs={!immersive.active && data.debug && lineTimestamps[i] != null ? lineTimestamps[i] : undefined}
                    timestamp={playbackTimestamps[i] != null ? playbackTimestamps[i] : undefined}
                    onSeek={(simulated || (hasSyncData && spotify?.connected && (isSameSong || (immersive.active && spotify.track && isSameSpotifyTrack(song, spotify.track))))) && playbackTimestamps[i] != null ? () => handleSeek(playbackTimestamps[i]!, i) : undefined}
                    onPractice={canPractice && !immersive.active ? () => router.push(`/songs/${id}/practice?from=${i}`) : undefined}
                    onCopyLine={immersive.active ? undefined : () => copyLyricLine(line)}
                    onCopyLineNumber={immersive.active ? undefined : () => void copyLineNumber(i)}
                    onCopyLineLink={immersive.active ? undefined : () => void copyLineLink(i)}
                    visibleLineNumber={visibleLineNumbers[i] ?? null}
                    onCopyTranslation={immersive.active ? undefined : () => copyLyricTranslation(i)}
                    onShareLine={immersive.active ? undefined : () => router.push(`/songs/${id}/share?line=${i}`)}
                    onSelectRange={canSelectLyrics && sourceLines[i]?.trim() ? () => {
                      toggleLyric(i);
                      setFocusedLineIndex(i, true);
                    } : undefined}
                    onCorrectFurigana={immersive.active ? undefined : () => setCorrectLine(i)}
                    canCorrectFurigana={canEdit}
                    readingMode={data.readingMode}
                    romanizeFurigana={data.romanizeFurigana}
                    readingScheme={song.reading_scheme}
                    translation={data.showTranslation ? data.translations[i] ?? null : null}
                    translationLang={song.lyrics_translation_lang}
                    showUntranslatedHint={data.showTranslation && data.hasTranslation && !data.translationLangMismatch && data.untranslatedCount > 0 && !(data.translations[i] ?? '').trim()}
                  />
                </div>
              ))
            ) : data.furiganaLoading ? (
              <div className="flex items-center gap-2 py-8 text-sm text-[var(--muted-foreground)]">
                <div className="h-4 w-4 border-2 border-[var(--muted-foreground)]/30 border-t-[var(--muted-foreground)] rounded-full animate-spin" />
                <span>{t('song.loadingFurigana')}</span>
              </div>
            ) : data.furiganaError ? (
              <div className="flex flex-col gap-4 py-8">
                <div className="flex items-center gap-2 text-sm text-[var(--warning)]">
                  <span>{data.furiganaError}</span>
                </div>
                <pre className="whitespace-pre-wrap font-sans leading-relaxed text-[var(--muted-foreground)]" style={{ fontSize: `${data.fontSize}px` }}>{song.lyrics_raw}</pre>
                {canEdit && !immersive.active && (
                  <button
                    type="button"
                    onClick={data.retryFurigana}
                    disabled={data.furiganaLoading}
                    className="inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-xs font-medium song-accent-button self-start disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${data.furiganaLoading ? 'animate-spin' : ''}`} />
                    {t('song.furiganaRetry')}
                  </button>
                )}
              </div>
            ) : (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <p className="text-sm font-medium text-[var(--foreground)]">
                  {emptyReason === 'not-found' ? t('song.noLyricsNotFoundTitle') : t('song.noLyricsSimple')}
                </p>
                <p className="max-w-sm text-xs leading-relaxed text-[var(--muted-foreground)]">
                  {emptyReason === 'not-found' ? t('song.noLyricsNotFoundHint') : t('song.noLyricsHint')}
                </p>
                {canEdit && !immersive.active ? (
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowSyncConfirm(true)}
                      disabled={data.syncing}
                      className="inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-xs font-medium song-editor-primary-button disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${data.syncing ? 'animate-spin' : ''}`} />
                      {data.syncing ? t('song.syncing') : t('song.noLyricsSync')}
                    </button>
                    <button
                      type="button"
                      onClick={() => router.push(`/songs/${id}/edit`)}
                      className="inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-xs font-medium song-accent-button"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      {t('song.noLyricsEdit')}
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-[var(--muted-foreground)]/80">{t('song.noLyricsWaiting')}</p>
                )}
              </div>
            )}
          </div>
          {isSelecting && (
            <div className="lyrics-range-actions song-print-hide" role="group" aria-label={t('song.selectLyricRange')}>
              <span role="status" className="text-xs text-[var(--muted-foreground)]">{t('song.lyricRangeCount', { count: selectedRows.size })}</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {canPractice && continuousSelection && (
                  <Link className={rangeButton} href={`/songs/${id}/practice?from=${firstSelected}&to=${lastSelected}`}>
                    <MicVocal className="size-3.5" />{t('practice.useLines')}
                  </Link>
                )}
                <button type="button" className={rangeButton} disabled={!selectedRows.size} onClick={() => void copyRange(copySelectedLyrics(sourceLines, sourceLines, selectedRows))}>{t('song.copyOriginal')}</button>
                <button type="button" className={rangeButton} disabled={!rangeTranslation} onClick={() => void copyRange(rangeTranslation)}>{t('song.copyTranslation')}</button>
                <button type="button" className={rangeButton} disabled={!selectedRows.size} onClick={() => router.push(`/songs/${id}/share?${lyricSelectionQuery(selectedRows)}`)}><Share2 aria-hidden="true" className="size-3.5" />{t('song.share')}</button>
                <button type="button" className={rangeButton} onClick={closeRange} aria-label={t('common.cancel')} title={t('common.cancel')}><X aria-hidden="true" className="size-4" /></button>
              </div>
            </div>
          )}
          {keyboardHint && !isSelecting && (
            <div className="lyrics-keyboard-hint" role="status">{t(canSelectLyrics ? 'song.lyricsSelectionKeyboardHint' : 'song.lyricsKeyboardHint')}</div>
          )}
        </div>

        {/* Desktop time axis: sits in the left gutter, OUTSIDE the card, and is
            only revealed there when the gutter is wide enough (measured). */}
        {!immersive.active && (
          <LyricTimeAxis
            scrollRef={lyricsRef}
            lineRefs={lineRefs}
            timestamps={playbackTimestamps}
            activeLine={activeLine}
            isSynced={!!isSynced}
            playbackMsRef={playbackMsRef}
          />
        )}
        {immersive.active && (
          <ImmersiveLyricsControls
            data={data} song={song} coverUrl={coverUrl}
            browserFullscreen={immersive.browserFullscreen}
            canRequestFullscreen={immersive.canRequestFullscreen}
            onRequestFullscreen={immersive.requestBrowserFullscreen}
            onClose={immersive.leave}
            fontStep={immersive.fontStep}
            onChangeFontStep={immersive.changeFontStep}
            showResumeFollowing={immersive.manualBrowsing && immersiveSynced}
            onResumeFollowing={immersive.resumeFollowing}
          />
        )}
      </div>

      {/* Spotify connection link only; song information now opens from the cover. */}
      {!spotify?.connected && (
        <div className="song-print-hide shrink-0 mt-2 sm:mt-4 flex items-center justify-end gap-2">
          <SpotifyLoginButton className="text-[11px] text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)] disabled:opacity-60">{t('song.spotify')}</SpotifyLoginButton>
        </div>
      )}

      {/* Mobile bottom toolbar */}
      <MobileMenu
        data={data} sync={sync} song={song} id={id} router={router}
        furiganaLines={furiganaLines} pipSupported={pipSupported}
        onOpenPiP={handleOpenPiP} onRecolorCover={() => {
          clearCachedSongPalette(id);
          setCoverRefresh((n) => n + 1);
        }} onToggleDotParams={() => setShowDotParams((v) => !v)} onOpenExperiments={() => setShowExperiments(true)} onOpenDownload={() => setShowDownloadDialog(true)} onOpenCategories={currentUserEmail ? () => setShowFavoriteCategories(true) : undefined} onGoToLine={() => setShowGoToLine(true)} showLineNumbers={showLineNumbers} onToggleLineNumbers={() => setShowLineNumbers((v) => !v)} canEdit={canEdit}
      />

      <GoToLineDialog
        key={showGoToLine ? 'go-to-line-open' : 'go-to-line-closed'}
        open={showGoToLine}
        lyricsRaw={data.song.lyrics_raw}
        totalLines={sourceLines.filter((line) => line.trim()).length}
        onClose={() => setShowGoToLine(false)}
        onJump={landOnLine}
      />

      {/* Single-line reading correction from the lyric context menu. Keyed per line so
          every opening starts from the saved annotations. */}
      {song && (
        <FuriganaLineDialog
          key={`furigana-line-${correctLine ?? 'closed'}`}
          open={correctLine !== null}
          songId={id}
          song={song}
          displayedLines={furiganaLines}
          lineIndex={correctLine ?? 0}
          onClose={() => setCorrectLine(null)}
          onOpenWholeSong={() => {
            const line = correctLine;
            setCorrectLine(null);
            router.push(`/songs/${id}/furigana/edit${line === null ? '' : `?line=${line}`}`);
          }}
          onSaved={() => {
            setCorrectLine(null);
            data.showToast('success', t('furigana.saved'));
            void data.refreshSong();
          }}
        />
      )}

      <FavoriteCategoriesDialog
        open={showFavoriteCategories}
        song={song ? { id, title: song.title } : null}
        onCreated={() => {}}
        onChanged={(favorited) => data.showToast('success', t(favorited ? 'home.favoriteSaved' : 'home.favoriteRemoved'))}
        onClose={() => setShowFavoriteCategories(false)}
      />

      {/* Download dialog — replaces the previous three export menu items. */}
      <DownloadDialog open={showDownloadDialog}
          songId={id}
          hasReadingData={hasLyrics && furiganaLines.length > 0}
          hasTranslation={data.hasTranslation}
          translationLangMismatch={data.translationLangMismatch}
          storedTranslationLang={data.storedTranslationLang}
          targetLang={data.targetLang}
          hasSynced={!isEmptyAfterTrim(data.song.lyrics_synced)}
          songTitle={data.song.title}
          songArtist={data.song.artist}
          onClose={() => setShowDownloadDialog(false)}
        />

      {data.debug && showDotParams && (
        <LyricsDotParamsPanel
          params={dotParams}
          onChange={setDotParams}
          onClose={() => setShowDotParams(false)}
        />
      )}

      {showExperiments && (
        <ExperimentsPanel
          spectrumOn={spectrum.captureOn}
          spectrumError={spectrum.error}
          onToggleSpectrum={spectrum.toggle}
          onClose={closeExperiments}
        />
      )}

      {/* Top status stack (issue #282): the partial-translation banner, the
          translation pill and the sync pill all used to copy the same
          `fixed left-1/2 top-3` anchor, so any two of them overlapped (and ate
          each other's buttons). They are now children of one top-center
          container and stack vertically instead. */}
      <SongTopStatusStack>
      {/* Wrong-language banner (issue #281): a target-language switch leaves the
          old cache in place, so the page must say which language is on screen
          and offer the one-tap re-translate instead of looking complete. */}
      {showLangMismatchBanner && (
        <StatusLayer>
        <div className="flex items-center gap-2 rounded-full border border-[var(--warning)]/40 bg-[var(--card)]/95 px-3 py-1.5 text-xs shadow-sm backdrop-blur-sm">
          <Languages className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
          {canEdit ? (
            <button
              type="button"
              onClick={() => void data.handleTranslate(true)}
              className="text-[var(--foreground)]"
            >
              {t('song.translationLangMismatchBanner', {
                current: targetLangDisplay(data.storedTranslationLang),
                target: targetLangDisplay(data.targetLang),
              })}
            </button>
          ) : (
            <span className="text-[var(--foreground)]">
              {t('song.translationLanguageLabel', { lang: targetLangDisplay(data.storedTranslationLang) })}
            </span>
          )}
          <button
            type="button"
            onClick={() => setLangBannerDismissedAt(langBannerKey)}
            aria-label={t('common.close')}
            className="rounded-full p-0.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        </StatusLayer>
      )}
      {/* Persistent "partial translation" banner (issue #100): once the error
          pill is dismissed there is no other常驻 reminder that the song is
          only partially translated. Show a dismissible "已翻译 X/Y 行，点击继续"
          strip that re-opens the resume flow until the song is complete. */}
      {showPartialBanner && (
        <StatusLayer>
        <div className="flex items-center gap-2 rounded-full border border-[var(--primary)]/30 bg-[var(--card)]/95 px-3 py-1.5 text-xs shadow-sm backdrop-blur-sm">
          <Languages className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
          <button
            type="button"
            onClick={() => {
              setPartialBannerDismissedAt(null);
              void data.handleTranslate();
            }}
            className="text-[var(--foreground)]"
          >
            {t('song.translationPartialBanner', {
              done: String(data.translatedCount),
              total: String(data.translatedCount + data.untranslatedCount),
            })}
          </button>
          <button
            type="button"
            onClick={() => setPartialBannerDismissedAt(data.untranslatedCount)}
            aria-label={t('common.close')}
            className="rounded-full p-0.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        </StatusLayer>
      )}

      {/* Translation status pill — viewport-level (not clipped by the lyrics panel): visible progress while translating, persistent error with dismiss + continue */}
      <StatusLayer>
      <TranslationStatusOverlay
        translating={data.translating}
        translationSaving={data.translationSaving}
        translationProgress={data.translationProgress}
        translationError={data.translationError}
        translationStage={data.translationStage}
        translationReasoning={data.translationReasoning}
        showTranslationReasoning={data.showTranslationReasoning}
        onToggleReasoning={data.toggleTranslationReasoning}
        onDismissError={data.dismissTranslationError}
        onCloseReasoning={data.toggleTranslationReasoning}
        onCopyReasoning={() => void data.copyReasoning()}
        onExportReasoning={() => void data.exportReasoning()}
        onClearReasoning={() => void data.clearReasoning()}
        onContinue={() => void data.handleTranslate()}
        onCancel={data.cancelTranslate}
      />
      </StatusLayer>
      {/* Sync status pill — stacked under the translation pill instead of sharing its anchor */}
      <StatusLayer>
      <SyncStatusOverlay syncing={data.syncing} stage={data.syncStage} onCancel={data.cancelSync} />
      </StatusLayer>
      </SongTopStatusStack>
      {data.toast && <Toast type={data.toast.type} message={data.toast.msg} actionLabel={data.toast.actionLabel} onAction={data.toast.onAction} />}

      <Dialog open={showSongInfo} onClose={() => setShowSongInfo(false)} title={t('song.info')} overlayOpacity={.6}
        initialFocusRef={songInfoCloseRef}
        className="w-full max-w-md overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-2xl">
            <header className="flex items-center gap-3 border-b border-[var(--border)] px-4 py-3 sm:px-5 sm:py-4">
              <span className="song-accent-surface inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full">
                <Info className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <h2 id="song-info-title" className="truncate text-sm font-semibold sm:text-base">{t('song.info')}</h2>
                <p className="truncate text-xs text-[var(--muted-foreground)]">{song.title}{song.artist && <> / <ArtistLinks artist={song.artist} /></>}</p>
              </div>
              <button
                type="button"
                ref={songInfoCloseRef}
                onClick={() => setShowSongInfo(false)}
                className="rounded-md p-2 text-[var(--muted-foreground)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                aria-label={t('common.close')}
                title={t('common.close')}
              >
                <X className="h-4 w-4" />
              </button>
            </header>

            <div className="grid gap-2 p-4 text-xs sm:p-5">
              <div className="rounded-lg bg-[var(--accent)] px-3 py-2.5 text-[var(--muted-foreground)]">
                {t('common.created')}{formatDbDateTime(song.created_at, bcp47)}
              </div>
              <div className="rounded-lg bg-[var(--accent)] px-3 py-2.5 text-[var(--muted-foreground)]">
                {t('common.updated')}{formatDbDateTime(song.updated_at, bcp47)}
              </div>
              {hasSyncData && (
                <div className="rounded-lg bg-[var(--accent)] px-3 py-2.5 text-[var(--success)]">
                  {t('common.linesSynced', { count: String(syncLines.length) })}
                </div>
              )}
              <div className="rounded-lg bg-[var(--accent)] px-3 py-2.5 text-[var(--muted-foreground)]">
                {t('song.lyricsSource', { source: lyricsSourceLabel })}
              </div>
              <div className={`rounded-lg bg-[var(--accent)] px-3 py-2.5 ${(song.lyrics_confidence ?? 100) >= 90 ? 'text-[var(--success)]' : (song.lyrics_confidence ?? 100) >= 75 ? 'text-[var(--warning)]' : 'text-[var(--destructive)]'}`}>
                {t('song.lyricsConfidence', { confidence: String(song.lyrics_confidence ?? 100) })}
              </div>
              {song.lyrics_needs_review === 1 && (
                <div className="rounded-lg bg-[var(--accent)] px-3 py-2.5 text-[var(--warning)]">
                  {t('song.lyricsNeedsReview')}
                </div>
              )}
              {song.spotify_track_id && (
                <div className="break-all rounded-lg bg-[var(--accent)] px-3 py-2.5 text-[var(--muted-foreground)]">
                  {t('song.spotifyTrackId', { id: song.spotify_track_id })}
                </div>
              )}
              {song.spotify_album && (
                <div className="rounded-lg bg-[var(--accent)] px-3 py-2.5 text-[var(--muted-foreground)]">
                  {t('song.spotifyAlbum', { album: song.spotify_album })}
                </div>
              )}
              {/* Terminology table (issue #341): it constrains every later
                  translation, so it is inspectable here. Editing lives on the
                  edit page (GlossaryPanel). */}
              <div className="rounded-lg bg-[var(--accent)] px-3 py-2.5">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-medium text-[var(--foreground)]">{t('song.glossaryTitle')}</span>
                  <span className={glossary.state === 'failed' || glossary.state === 'damaged' ? 'text-[var(--warning)]' : 'text-[var(--muted-foreground)]'}>
                    {glossary.state === 'failed'
                      ? t('song.glossaryFailedTag')
                      : glossary.state === 'damaged'
                        ? t('song.glossaryDamagedTag')
                        : glossary.state === 'ok' && glossary.entries.length > 0
                          ? t('song.glossaryCount', { count: String(glossary.entries.length) })
                          : glossary.state === 'ok'
                            ? t('song.glossaryEmpty')
                            : t('song.glossaryNotExtracted')}
                  </span>
                </div>
                {glossary.entries.length > 0 && (
                  <ul className="flex flex-col gap-0.5 text-[11px] text-[var(--muted-foreground)]">
                    {glossary.entries.map((entry, index) => (
                      <li key={`${entry.original}-${index}`} className="break-words">
                        {entry.original} <span className="opacity-60">→</span> {entry.translation}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <footer className="flex justify-end border-t border-[var(--border)] px-4 py-3 sm:px-5">
              <button
                type="button"
                onClick={() => setShowSongInfo(false)}
                className="song-editor-primary-button rounded-md px-4 py-2 text-xs font-medium"
              >
                {t('common.close')}
              </button>
            </footer>
      </Dialog>

      <ConfirmDialog
        open={data.deleteConfirm}
        title={t('dialog.deleteConfirmTitle', { title: song?.title || '' })}
        /* A failed delete keeps the dialog open and appends the localized
           reason here instead of closing as if it had succeeded (issue #395). */
        body={data.deleteError ? `${t('dialog.deleteConfirmBody')}\n${data.deleteError}` : t('dialog.deleteConfirmBody')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        variant="danger"
        pending={data.deleting}
        onConfirm={() => void data.confirmDelete()}
        onCancel={() => data.setDeleteConfirm(false)}
      />
      <ConfirmDialog
        open={showSyncConfirm}
        title={t('song.syncConfirmTitle')}
        body={t('song.syncConfirmBody')}
        confirmLabel={t('song.sync')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          setShowSyncConfirm(false);
          void data.handleSync();
        }}
        onCancel={() => setShowSyncConfirm(false)}
      />
      <ConfirmDialog
        open={!!data.importAlert}
        title={t('dialog.importErrorTitle')}
        body={data.importAlert?.message}
        confirmLabel={data.importAlert?.manualCreateUrl ? t('home.createManually') : t('common.confirm')}
        cancelLabel={data.importAlert?.manualCreateUrl ? t('common.cancel') : undefined}
        alert={!data.importAlert?.manualCreateUrl}
        onConfirm={() => {
          const url = data.importAlert?.manualCreateUrl;
          data.setImportAlert(null);
          if (url) router.push(url);
        }}
        onCancel={() => data.setImportAlert(null)}
      />
      <ConfirmDialog
        open={!!data.importReview}
        title={t('home.importReviewTitle')}
        body={data.importReview ? artistLinkedDialogBody(t('home.importReviewBody', {
          title: data.importReview.title,
          source: data.importReview.source,
          confidence: String(data.importReview.confidence),
          lines: String(data.importReview.lines),
          preview: data.importReview.preview,
          matched: data.importReview.match?.title ? t('home.importReviewMatched', {
            matchedTitle: data.importReview.match.title,
            matchedArtist: ARTIST_LINK_MARKER,
            matchedLink: data.importReview.match.link,
            ambiguous: data.importReview.match.ambiguous ? t('home.importReviewMatchedAmbiguous') : '',
          }) : '',
        }), data.importReview.match?.artist) : ''}
        confirmLabel={t('home.importReviewConfirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void data.confirmImportReview()}
        onCancel={() => data.setImportReview(null)}
      />
      <ConfirmDialog
        open={!!data.lowConfidenceSync}
        title={t('song.syncLowConfidenceTitle')}
        body={data.lowConfidenceSync ? artistLinkedDialogBody(t('song.syncLowConfidenceBody', {
          matched: data.lowConfidenceSync.match?.title ? t('song.syncLowConfidenceMatched', {
            matchedTitle: data.lowConfidenceSync.match.title,
            matchedArtist: ARTIST_LINK_MARKER,
            matchedLink: data.lowConfidenceSync.match.link,
            ambiguous: data.lowConfidenceSync.match.ambiguous ? t('home.importReviewMatchedAmbiguous') : '',
          }) : '',
        }), data.lowConfidenceSync.match?.artist) : ''}
        confirmLabel={t('song.syncLowConfidenceConfirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={data.confirmLowConfidenceSync}
        onCancel={data.cancelLowConfidenceSync}
      >
        {data.lowConfidenceSync && (
          <SyncCandidatePreview
            sourceLabel={LYRICS_SOURCE_KEYS[data.lowConfidenceSync.source]
              ? t(LYRICS_SOURCE_KEYS[data.lowConfidenceSync.source])
              : data.lowConfidenceSync.source}
            confidence={data.lowConfidenceSync.confidence}
            lines={data.lowConfidenceSync.lines}
            text={data.lowConfidenceSync.lrc}
          />
        )}
        {data.lowConfidenceSync?.diff && (
          <LyricsDiffPreview diff={data.lowConfidenceSync.diff} />
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={!!data.plainHitSync}
        title={t('song.plainHitTitle')}
        body={artistLinkedDialogBody(t('song.plainHitBody', {
          source: data.plainHitSync
            ? (LYRICS_SOURCE_KEYS[data.plainHitSync.source]
              ? t(LYRICS_SOURCE_KEYS[data.plainHitSync.source])
              : data.plainHitSync.source)
            : '',
          matched: data.plainHitSync?.match?.title ? t('song.plainHitMatched', {
            matchedTitle: data.plainHitSync.match.title,
            matchedArtist: ARTIST_LINK_MARKER,
            matchedLink: data.plainHitSync.match.link,
            ambiguous: data.plainHitSync.match.ambiguous ? t('home.importReviewMatchedAmbiguous') : '',
          }) : '',
        }), data.plainHitSync?.match?.artist)}
        confirmLabel={t('song.plainHitConfirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={data.confirmPlainSync}
        onCancel={data.cancelPlainSync}
      >
        {data.plainHitSync && (
          <SyncCandidatePreview
            sourceLabel={LYRICS_SOURCE_KEYS[data.plainHitSync.source]
              ? t(LYRICS_SOURCE_KEYS[data.plainHitSync.source])
              : data.plainHitSync.source}
            confidence={data.plainHitSync.confidence}
            lines={data.plainHitSync.plain.split('\n').filter((l: string) => l.trim()).length}
            text={data.plainHitSync.plain}
          />
        )}
        {data.plainHitSync?.diff && (
          <LyricsDiffPreview diff={data.plainHitSync.diff} />
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={!!data.diffConfirm}
        title={t('song.syncDiffConfirmTitle')}
        body={t('song.syncDiffConfirmBody')}
        confirmLabel={t('song.sync')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void data.confirmDiffSync()}
        onCancel={data.cancelDiffSync}
      >
        {data.diffConfirm && (
          <LyricsDiffPreview diff={data.diffConfirm.diff} />
        )}
      </ConfirmDialog>
    </div>
  );
}

