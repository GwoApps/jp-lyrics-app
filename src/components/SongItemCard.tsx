'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, HardDriveDownload, Share2, Star, Trash2 } from 'lucide-react';
import { Link } from '@/components/navigation/ViewTransitions';
import CoverImage from '@/components/CoverImage';
import ArtistLinks from '@/components/ArtistLinks';
import { useCoverPalette } from '@/hooks/useCoverPalette';
import { coverSrcSet } from '../lib/cover-thumb.ts';
import { formatDbDate } from '@/lib/db-time';
import type { SearchSnippet } from '@/lib/search-snippet';

export interface SongItemCardSong {
  id: string;
  title: string;
  artist: string;
  cover_url?: string | null;
  created_by_name: string;
  updated_at: string;
  /** Issue #323: `1` when the lyrics match was low-confidence (needs review). */
  lyrics_needs_review?: number;
  /** Issue #502: present when the song has no lyric text to display. */
  empty_lyrics_reason?: 'never-fetched' | 'not-found';
}

interface SongItemCardProps {
  song: SongItemCardSong;
  variant?: 'list' | 'grid';
  hideCover?: boolean;
  isPlaying: boolean | undefined;
  spotifyConnected: boolean;
  /** Issue #462: only the song's owner (or an admin) may see the delete button. */
  canEdit: boolean;
  isFavorite: boolean;
  favoritePending?: boolean;
  locale: string;
  unknownArtistLabel: string;
  createdByLabel: string;
  /** Issue #323: badge label for `lyrics_needs_review === 1` (shared with the admin list). */
  needsReviewLabel: string;
  /** Issue #502: badge labels for empty songs; both required when a song can be empty. */
  emptyLyricsNeverFetchedLabel?: string;
  emptyLyricsNotFoundLabel?: string;
  /** Issue #547: matching lyric/reading excerpt with the query term highlighted. */
  searchSnippet?: SearchSnippet | null;
  /** Show the cache badge when the reader is offline and this song's payload is cached. */
  offlineAvailable?: boolean;
  /** Accessible label / title for the offline badge. */
  offlineBadgeLabel?: string;
  shareLabel: string;
  openSongLabel: (title: string) => string;
  favoriteLabel: (title: string, isFavorite: boolean) => string;
  deleteLabel: (title: string) => string;
  onPrefetch: () => void;
  onToggleFavorite: () => void;
  onShare: () => void;
  onDelete: () => void;
}

