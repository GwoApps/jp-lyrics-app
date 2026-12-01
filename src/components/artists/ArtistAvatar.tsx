'use client';

import { useState } from 'react';
import { UserRound } from 'lucide-react';
import Image from 'next/image';
import { artistTransitionName, getCachedArtistProfile, isArtistPortraitLoaded, markArtistPortraitLoaded } from './artist-profile-cache';

/** Artist portraits only. Never substitute a track/album cover for an artist. */
export function ArtistAvatar(props: { name: string; imageUrl?: string | null; large?: boolean }) {
  // URL identity owns loading/error state, including cached images and URL swaps.
  return <ArtistPortrait key={props.imageUrl || ''} {...props} />;
}

function ArtistPortrait({ name, imageUrl, large = false }: {
  name: string;
  imageUrl?: string | null;
  large?: boolean;
}) {
  const [state, setState] = useState<'loading' | 'loaded' | 'error'>(() => isArtistPortraitLoaded(imageUrl) ? 'loaded' : 'loading');
  return (
    <span className={`artist-avatar${large ? ' artist-avatar--large' : ''}`} data-state={state}
      style={{ ['--artist-vt-name' as string]: artistTransitionName(name) }} aria-hidden="true" title={name}>
      <UserRound className="artist-avatar-fallback" />
      {imageUrl && state !== 'error' && (
        <Image
          src={imageUrl}
          alt=""
          fill
          sizes={large ? '(min-width: 640px) 128px, 96px' : '(min-width: 640px) 104px, 92px'}
          unoptimized
          loading="lazy"
          className="artist-avatar-portrait"
          onLoad={() => { markArtistPortraitLoaded(imageUrl); setState('loaded'); }}
          onError={() => setState('error')}
        />
      )}
    </span>
  );
}

export default function DirectoryArtistAvatar({ name, hint }: { name: string; hint?: string | null }) {
  const imageUrl = hint !== undefined ? hint : getCachedArtistProfile(name)?.imageUrl ?? null;
  return <span className="artist-avatar-target"><ArtistAvatar name={name} imageUrl={imageUrl} /></span>;
}
