/**
 * Read-only first-paint payload for `/artists/[name]` (issue #603).
 *
 * The artist detail page is a client component that fetches its library after
 * hydration, so its first HTML had only a loading skeleton. This module builds
 * the tiny, script-free payload the server embeds so a JS-disabled visitor can
 * still read the artist name and the songs that are safe to show anonymously.
 *
 * Pure and React-free: the server page and unit tests share the same code.
 * Visibility is the caller's responsibility — pass only ACL-filtered rows and
 * force-dynamic rendering, so anonymous HTML never contains private titles.
 */
import { splitArtists, artistKey, artistHref, compareArtistNames } from './artists.ts';
import type { SongItem } from './types.ts';

/** Keep the first paint bounded even for a prolific artist. */
export const SSR_ARTIST_SONG_LIMIT = 12;

export interface SsrArtistSong {
  id: string;
  title: string;
  href: string;
  artist: string;
  album: string | null;
}

export interface SsrArtistPayload {
  name: string;
  songCount: number;
  songs: SsrArtistSong[];
  truncated: boolean;
}

/**
 * Derive the payload from rows the caller already ACL-filtered. A row qualifies
 * when its `artist` credits include `name` and, by default, it is public
 * (`is_public = 1`); legacy owner-only rows are excluded from anonymous HTML.
 * Viewer-scoped callers pass `publicOnly: false` because `songVisibilityWhere`
 * already applied the session ACL (so private titles can be shown to their
 * owner). Names stay verbatim; only hrefs are percent-encoded.
 */
export function buildSsrArtist({
  name,
  songs,
  limit = SSR_ARTIST_SONG_LIMIT,
  publicOnly = true,
}: {
  name: string;
  songs: readonly Pick<SongItem, 'id' | 'title' | 'artist' | 'is_public' | 'spotify_album'>[];
  limit?: number;
  publicOnly?: boolean;
}): SsrArtistPayload | null {
  const value = (name ?? '').trim();
  const key = artistKey(value);
  if (!key) return null;
  const matching = songs.filter((song) => (!publicOnly || song.is_public === 1)
    && splitArtists(song.artist).some((token) => artistKey(token) === key));
  if (!matching.length) return null;
  // Mirror groupSongsByArtist: keep the smallest credited spelling so the
  // first-paint name matches what the client library fetch will return.
  const credited = [...new Set(matching.map((song) => splitArtists(song.artist)
    .find((token) => artistKey(token) === key) ?? value))];
  const canonical = credited.reduce((best, current) => compareArtistNames(current, best) < 0 ? current : best, credited[0]);
  const songRows = matching.slice(0, Math.max(0, limit)).map((song) => ({
    id: song.id,
    title: song.title.trim() || '—',
    href: `/songs/${encodeURIComponent(song.id)}`,
    artist: song.artist,
    album: song.spotify_album?.trim() || null,
  }));
  return {
    // Use the name exactly as credited in the library (stable original spelling).
    name: canonical,
    songCount: matching.length,
    songs: songRows,
    truncated: matching.length > songRows.length,
  };
}

/** Canonical artist path for a payload, shared by server and client marks. */
export function ssrArtistHref(name: string): string {
  return artistHref(name);
}
