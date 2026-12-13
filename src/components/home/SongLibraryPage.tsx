'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { Music, Plus, Unlink, Download, ExternalLink, Loader2, Search, Disc3, RefreshCw, ChevronRight, Tags, X } from 'lucide-react';
import ConfirmDialog, { ARTIST_LINK_MARKER, artistLinkedDialogBody } from '@/components/ConfirmDialog';
import ArtistLinks from '@/components/ArtistLinks';
import SongItemCard from '@/components/SongItemCard';
import CoverImage from '@/components/CoverImage';
import NowPlayingMetadata from '@/components/NowPlayingMetadata';
import Toast from '@/components/Toast';
import SpotifyLoginButton from '@/components/SpotifyLoginButton';
import { useI18n } from '@/lib/i18n';
import type { SongItem } from '@/lib/types';
import type { ImportAlertState, ImportReviewState } from '@/hooks/models';
import { importErrorMsg } from '@/lib/import-errors';
import SongFilterBar, { type SongViewMode } from '@/components/home/SongFilterBar';
import CollectionsPanel, { UNCLASSIFIED_COLLECTION_FILTER } from '@/components/home/CollectionsPanel';
import FavoriteCategoriesDialog, { type FavoriteCategories } from '@/components/home/FavoriteCategoriesDialog';
import PlaylistImportDialog from '@/components/home/PlaylistImportDialog';
import { findBestMatch, isSongPlaying } from '@/lib/match';
import { useNowPlaying } from '@/hooks/useNowPlaying';
import { applySignedOutSession, useAuthSession } from '@/lib/auth-session';
import { cacheSongCovers } from '@/lib/song-cover-cache';
import { observeVisibleSongs, precacheSongLyrics } from '@/lib/song-lyrics-precache';
import { buildManualCreateUrl } from '@/lib/song-prefill';
import { setCachedSongs, useCachedSongs } from '@/lib/song-list-cache';
import { useIsOffline, useSongOfflineStatus } from '@/lib/offline-copies';
import { useStoredPreference } from '@/lib/browser-storage';
import { useLyricsAutoCache } from '@/hooks/useLyricsAutoCache';
import { requestSongList } from '@/lib/song-list-fetch';
import { buildAlbumList, type AlbumList } from '@/lib/song-albums';
import { noResultsMessage } from '@/lib/search-filter-a11y';
import { matchesSongSearch, searchTerms } from '@/lib/search-normalize';
import { buildSearchSnippet } from '@/lib/search-snippet';
import { clearCollectionFilterLabel } from '@/lib/song-card-a11y';

type ToastState = { type: 'success' | 'error'; msg: string; actionSong?: { id: string; title: string } } | null;
const EMPTY_SONG_IDS = new Set<string>();
const EMPTY_ALBUM_VIEW: AlbumList<SongItem> = { groups: [], looseSongs: [], trackCount: 0 };

export type SongLibraryKind = 'songs' | 'albums';
const viewModeKey = (listKind: SongLibraryKind) => `jplrc:${listKind}:view-mode`;

/** `grid` is the only stored value; anything else (or nothing) means `list`. */
const parseSongViewMode = (raw: string | null): SongViewMode => (raw === 'grid' ? 'grid' : 'list');

/** URL contract for the library filters. Leave unrelated params (OAuth notices) alone. */
type LibraryUrlFilters = {
  q: string;
  mine: boolean;
  favorites: boolean;
  collection: string | null;
};

function readLibraryUrlFilters(params: URLSearchParams): LibraryUrlFilters {
  const favorites = params.get('favorites') === '1';
  return {
    q: params.get('q') ?? '',
    mine: params.get('mine') === '1',
    favorites,
    // A collection filter only means anything while favorites are on.
    collection: favorites ? (params.get('collection') || null) : null,
  };
}

function writeLibraryUrlFilters(params: URLSearchParams, filters: LibraryUrlFilters): URLSearchParams {
  const next = new URLSearchParams(params);
  const setFlag = (key: string, on: boolean) => {
    if (on) next.set(key, '1');
    else next.delete(key);
  };
  if (filters.q) next.set('q', filters.q);
  else next.delete('q');
  setFlag('mine', filters.mine);
  setFlag('favorites', filters.favorites);
  if (filters.favorites && filters.collection) next.set('collection', filters.collection);
  else next.delete('collection');
  return next;
}

