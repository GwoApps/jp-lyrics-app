/**
 * Server-only data access for `/artists/[name]` (issue #603).
 *
 * Isolated from the page module so the route's decoding contract can be unit
 * tested in a VM with a single stub, while the real page keeps DB/auth reads
 * out of the client bundle.
 */
import { cache } from 'react';
import { getDB } from '@/lib/db';
import { getManagedArtistProfile } from '@/lib/artist-profile-server';
import { safeArtistExternalHref } from '@/components/artists/profile-presentation';
import { listVisibleArtistSongs } from '@/lib/artist-library';
import { buildSsrArtist, type SsrArtistPayload } from '@/lib/ssr-artist';
import { getAuthUserFromCookies } from '@/lib/auth';
import type { SongViewer } from '@/lib/song-visibility';
import type { SongItem } from '@/lib/types';

export interface ArtistPageData {
  /** Canonical name as credited in the library (original spelling). */
  name: string;
  /** Public http(s) portrait URL for the share card, or null for the icon fallback. */
  imageUrl: string | null;
  /** First-paint payload for the current viewer; null when no matching songs are visible. */
  ssr: SsrArtistPayload | null;
  /** Share/OG visibility: only anonymous-visible (public) songs count, never private ones. */
  publicVisible: boolean;
}

async function loadSongs(viewer: SongViewer | null): Promise<SongItem[]> {
  return listVisibleArtistSongs(getDB(), viewer);
}

/**
 * First paint uses the current session viewer (the same ACL as
 * `/api/artists/[name]`), while share/OG metadata stays anonymous-only. React
 * `cache` dedupes reads within a request: the anonymous read feeds both share
 * metadata and the portrait, and signed-in viewers trigger one extra
 * viewer-scoped read. Passing `viewer = null` keeps the anonymous contract for
 * callers that explicitly opt out of session scoping (e.g. share metadata).
 */
const loadPublicSongs = cache(() => loadSongs(null));
const loadViewerSongs = cache(async () => {
  const viewer = await getAuthUserFromCookies();
  return viewer ? loadSongs(viewer) : null;
});

/** Deduped per request: generateMetadata and the page render share one read. */
export const loadArtistPageData = cache(async (
  name: string,
  viewer: SongViewer | null = null,
): Promise<ArtistPageData> => {
  if (!name.trim()) return { name, imageUrl: null, ssr: null, publicVisible: false };
  const [publicSongs, viewerSongs] = await Promise.all([
    loadPublicSongs(),
    viewer === null ? Promise.resolve(null) : loadViewerSongs(),
  ]);
  const publicSsr = buildSsrArtist({ name, songs: publicSongs });
  // viewerSongs already passed songVisibilityWhere(viewer), so private rows in
  // it are visible to this session and must stay in the first paint.
  const ssr = viewerSongs
    ? buildSsrArtist({ name, songs: viewerSongs, publicOnly: false })
    : publicSsr;
  let imageUrl: string | null = null;
  if (publicSsr) {
    try {
      const profile = await getManagedArtistProfile(name, publicSongs, null);
      imageUrl = safeArtistExternalHref(profile.imageUrl) ?? null;
    } catch { /* neutral fallback */ }
  }
  return {
    name: ssr?.name ?? publicSsr?.name ?? name,
    imageUrl,
    ssr,
    publicVisible: !!publicSsr,
  };
});