export default function SongItemCard({
  song,
  variant = 'list',
  hideCover = false,
  isPlaying,
  spotifyConnected,
  canEdit,
  isFavorite,
  favoritePending = false,
  locale,
  unknownArtistLabel,
  createdByLabel,
  needsReviewLabel,
  emptyLyricsNeverFetchedLabel,
  emptyLyricsNotFoundLabel,
  searchSnippet,
  offlineAvailable = false,
  offlineBadgeLabel,
  shareLabel,
  openSongLabel,
  favoriteLabel: favoriteAccessibleName,
  deleteLabel,
  onPrefetch,
  onToggleFavorite,
  onShare,
  onDelete,
}: SongItemCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  // Issue #410: the palette only tints this card, so extraction waits until the
  // card is near the viewport instead of downloading every cover up front. Same
  // shape as ArtistAvatar: one-shot observer, 160px margin, and environments
  // without IntersectionObserver load straight away so colors never regress.
  // Prefer the existing canonical palette; otherwise sample the rendered
  // thumbnail without downloading the full-size cover solely for card tint.
  const [nearViewport, setNearViewport] = useState(false);
  useEffect(() => {
    if (nearViewport) return;
    const element = cardRef.current;
    if (!element || typeof IntersectionObserver === 'undefined') {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        observer.disconnect();
        setNearViewport(true);
      }
    }, { rootMargin: '160px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [nearViewport]);
  const coverUrl = song.cover_url;
  const responsiveCover = !!coverUrl && !!coverSrcSet(coverUrl);
  const [loadedCover, setLoadedCover] = useState<{ source: string; image: HTMLImageElement } | null>(null);
  const thumbnail = responsiveCover || hideCover
    ? (!hideCover && loadedCover && loadedCover.source === coverUrl ? loadedCover.image : null)
    : undefined;
  const palette = useCoverPalette(coverUrl, 0, null, song.id, undefined, nearViewport, thumbnail);
  const accent = palette
    ? `rgb(${palette.primary.r} ${palette.primary.g} ${palette.primary.b})`
    : 'var(--border)';
  const emptyLyricsBadgeLabel = song.empty_lyrics_reason === 'never-fetched'
    ? emptyLyricsNeverFetchedLabel
    : song.empty_lyrics_reason === 'not-found'
      ? emptyLyricsNotFoundLabel
      : undefined;

  const updatePointer = (event: React.PointerEvent<HTMLElement>) => {
    const card = cardRef.current;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    card.style.setProperty('--song-card-pointer-x', `${event.clientX - rect.left}px`);
    card.style.setProperty('--song-card-pointer-y', `${event.clientY - rect.top}px`);
  };

  const setTouching = (touching: boolean) => {
    const card = cardRef.current;
    if (!card) return;
    if (touching) card.dataset.touching = 'true';
    else delete card.dataset.touching;
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    updatePointer(event);
    if (event.pointerType === 'touch') setTouching(true);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') setTouching(false);
  };

  const handlePointerCancel = () => setTouching(false);

  return (
    <div
      ref={cardRef}
      data-song-card-id={song.id}
      className={`song-item-card song-item-card--${variant} group flex items-center gap-3 sm:gap-4 rounded-lg border px-4 sm:px-5 py-3 sm:py-4${isPlaying ? ' song-item-card--playing' : ''}`}
      style={{ ['--song-card-accent' as string]: accent }}
      onPointerEnter={(event) => { updatePointer(event); onPrefetch(); }}
      onPointerMove={updatePointer}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onPointerLeave={handlePointerCancel}
    >
      <div className="song-item-card__pointer-glow" aria-hidden="true" />
      <div
        className="song-item-card__main relative z-10 flex flex-1 min-w-0 items-center gap-3 sm:gap-4 rounded outline-none"
        onPointerEnter={(event) => {
          updatePointer(event);
        }}
      >
        <Link
          href={`/songs/${song.id}`}
          aria-label={openSongLabel(song.title)}
          className="absolute inset-0 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        >
          <span className="sr-only">{song.title}</span>
        </Link>
        {!hideCover && <CoverImage
          src={coverUrl}
          alt={song.title}
          size={variant === 'grid' ? 'md' : 'sm'}
          sizes={variant === 'grid' ? '(min-width: 1024px) 25vw, (min-width: 640px) 33vw, 50vw' : undefined}
          className="song-item-card__cover pointer-events-none z-10"
          viewTransitionName={`song-cover-${song.id}`}
          onImageLoad={responsiveCover && coverUrl ? (image) => setLoadedCover({ source: coverUrl, image }) : undefined}
        />}
        <div className="song-item-card__content pointer-events-none relative z-10 flex-1 min-w-0">
          <div className="text-sm font-medium flex items-center gap-2">
            <span className="truncate min-w-0">{song.title}</span>
            {/* Issue #323: same badge the admin song list uses, so the review hint
                in the playlist import summary is actionable from the home list. */}
            {song.lyrics_needs_review === 1 && (
              <span className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-medium bg-[var(--destructive)]/10 text-[var(--destructive)]">
                <AlertTriangle className="h-3 w-3 mr-0.5" />
                {needsReviewLabel}
              </span>
            )}
            {emptyLyricsBadgeLabel && (
              <span className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-medium bg-[var(--muted)] text-[var(--muted-foreground)]">
                {emptyLyricsBadgeLabel}
              </span>
            )}
            {offlineAvailable && (
              <span
                data-offline-badge=""
                className="inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-medium bg-[var(--success)]/15 text-[var(--success)]"
                aria-label={offlineBadgeLabel}
                title={offlineBadgeLabel}
              >
                <HardDriveDownload className="h-3 w-3 mr-0.5" aria-hidden="true" />
                {offlineBadgeLabel}
              </span>
            )}
            {isPlaying && <span className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--success)] animate-pulse shrink-0" />}
          </div>
          <div className="pointer-events-auto text-xs text-[var(--muted-foreground)] mt-0.5 truncate">
            <ArtistLinks artist={song.artist} fallback={unknownArtistLabel} />
          </div>
          {song.created_by_name && (
            <div className="text-[10px] text-[var(--muted-foreground)]/60 mt-0.5 truncate">{createdByLabel}: {song.created_by_name}</div>
          )}
          {searchSnippet && (
            <div className="song-item-card__snippet text-[11px] text-[var(--muted-foreground)] mt-0.5 truncate" title={searchSnippet.prefix + searchSnippet.keyword + searchSnippet.suffix}>
              {searchSnippet.prefix}<mark>{searchSnippet.keyword}</mark>{searchSnippet.suffix}
            </div>
          )}
        </div>
        <div className="song-item-card__date pointer-events-none relative z-10 text-[10px] sm:text-[11px] text-[var(--muted-foreground)] hidden sm:block shrink-0">
          {formatDbDate(song.updated_at, locale)}
        </div>
      </div>
      <div className="song-item-card__actions relative z-10 flex items-center gap-0.5 shrink-0">
        {spotifyConnected && (
          <>
            {/* A filled star stays clickable on purpose: it reopens the category
                dialog, which is the only durable way back into category
                management from the list (#392). The hover title says so. */}
            <button onClick={onToggleFavorite} disabled={favoritePending} aria-label={favoriteAccessibleName(song.title, isFavorite)} aria-pressed={isFavorite} title={favoriteAccessibleName(song.title, isFavorite)} className={`rounded p-1.5 sm:p-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50 ${isFavorite ? 'text-[var(--warning)]' : 'text-[var(--muted-foreground)] hover:text-[var(--warning)]'}`}>
              <Star className={`h-3.5 w-3.5 ${isFavorite ? 'fill-current' : ''}`} />
            </button>
            <button onClick={onShare} title={shareLabel} aria-label={shareLabel} className="rounded p-1.5 sm:p-2 text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)]/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
              <Share2 className="h-3.5 w-3.5" />
            </button>
            {canEdit && (
              <button onClick={onDelete} aria-label={deleteLabel(song.title)} className="rounded p-1.5 sm:p-2 text-[var(--destructive)] hover:bg-[var(--destructive)]/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