export default function SongLibraryPage({ listKind }: { listKind: SongLibraryKind }) {
  const { t, bcp47 } = useI18n();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // The root layout reads cookies/headers, so this route is dynamic: server and
  // first client render see the same params (no hydration mismatch).
  const initialUrlFilters = readLibraryUrlFilters(new URLSearchParams(searchParams.toString()));
  // The session cache is read after hydration: the server cannot see it, so
  // seeding state from it during render would break the SSR markup (issue #419).
  const cachedSongs = useCachedSongs<SongItem>();
  const [songs, setSongs] = useState<SongItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const { session } = useAuthSession();
  // A cached session renders immediately; the hook revalidates it on every page entry.
  const spotify = session?.spotify ?? null;
  const currentUser = session?.user ?? null;
  const { data: nowPlaying, syncState: nowPlayingSync, resumeSync: resumeNowPlaying } = useNowPlaying(!!spotify?.connected);
  const [importing, setImporting] = useState(false);
  const [toast, setToast] = useState<ToastState>(() => {
    const error = searchParams.get('spotify_error');
    const success = searchParams.get('spotify');
    if (error) {
      const keyMap: Record<string, string> = {
        denied: 'home.spotifyDenied',
        token_failed: 'home.spotifyTokenFailed',
        no_identity: 'home.spotifyNoIdentity',
        blocked: 'home.spotifyBlocked',
        invalid_profile: 'home.spotifyInvalidProfile',
        passphrase_required: 'home.spotifyPassphraseRequired',
        state_mismatch: 'home.spotifyStateMismatch',
      };
      return { type: 'error', msg: t(keyMap[error] || 'home.spotifyTokenFailed') };
    }
    return success === 'connected' ? { type: 'success', msg: t('home.spotifyConnected') } : null;
  });
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);
  const [disconnectConfirm, setDisconnectConfirm] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [importAlert, setImportAlert] = useState<ImportAlertState | null>(null);
  const [importReview, setImportReview] = useState<ImportReviewState | null>(null);
  const [searchQuery, setSearchQuery] = useState(() => initialUrlFilters.q);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  // Hydration-safe: the stored mode is adopted after hydration (issue #419).
  const [songViewMode, setSongViewMode] = useStoredPreference(viewModeKey(listKind), parseSongViewMode);
  // Issue #671: readers on metered connections can stop speculative lyric
  // requests without losing already cached copies or direct song opens.
  const [autoCacheLyrics, setAutoCacheLyrics] = useLyricsAutoCache();
  const [collapsedAlbums, setCollapsedAlbums] = useState<Set<string>>(new Set());
  // Stable, SSR-safe prefix for the album group header/content id pairs (#318).
  const albumGroupIdPrefix = useId();
  const [mySongsOnly, setMySongsOnly] = useState(() => initialUrlFilters.mine);
  const [favoritesOnly, setFavoritesOnly] = useState(() => initialUrlFilters.favorites);
  const [showPlaylistImport, setShowPlaylistImport] = useState(false);
  const [favorites, setFavorites] = useState<Set<string>>(new Set());
  const [collections, setCollections] = useState<{ id: string; name: string; songCount: number }[]>([]);
  const [filterCollection, setFilterCollection] = useState<string | null>(() => initialUrlFilters.collection);
  const [collectionSongs, setCollectionSongs] = useState<{ id: string; ids: Set<string> } | null>(null);
  const [favoriteDialogSong, setFavoriteDialogSong] = useState<{ id: string; title: string } | null>(null);
  const [favoritePending, setFavoritePending] = useState<Set<string>>(new Set());
  const favoritePendingRef = useRef(new Set<string>());
  const closeFavoriteDialog = useCallback(() => setFavoriteDialogSong(null), []);
  const router = useRouter();
  const nowPlayingCardRef = useRef<HTMLDivElement>(null);
  const updateNowPlayingPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const card = nowPlayingCardRef.current;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    card.style.setProperty('--now-playing-pointer-x', `${event.clientX - rect.left}px`);
    card.style.setProperty('--now-playing-pointer-y', `${event.clientY - rect.top}px`);
  };
  const setNowPlayingTouching = (touching: boolean) => {
    const card = nowPlayingCardRef.current;
    if (!card) return;
    if (touching) card.dataset.touching = 'true';
    else delete card.dataset.touching;
  };
  const handleNowPlayingPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    updateNowPlayingPointer(event);
    if (event.pointerType === 'touch') setNowPlayingTouching(true);
  };
  const handleNowPlayingPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') setNowPlayingTouching(false);
  };
  const handleNowPlayingPointerCancel = () => setNowPlayingTouching(false);

  const showToast = (type: 'success' | 'error', msg: string) => {
    setToast({ type, msg });
  };

  // Extract the language-independent error code from a failed write response
  // (mirrors the song detail page's requestPublicErrorMsg error-code mapping).
  // Network errors and non-JSON bodies surface as `undefined`.
  const readErrorCode = async (res: Response): Promise<string | undefined> => {
    try {
      const body = await res.json();
      return typeof body?.error === 'string' ? body.error : undefined;
    } catch {
      return undefined;
    }
  };

  // Map write-operation error codes to localized messages. Unknown codes fall
  // back to the per-operation fallback key — never surface raw error strings.
  const writeErrorMsg = (code: string | undefined, fallbackKey: string): string => {
    const keyMap: Record<string, string> = {
      login_required: 'home.errorLoginRequired',
      unauthorized: 'home.errorLoginRequired',
      forbidden: 'home.errorForbidden',
      song_not_found: 'song.notFound',
      collection_not_found: 'home.collectionNotFound',
      name_required: 'home.collectionNameRequired',
    };
    const key = typeof code === 'string' ? keyMap[code] : undefined;
    return key ? t(key) : t(fallbackKey);
  };

  const applySongListResult = useCallback((result: { songs: SongItem[]; ok: boolean }) => {
    // setState only happens inside a .then() callback (never synchronously in an
    // effect body), so react-hooks/set-state-in-effect stays satisfied.
    const { songs: data, ok } = result;
    if (ok) {
      setSongs(data);
      cacheSongCovers(data);
      setCachedSongs(data);
      setLoadError(false);
    } else {
      // Network / HTTP / invalid-body failure: keep current list & cache.
      setLoadError(true);
    }
    setLoading(false);
    setRefreshing(false);
  }, []);

  const retryLoad = (mode: 'all' | 'mine') => {
    // Event-handler path: safe to set in-flight state synchronously.
    // With cached data present keep the list visible (refreshing); without it,
    // fall back to the full loading skeleton.
    if (songs.length === 0) setLoading(true);
    setRefreshing(true);
    void requestSongList(mode).then(applySongListResult);
  };

  useEffect(() => {
    if (!toast) return;
    // An action toast is the only path into category management right after a
    // first-time favorite, so it must outlive a glance (#392). Plain notices
    // keep the shorter dwell.
    const timer = window.setTimeout(() => setToast(null), toast.actionSong ? 8000 : 3000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // ─── Handle Spotify OAuth redirect params ───
  useEffect(() => {
    const error = searchParams.get('spotify_error');
    const success = searchParams.get('spotify');

    if (error || success) {
      // The initial toast was derived during state initialization; only clean the URL here.
      const url = new URL(window.location.href);
      url.searchParams.delete('spotify_error');
      url.searchParams.delete('spotify');
      window.history.replaceState({}, '', url.pathname + url.search);
    }
  }, [searchParams]);

  // ─── Mirror search & filter state into the URL ───
  // Keeps the query/filters shareable and restores them after a song page
  // round trip. `replace` avoids stuffing every keystroke into the history.
  const urlSyncTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    const next = writeLibraryUrlFilters(
      new URLSearchParams(searchParams.toString()),
      { q: searchQuery.trim(), mine: mySongsOnly, favorites: favoritesOnly, collection: filterCollection },
    );
    // history.replaceState is invisible to the router, so strip the OAuth
    // notice here as well or the notice would come back with the next sync.
    next.delete('spotify_error');
    next.delete('spotify');
    const targetSearch = next.toString();
    const currentSearch = searchParams.toString();
    if (targetSearch === currentSearch) return;
    if (urlSyncTimer.current !== undefined) window.clearTimeout(urlSyncTimer.current);
    urlSyncTimer.current = window.setTimeout(() => {
      router.replace(`${pathname}${targetSearch ? `?${targetSearch}` : ''}`, { scroll: false });
    }, 300);
    return () => {
      if (urlSyncTimer.current !== undefined) window.clearTimeout(urlSyncTimer.current);
    };
  }, [searchQuery, mySongsOnly, favoritesOnly, filterCollection, pathname, router, searchParams]);

  // Adopt the session cache once, on the first post-hydration render, so a
  // returning reader sees the previous list instead of the loading skeleton.
  const adoptedCache = useRef(false);
  useEffect(() => {
    if (adoptedCache.current || !cachedSongs) return;
    adoptedCache.current = true;
    cacheSongCovers(cachedSongs);
    setSongs((previous) => (previous.length > 0 ? previous : cachedSongs));
    setLoading(false);
  }, [cachedSongs]);

  useEffect(() => {
    if (!currentUser?.email) return;
    // Cached identity may be shown first; refresh-backed state re-runs this only when it changed.
    fetch('/api/songs?favorites=1').then(r => r.json()).then(favs => {
      setFavorites(new Set(favs.map((f: { id: string }) => f.id)));
    }).catch(() => {});
    fetch('/api/collections').then(r => r.json()).then(setCollections).catch(() => {});
  }, [currentUser?.email]);

  // The single list loader: runs on mount and whenever "my songs" changes.
  useEffect(() => {
    void requestSongList(mySongsOnly ? 'mine' : 'all').then(applySongListResult);
  }, [mySongsOnly, applySongListResult]);

  useEffect(() => {
    if (!favoritesOnly || !filterCollection || !currentUser?.email) return;
    const controller = new AbortController();
    const url = filterCollection === UNCLASSIFIED_COLLECTION_FILTER
      ? '/api/songs?favorites=1&unclassified=1'
      : `/api/collections/${encodeURIComponent(filterCollection)}/songs`;
    fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('collection_load_failed');
        const data: unknown = await response.json();
        if (!Array.isArray(data)) throw new Error('collection_load_failed');
        setCollectionSongs({ id: filterCollection, ids: new Set(data.map((song: { id: string }) => song.id)) });
      })
      .catch(() => {
        if (!controller.signal.aborted) setToast({ type: 'error', msg: t('home.loadFailed') });
      });
    return () => controller.abort();
  }, [favoritesOnly, filterCollection, currentUser?.email, t]);

  const handleDelete = (id: string, title: string) => {
    setDeleteTarget({ id, title });
    setDeleteError(null);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      const res = await fetch(`/api/songs/${deleteTarget.id}`, { method: 'DELETE' });
      if (res.ok) {
        setSongs((prev) => prev.filter((s) => s.id !== deleteTarget.id));
        setDeleteTarget(null);
        setDeleteError(null);
        showToast('success', t('home.deleted'));
      } else {
        // Keep the dialog open and surface the failure inline so the user can
        // retry — never close as if the delete had succeeded.
        const code = await readErrorCode(res);
        setDeleteError(writeErrorMsg(code, 'home.deleteFailed'));
      }
    } catch {
      setDeleteError(t('home.deleteFailed'));
    }
  };

  const handleDisconnect = async () => {
    const response = await fetch('/api/spotify/status', { method: 'DELETE' });
    if (response.ok) applySignedOutSession();
  };

  const handleImport = async () => {
    if (!nowPlaying?.track) return;
    setImporting(true);
    try {
      const res = await fetch('/api/songs/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: nowPlaying.track.name, artist: nowPlaying.track.artist, spotify_track_id: nowPlaying.track.id }),
      });
      const data = await res.json();
      if (data.needsReview) {
        // Low-confidence candidate — show the summary and ask before saving.
        setImportReview({
          title: nowPlaying.track.name,
          artist: nowPlaying.track.artist,
          spotifyTrackId: nowPlaying.track.id,
          source: data.source,
          confidence: data.confidence,
          lines: data.lines,
          preview: data.preview,
          synced: data.synced,
          match: data.match,
        });
        return;
      }
      if (!res.ok || data.error) {
        setImportAlert({
          message: importErrorMsg(t, data.error, 'home.importErrorDefault'),
          manualCreateUrl: buildManualCreateUrl(data),
        });
        return;
      }
      router.push(`/songs/${data.id}`);
    } catch {
      showToast('error', t('home.importFailed'));
    } finally {
      setImporting(false);
    }
  };

  /** Re-run the import with `confirm_review` after the user accepted the candidate. */
  const confirmImportReview = async () => {
    if (!importReview || !nowPlaying?.track) return;
    setImporting(true);
    try {
      const res = await fetch('/api/songs/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: importReview.title, artist: importReview.artist, spotify_track_id: importReview.spotifyTrackId ?? nowPlaying.track.id, confirm_review: true }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        setImportAlert({
          message: importErrorMsg(t, data.error, 'home.importErrorDefault'),
          manualCreateUrl: buildManualCreateUrl(data),
        });
        return;
      }
      router.push(`/songs/${data.id}`);
    } catch {
      showToast('error', t('home.importFailed'));
    } finally {
      setImporting(false);
      setImportReview(null);
    }
  };

  const handlePlaylistImported = (songs: SongItem[]) => {
    setSongs(songs);
    cacheSongCovers(songs);
    setCachedSongs(songs);
  };

  const handleToggleFavorite = async (song: SongItem) => {
    if (favorites.has(song.id)) {
      setToast(null);
      setFavoriteDialogSong({ id: song.id, title: song.title });
      return;
    }
    // A second click while the first POST is in flight must not open an empty
    // dialog or submit two writes (React state alone updates too late).
    if (favoritePendingRef.current.has(song.id)) return;
    favoritePendingRef.current.add(song.id);
    setFavoritePending(new Set(favoritePendingRef.current));
    try {
      const res = await fetch(`/api/songs/${song.id}/favorite`, { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.favorited === true) {
        setFavorites((prev) => new Set(prev).add(song.id));
        if (filterCollection === UNCLASSIFIED_COLLECTION_FILTER) {
          setCollectionSongs((prev) => prev?.id === UNCLASSIFIED_COLLECTION_FILTER
            ? { ...prev, ids: new Set(prev.ids).add(song.id) } : prev);
        }
        setToast({ type: 'success', msg: t('home.favoriteAdded'), actionSong: { id: song.id, title: song.title } });
      } else {
        showToast('error', writeErrorMsg(data?.error, 'home.favoriteToggleFailed'));
      }
    } catch {
      showToast('error', t('home.favoriteToggleFailed'));
    } finally {
      favoritePendingRef.current.delete(song.id);
      setFavoritePending(new Set(favoritePendingRef.current));
    }
  };

  const handleFavoriteChanged = (songId: string, favorited: boolean, categories: FavoriteCategories) => {
    setFavorites((prev) => {
      const next = new Set(prev);
      if (favorited) next.add(songId); else next.delete(songId);
      return next;
    });
    setCollectionSongs((prev) => {
      if (!prev || prev.id !== filterCollection) return prev;
      const next = new Set(prev.ids);
      const belongs = prev.id === UNCLASSIFIED_COLLECTION_FILTER
        ? categories.inUnclassified : categories.collectionIds.includes(prev.id);
      if (favorited && belongs) next.add(songId);
      else next.delete(songId);
      return { ...prev, ids: next };
    });
    void fetch('/api/collections').then((response) => response.ok ? response.json() : null)
      .then((result) => { if (Array.isArray(result)) setCollections(result); }).catch(() => {});
    showToast('success', t(favorited ? 'home.favoriteSaved' : 'home.favoriteRemoved'));
  };

  // Category management lives in CollectionsPanel (#392). Each handler returns
  // whether the server acknowledged the write so the panel can keep the typed
  // name / inline editor open on failure instead of silently discarding input.
  const handleCreateCollection = async (name: string): Promise<boolean> => {
    try {
      const res = await fetch('/api/collections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        showToast('error', writeErrorMsg(data?.error, 'home.collectionCreateFailed'));
        return false;
      }
      setCollections((prev) => [...prev, { id: data.id, name: data.name, songCount: 0 }]);
      showToast('success', t('home.collectionCreated'));
      return true;
    } catch {
      showToast('error', t('home.collectionCreateFailed'));
      return false;
    }
  };

  const handleRenameCollection = async (collectionId: string, name: string): Promise<boolean> => {
    try {
      const res = await fetch(`/api/collections/${encodeURIComponent(collectionId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) {
        const code = await readErrorCode(res);
        showToast('error', writeErrorMsg(code, 'home.collectionRenameFailed'));
        // A 404 means the row is already gone server-side; drop the stale chip
        // instead of offering a rename that can never succeed.
        if (code === 'collection_not_found') {
          setCollections((prev) => prev.filter((collection) => collection.id !== collectionId));
          if (filterCollection === collectionId) setFilterCollection(null);
        }
        // `false` keeps the panel's inline editor open with the typed name.
        return false;
      }
      setCollections((prev) => prev.map((collection) => collection.id === collectionId
        ? { ...collection, name } : collection));
      showToast('success', t('home.collectionRenamed'));
      return true;
    } catch {
      // Network failure: the row keeps its old name and the inline editor stays
      // open, so a rejected rename never looks like a success.
      showToast('error', t('home.collectionRenameFailed'));
      return false;
    }
  };

  const handleDeleteCollection = async (collectionId: string): Promise<boolean> => {
    try {
      const res = await fetch(`/api/collections/${encodeURIComponent(collectionId)}`, { method: 'DELETE' });
      if (!res.ok) {
        // Only drop the row when the server actually deleted it; a failed DELETE
        // followed by a refresh would otherwise resurrect the collection.
        const code = await readErrorCode(res);
        showToast('error', writeErrorMsg(code, 'home.collectionDeleteFailed'));
        if (code === 'collection_not_found') {
          setCollections((prev) => prev.filter((collection) => collection.id !== collectionId));
          if (filterCollection === collectionId) setFilterCollection(null);
        }
        return false;
      }
      // Favorites are untouched: deleting a category only drops the grouping.
      setCollections((prev) => prev.filter((collection) => collection.id !== collectionId));
      if (filterCollection === collectionId) setFilterCollection(null);
      return true;
    } catch {
      showToast('error', t('home.collectionDeleteFailed'));
      return false;
    }
  };

  // Manual lyric discovery may reuse an exact title/artist across release IDs.
  // isSongPlaying stays strict so another recording never drives sync/highlighting.
  const matchedSong = findBestMatch(songs, nowPlaying?.track, currentUser?.email, 'lyrics');
  const visibleFavorites = currentUser ? favorites : EMPTY_SONG_IDS;
  const visibleCollection = currentUser && favoritesOnly ? filterCollection : null;
  const visibleCollectionSongs = visibleCollection && collectionSongs?.id === visibleCollection
    ? collectionSongs.ids : EMPTY_SONG_IDS;
  // Name of the applied category filter, once its membership has actually
  // loaded — an in-flight fetch also yields 0 visible songs and must not claim
  // the collection is empty (#392).
  const collectionSongsLoaded = !!visibleCollection && collectionSongs?.id === visibleCollection;
  const activeCollectionName = collectionSongsLoaded
    ? (visibleCollection === UNCLASSIFIED_COLLECTION_FILTER
      ? t('home.favoriteUnclassified')
      : collections.find((collection) => collection.id === visibleCollection)?.name ?? null)
    : null;

  // Filter songs by search query (mySongsOnly is handled server-side via ?mine=1).
  // Whitespace-only input is not a filter: the toolbar hides its chip for it, so
  // filtering on it would resurrect the "invisible filter" this issue is about.
  const appliedSearch = searchQuery.trim();
  // Comparison only (#426): NFKC + kana folding + lowercase on both sides, so
  // 「サヨナラ」 finds 「さよなら」 and 「ｓｅａｇｌａｓｓ」 finds 「seaglass」. Album name is
  // part of the haystack in both views — it was only searched in the album list,
  // which made the identical query work on one page and fail on the other.
  const searchTermList = searchTerms(appliedSearch);
  const filteredSongs = songs.filter((s) => {
    if (currentUser && favoritesOnly && !visibleFavorites.has(s.id)) return false;
    if (visibleCollection && !visibleCollectionSongs.has(s.id)) return false;
    if (searchTermList.length > 0) return matchesSongSearch(s, searchTermList);
    return true;
  });
  const toggleAlbumCollapse = useCallback((key: string) => {
    setCollapsedAlbums((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);
  // Songs without an album, and single-track albums whose title equals the track
  // title, are not dropped: they are the album view's loose songs, rendered flat
  // below the groups and counted in the header (#425).
  const albumView = listKind === 'albums' ? buildAlbumList(filteredSongs) : EMPTY_ALBUM_VIEW;
  const albumGroups = albumView.groups;
  const albumLooseSongs = albumView.looseSongs;
  const albumTrackCount = albumView.trackCount;
  const collapseAllAlbums = () => {
    setCollapsedAlbums(new Set(albumGroups.map((group) => group.key)));
  };
  const expandAllAlbums = () => setCollapsedAlbums(new Set());
  const allAlbumsCollapsed = albumGroups.length > 0 && albumGroups.every((group) => collapsedAlbums.has(group.key));
  const allAlbumsExpanded = albumGroups.every((group) => !collapsedAlbums.has(group.key));
  const visibleSongIds = filteredSongs.map((song) => song.id).join(',');
  // The first-paint list cache is not proof a song's lyrics are offline (#566).
  const isOffline = useIsOffline();
  const offlineStatus = useSongOfflineStatus(filteredSongs.map((song) => song.id), { defaultRequestOnly: true });
  const songListRef = useRef<HTMLDivElement>(null);
  const previousSongRectsRef = useRef<Map<string, DOMRect>>(new Map());

  useLayoutEffect(() => {
    const list = songListRef.current;
    if (!list) return;

    const currentRects = new Map<string, DOMRect>();
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    list.querySelectorAll<HTMLElement>('[data-song-card-id]').forEach((element) => {
      const id = element.dataset.songCardId;
      if (!id) return;
      const nextRect = element.getBoundingClientRect();
      currentRects.set(id, nextRect);

      const previousRect = previousSongRectsRef.current.get(id);
      if (!reduceMotion && previousRect) {
        const deltaX = previousRect.left - nextRect.left;
        const deltaY = previousRect.top - nextRect.top;
        if (deltaX || deltaY) {
          element.animate(
            [
              { transform: `translate(${deltaX}px, ${deltaY}px)` },
              { transform: 'translate(0, 0)' },
            ],
            { duration: 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
          );
        }
      } else if (!reduceMotion && previousSongRectsRef.current.size > 0) {
        element.animate(
          [
            { opacity: 0, transform: 'translateY(8px) scale(0.985)' },
            { opacity: 1, transform: 'translateY(0) scale(1)' },
          ],
          { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        );
      }
    });

    previousSongRectsRef.current = currentRects;
  }, [songViewMode, visibleSongIds]);

  // Issue #588: cache each song's lyrics when its card scrolls into view.
  // The effect re-runs on view/filter changes, but `precacheSongLyrics` is
  // one-shot per id, so revisiting a card never refetches it.
  useEffect(() => {
    if (!autoCacheLyrics) return;
    const stop = observeVisibleSongs(songListRef.current, precacheSongLyrics);
    return () => stop?.();
  }, [autoCacheLyrics, songViewMode, visibleSongIds]);

  // Persisting is `useStoredPreference`'s job, so there is one writer only.
  const changeSongViewMode = setSongViewMode;

  const renderSongCard = (song: SongItem, variant: 'list' | 'grid', hideCover = false) => {
    const isPlaying = nowPlaying?.is_playing && isSongPlaying(song, nowPlaying.track, currentUser?.email);
    const searchSnippet = buildSearchSnippet(song.search_lines, searchTermList);
    return (
      <SongItemCard
        key={song.id}
        song={song}
        variant={variant}
        hideCover={hideCover}
        isPlaying={isPlaying}
        spotifyConnected={!!spotify?.connected}
        canEdit={song.can_edit === true}
        isFavorite={visibleFavorites.has(song.id)}
        locale={bcp47}
        unknownArtistLabel={t('common.unknownArtist')}
        createdByLabel={t('home.createdBy')}
        needsReviewLabel={t('admin.lyricsNeedsReview')}
        emptyLyricsNeverFetchedLabel={t('home.emptyLyricsNeverFetched')}
        emptyLyricsNotFoundLabel={t('home.emptyLyricsNotFound')}
        searchSnippet={searchSnippet}
        offlineAvailable={isOffline && offlineStatus[song.id] === true}
        offlineBadgeLabel={t('song.cached')}
        shareLabel={t('song.share')}
        openSongLabel={(title) => t('home.openSong', { title })}
        favoriteLabel={(title, fav) => t(fav ? 'home.manageFavoriteCategories' : 'home.addToFavorites', { title })}
        favoritePending={favoritePending.has(song.id)}
        deleteLabel={(title) => t('home.deleteSongLabel', { title })}
        onPrefetch={() => precacheSongLyrics(song.id)}
        onToggleFavorite={() => void handleToggleFavorite(song)}
        onShare={() => router.push(`/songs/${song.id}/share`)}
        onDelete={() => handleDelete(song.id, song.title)}
      />
    );
  };

  return (
    <div className="fade-in">
      {/* Header */}
      <div className="mb-6 sm:mb-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">{t(listKind === 'albums' ? 'home.albumList' : 'home.songList')}</h1>
          <p className="text-xs text-[var(--muted-foreground)] mt-1">{loading && songs.length === 0
            ? t('common.loading')
            : listKind === 'albums'
              ? `${t('home.albumCount', { count: albumGroups.length })} · ${t('home.songCount', { count: albumTrackCount })}`
              : `${t('home.songCount', { count: filteredSongs.length })}${(appliedSearch || mySongsOnly || favoritesOnly) && filteredSongs.length !== songs.length ? ` / ${songs.length}` : ''}`}</p>
        </div>
        <div className="flex items-center gap-2 sm:gap-3 w-full sm:w-auto">
          {spotify === null ? null : spotify.connected ? (
            <div className="flex items-center gap-2 flex-1 sm:flex-none">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
              <span className="text-xs text-[var(--muted-foreground)] truncate">{spotify.display_name}</span>
              <button onClick={() => setDisconnectConfirm(true)} className="text-[var(--muted-foreground)] hover:text-[var(--destructive)] transition-colors" title={t('home.disconnect')}>
                <Unlink className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <SpotifyLoginButton className="inline-flex items-center gap-1.5 rounded-md bg-[#1DB954] px-3 py-2 text-xs font-medium text-black transition-opacity hover:opacity-90 disabled:opacity-60 flex-1 sm:flex-none justify-center">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z" /></svg>
              <span>Spotify</span>
            </SpotifyLoginButton>
          )}
          <button onClick={() => router.push('/songs/new')} disabled={!spotify?.connected} className="inline-flex items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 sm:px-4 py-2 text-xs font-medium text-[var(--primary-foreground)] transition-opacity hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed">
            <Plus className="h-3.5 w-3.5" />
            <span>{t('common.new')}</span>
          </button>
          {spotify?.connected && (
            <button
              onClick={() => setShowPlaylistImport(!showPlaylistImport)}
              aria-haspopup="dialog"
              aria-expanded={showPlaylistImport}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-xs font-medium transition-colors ${
                showPlaylistImport
                  ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                  : 'bg-[var(--accent)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
              title={t('home.playlistImport')}
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t('home.playlistImport')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Playlist Import */}
      <PlaylistImportDialog
        open={showPlaylistImport}
        onImported={handlePlaylistImported}
        onClose={() => setShowPlaylistImport(false)}
      />

      {/* Search & Filter: mobile keeps controls on one compact row and expands search on demand. */}
      <SongFilterBar
        isAlbumList={listKind === 'albums'}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        mobileSearchOpen={mobileSearchOpen}
        onToggleMobileSearch={() => setMobileSearchOpen((open) => !open)}
        showUserFilters={!!currentUser}
        favoritesOnly={favoritesOnly}
        onToggleFavorites={() => { setFavoritesOnly((only) => !only); setFilterCollection(null); }}
        mySongsOnly={mySongsOnly}
        onToggleMine={() => setMySongsOnly(!mySongsOnly)}
        viewMode={songViewMode}
        onViewModeChange={changeSongViewMode}
        autoCacheLyrics={autoCacheLyrics}
        onToggleAutoCacheLyrics={() => setAutoCacheLyrics((on) => !on)}
      />

      {/* Say what the shared haystack actually covers (ISSUE #624). The query
          still runs locally over title/artist/album plus derived translation and
          romanized lyric lines; no original-lyric search is claimed (PR #381). */}
      <p className="home-search-scope text-xs text-[var(--muted-foreground)] mt-1 mb-3">
        {t(listKind === 'albums' ? 'home.searchScopeAlbums' : 'home.searchScopeSongs')}
      </p>

      {/* Favorite categories appear directly below the Favorites filter. */}
      {currentUser && favoritesOnly && (
        <CollectionsPanel
          collections={collections}
          filterCollection={filterCollection}
          onFilterChange={setFilterCollection}
          onCreate={handleCreateCollection}
          onRename={handleRenameCollection}
          onDelete={handleDeleteCollection}
        />
      )}

      {/* Now Playing bar */}
      <div className={`now-playing-slot ${nowPlaying?.is_playing && nowPlaying.track ? 'now-playing-slot--visible' : ''}`}>
        <div className="now-playing-reveal">
          {nowPlaying?.is_playing && nowPlaying.track && (
            <div
              ref={nowPlayingCardRef}
              className="now-playing-card rounded-lg bg-[var(--card)] border border-[var(--border)] p-3 sm:p-4 flex items-center gap-3"
              onPointerEnter={updateNowPlayingPointer}
              onPointerMove={updateNowPlayingPointer}
              onPointerDown={handleNowPlayingPointerDown}
              onPointerUp={handleNowPlayingPointerUp}
              onPointerCancel={handleNowPlayingPointerCancel}
              onPointerLeave={handleNowPlayingPointerCancel}
            >
              <div className="relative shrink-0">
                <Music className="h-5 w-5 text-[var(--success)]" />
                <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-[var(--success)] animate-pulse" />
              </div>
              <NowPlayingMetadata track={nowPlaying.track} />
              {matchedSong ? (
                <button
                  aria-label={t('home.view')}
                  onClick={() => router.push(`/songs/${matchedSong.id}`)}
                  className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs text-[var(--muted-foreground)] bg-[var(--accent)] hover:text-[var(--foreground)] transition-colors shrink-0"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t('home.view')}</span>
                </button>
              ) : spotify?.connected ? (
                <button
                  onClick={handleImport}
                  disabled={importing}
                  className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium bg-[var(--primary)] text-[var(--primary-foreground)] transition-opacity hover:opacity-90 disabled:opacity-50 shrink-0"
                >
                  {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  <span>{importing ? t('home.importing') : t('home.import')}</span>
                </button>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {/* Degraded sync banner (always visible, outside the collapsing now-playing slot) */}
      {nowPlayingSync === 'stopped' && (
        <div className="mb-5 rounded-lg bg-[var(--card)] border border-[var(--warning)]/40 p-3 sm:p-4 flex items-center gap-3">
          <span className="inline-block h-2 w-2 rounded-full bg-[var(--warning)]" />
          <span className="text-xs text-[var(--warning)] truncate">{t('song.syncStopped')}</span>
          <button
            onClick={() => void resumeNowPlaying()}
            className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium bg-[var(--primary)] text-[var(--primary-foreground)] transition-opacity hover:opacity-90 shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t('song.resumeSync')}</span>
          </button>
        </div>
      )}
      {nowPlayingSync === 'retrying' && (
        <div className="mb-5 rounded-lg bg-[var(--card)] border border-[var(--warning)]/30 p-3 sm:p-4 flex items-center gap-3">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--warning)]" />
          <span className="text-xs text-[var(--warning)] truncate">{t('song.syncRetrying')}</span>
        </div>
      )}

      {/* Degraded cache banner: current list is cached/stale because refresh failed */}
      {loadError && !loading && songs.length > 0 && (
        <div className="mb-5 rounded-lg bg-[var(--card)] border border-[var(--warning)]/40 p-3 sm:p-4 flex items-center gap-3">
          <span className="inline-block h-2 w-2 rounded-full bg-[var(--warning)]" />
          <span className="text-xs text-[var(--warning)] truncate">{t('home.cachedData')}</span>
          <button
            onClick={() => retryLoad(mySongsOnly ? 'mine' : 'all')}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium bg-[var(--primary)] text-[var(--primary-foreground)] transition-opacity hover:opacity-90 disabled:opacity-60 shrink-0"
          >
            {refreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            <span>{t('home.retry')}</span>
          </button>
        </div>
      )}

      {/* Song list */}
      {loading ? (
        <div className="space-y-2">
          {[...Array(3)].map((_, i) => <div key={i} className="h-16 rounded-lg bg-[var(--muted)] animate-pulse" />)}
        </div>
      ) : loadError && songs.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <RefreshCw className="h-10 w-10 mb-4 text-[var(--muted-foreground)] opacity-20" />
          <p className="text-sm text-[var(--muted-foreground)]">{t('home.loadFailed')}</p>
          <button
            onClick={() => retryLoad(mySongsOnly ? 'mine' : 'all')}
            disabled={refreshing}
            className="mt-5 inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-4 py-2 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {refreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} {t('home.retry')}
          </button>
        </div>
      ) : songs.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <Music className="h-10 w-10 mb-4 text-[var(--muted-foreground)] opacity-20" />
          <p className="text-sm text-[var(--muted-foreground)]">{t(listKind === 'albums' ? 'home.noAlbums' : 'home.noSongs')}</p>
          <button onClick={() => router.push('/songs/new')} disabled={!spotify?.connected} className="mt-5 inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-4 py-2 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed">
            <Plus className="h-3.5 w-3.5" /> {t('home.addFirst')}
          </button>
        </div>
      ) : (listKind === 'albums'
        ? albumGroups.length === 0 && albumLooseSongs.length === 0
        : filteredSongs.length === 0) ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          {/* The magnifier only fits a search; a filtered-empty category is not a
              failed search, so it gets its own icon, copy and exit (#392). */}
          {activeCollectionName && !appliedSearch
            ? <Tags className="h-8 w-8 mb-3 text-[var(--muted-foreground)] opacity-20" />
            : <Search className="h-8 w-8 mb-3 text-[var(--muted-foreground)] opacity-20" />}
          <p className="text-sm text-[var(--muted-foreground)]">{noResultsMessage(listKind, appliedSearch, t, activeCollectionName)}</p>
          {appliedSearch && (
            <p className="mt-1 text-xs text-[var(--muted-foreground)]">
              {t(listKind === 'albums' ? 'home.searchScopeAlbums' : 'home.searchScopeSongs')}
            </p>
          )}
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            {activeCollectionName && (
              <button onClick={() => setFilterCollection(null)}
                aria-label={clearCollectionFilterLabel(activeCollectionName, t)}
                className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-4 py-2 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors">
                <Tags className="h-3.5 w-3.5" /> {t('home.showAllFavorites')}
              </button>
            )}
            {appliedSearch && (
              <button onClick={() => setSearchQuery('')} className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-4 py-2 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors">
                <X className="h-3.5 w-3.5" /> {t('home.clearSearch')}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div id="songs" ref={songListRef} className={listKind === 'albums'
          ? songViewMode === 'grid' ? 'grid grid-cols-1 items-start gap-3 lg:grid-cols-2' : 'space-y-1.5 sm:space-y-2'
          : songViewMode === 'grid' ? 'song-grid grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4' : 'space-y-1.5 sm:space-y-2'}>
          {listKind === 'albums' ? (<>
            {albumGroups.length > 0 && (
              <div className="col-span-full mb-1.5 flex justify-end gap-1.5 px-1">
                <button type="button" onClick={collapseAllAlbums} className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" aria-label={t('home.collapseAll')} aria-pressed={allAlbumsCollapsed}>
                  <ChevronRight className="h-3 w-3 -rotate-90" /> {t('home.collapseAll')}
                </button>
                <button type="button" onClick={expandAllAlbums} className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" aria-label={t('home.expandAll')} aria-pressed={allAlbumsExpanded}>
                  <ChevronRight className="h-3 w-3 rotate-90" /> {t('home.expandAll')}
                </button>
              </div>
            )}
            {albumGroups.map((group, albumGroupIndex) => {
              const coverUrl = group.songs.find((song) => song.cover_url)?.cover_url;
              const isCollapsed = collapsedAlbums.has(group.key);
              const headerId = `${albumGroupIdPrefix}-header-${albumGroupIndex}`;
              const contentId = `${albumGroupIdPrefix}-content-${albumGroupIndex}`;
              return (
                <section key={group.key} className="album-group min-w-0 rounded-lg border border-[var(--border)] bg-[var(--card)]/40 p-2.5 sm:p-3">
                  <div
                    className="relative flex min-w-0 items-center gap-2.5 rounded px-1 transition-[margin] duration-200 ease-in-out"
                    style={{ marginBottom: isCollapsed ? 0 : '0.625rem' }}
                  >
                    <button
                      type="button"
                      id={headerId}
                      onClick={() => toggleAlbumCollapse(group.key)}
                      aria-expanded={!isCollapsed}
                      aria-controls={contentId}
                      className="absolute inset-0 w-full cursor-pointer rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                    >
                      <span className="sr-only">{group.album}</span>
                    </button>
                      {coverUrl ? (
                        <CoverImage src={coverUrl} alt="" size="sm" sizes="40px" className="pointer-events-none h-10 w-10" />
                      ) : (
                        <div className="pointer-events-none flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-[var(--accent)] text-[var(--muted-foreground)]"><Disc3 className="h-4 w-4" /></div>
                      )}
                      <div className="pointer-events-none relative min-w-0 flex-1">
                        <h2 className="truncate text-sm font-semibold tracking-tight">{group.album}</h2>
                        <div className="truncate text-xs text-[var(--muted-foreground)]">
                          {group.artist && <><span className="pointer-events-auto"><ArtistLinks artist={group.artist} /></span> · </>}
                          {t('home.albumTrackCount', { count: group.songs.length })}
                        </div>
                      </div>
                      <ChevronRight className={`pointer-events-none h-4 w-4 shrink-0 text-[var(--muted-foreground)] transition-transform ${!isCollapsed ? 'rotate-90' : ''}`} />
                  </div>
                  <div
                    id={contentId}
                    role="group"
                    aria-labelledby={headerId}
                    aria-hidden={isCollapsed}
                    inert={isCollapsed}
                    className="overflow-hidden transition-[grid-template-rows] duration-200 ease-in-out"
                    style={{ display: 'grid', gridTemplateRows: isCollapsed ? '0fr' : '1fr' }}
                  >
                    <div className="min-h-0 min-w-0 space-y-1.5">
                      {group.songs.map((song) => renderSongCard(song, 'list', true))}
                    </div>
                  </div>
                </section>
              );
            })}
            {/* Ungrouped songs keep a flat run at the end, with no extra
                heading: the album list has never had a label for them (#425). */}
            {albumLooseSongs.map((song) => renderSongCard(song, songViewMode))}
          </>) : filteredSongs.map((song) => renderSongCard(song, songViewMode))}
        </div>
      )}

      {toast && <Toast type={toast.type} message={toast.msg}
        actionLabel={toast.actionSong ? t('home.favoriteCategoriesAction') : undefined}
        onAction={toast.actionSong ? () => {
          setFavoriteDialogSong(toast.actionSong!);
          setToast(null);
        } : undefined} />}
      <FavoriteCategoriesDialog open={!!favoriteDialogSong} song={favoriteDialogSong}
        onCreated={(collection) => setCollections((prev) => [...prev, collection])}
        onChanged={(favorited, categories) => {
          if (favoriteDialogSong) handleFavoriteChanged(favoriteDialogSong.id, favorited, categories);
        }}
        onClose={closeFavoriteDialog} />

      <ConfirmDialog
        open={!!deleteTarget}
        title={t('dialog.deleteConfirmTitle', { title: deleteTarget?.title || '' })}
        body={deleteError ? `${t('dialog.deleteConfirmBody')}\n${deleteError}` : t('dialog.deleteConfirmBody')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        variant="danger"
        onConfirm={confirmDelete}
        onCancel={() => { setDeleteTarget(null); setDeleteError(null); }}
      />

      <ConfirmDialog
        open={disconnectConfirm}
        title={t('home.disconnectConfirmTitle')}
        body={t('home.disconnectConfirmBody')}
        confirmLabel={t('home.disconnect')}
        cancelLabel={t('common.cancel')}
        variant="danger"
        onConfirm={() => {
          setDisconnectConfirm(false);
          void handleDisconnect();
        }}
        onCancel={() => setDisconnectConfirm(false)}
      />

      <ConfirmDialog
        open={!!importAlert}
        title={t('home.importErrorTitle')}
        body={importAlert?.message}
        confirmLabel={importAlert?.manualCreateUrl ? t('home.createManually') : t('common.confirm')}
        cancelLabel={importAlert?.manualCreateUrl ? t('common.cancel') : undefined}
        alert={!importAlert?.manualCreateUrl}
        onConfirm={() => {
          const url = importAlert?.manualCreateUrl;
          setImportAlert(null);
          if (url) router.push(url);
        }}
        onCancel={() => setImportAlert(null)}
      />

      <ConfirmDialog
        open={!!importReview}
        title={t('home.importReviewTitle')}
        body={importReview ? artistLinkedDialogBody(t('home.importReviewBody', {
          title: importReview.title,
          source: importReview.source,
          confidence: String(importReview.confidence),
          lines: String(importReview.lines),
          preview: importReview.preview,
          matched: importReview.match?.title ? t('home.importReviewMatched', {
            matchedTitle: importReview.match.title,
            matchedArtist: ARTIST_LINK_MARKER,
            matchedLink: importReview.match.link,
            ambiguous: importReview.match.ambiguous ? t('home.importReviewMatchedAmbiguous') : '',
          }) : '',
        }), importReview.match?.artist) : ''}
        confirmLabel={t('home.importReviewConfirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void confirmImportReview()}
        onCancel={() => setImportReview(null)}
      />
    </div>
  );
}
