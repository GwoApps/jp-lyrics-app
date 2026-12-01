/**
 * First-paint artist library for `/artists/[name]` (issue #603).
 *
 * The server page reads the ACL-filtered artist library once and passes a
 * read-only payload through this context. The client page renders it during
 * SSR and the first hydration render, then swaps in the interactive library
 * once its fetch settles. The shared serialized value keeps hydration stable.
 */
'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { SsrArtistPayload } from '@/lib/ssr-artist';

const InitialArtistContext = createContext<SsrArtistPayload | null>(null);

export function InitialArtistProvider({
  value,
  children,
}: {
  value: SsrArtistPayload | null;
  children: ReactNode;
}) {
  return <InitialArtistContext.Provider value={value}>{children}</InitialArtistContext.Provider>;
}

export function useInitialArtist(): SsrArtistPayload | null {
  return useContext(InitialArtistContext);
}

/** Read-only first paint: visible with JavaScript disabled, no interactive markup. */
export default function InitialArtistLibrary({ payload }: { payload: SsrArtistPayload }) {
  if (!payload.songs.length) return null;
  return (
    <div className="artist-ssr-library">
      <ul className="artist-songs">
        {payload.songs.map((song) => (
          <li key={song.id} className="artist-song">
            <span className="artist-song-copy">
              <a className="artist-song-title" href={song.href}>{song.title}</a>
              {song.album && <span className="artist-song-album">{song.album}</span>}
            </span>
          </li>
        ))}
      </ul>
      {payload.truncated && <p className="artist-ssr-more">…</p>}
    </div>
  );
}
