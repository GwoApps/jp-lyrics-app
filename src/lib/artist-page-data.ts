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
import type { SongItem } from '@/lib/types';

export interface ArtistPageData {
  /** Canonical name as credited in the public library (original spelling). */
  name: string;
  /** Public http(s) portrait URL for the share card, or null for the icon fallback. */
  imageUrl: string | null;
  /** Anonymous-safe first-paint payload; null when the artist has no public songs. */
  ssr: SsrArtistPayload | null;
}

/**
 * Resolve share metadata and first paint in one ACL-scoped pass. `songs` uses
 * the public (anonymous) viewer only, so private titles never reach HTML. The
 * portrait is public metadata; a failed upstream lookup stays neutral.
 */
/** Deduped per request: generateMetadata and the page render share one read. */
export const loadArtistPageData = cache(async (name: string): Promise<ArtistPageData> => {
  if (!name.trim()) return { name, imageUrl: null, ssr: null };
  const publicSongs: SongItem[] = await listVisibleArtistSongs(getDB(), null);
  const ssr = buildSsrArtist({ name, songs: publicSongs });
  let imageUrl: string | null = null;
  if (ssr) {
    try {
      const profile = await getManagedArtistProfile(name, publicSongs, null);
      imageUrl = safeArtistExternalHref(profile.imageUrl) ?? null;
    } catch { /* neutral fallback */ }
  }
  return { name: ssr?.name ?? name, imageUrl, ssr };
});
