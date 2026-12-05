'use client';

import { Music } from 'lucide-react';
import { useRef, useState } from 'react';
import { coverRequestUrl, coverSrcSet } from '../lib/cover-thumb.ts';
import { useUploadCoverAccess } from '../hooks/useUploadCoverAccess.ts';

interface CoverImageProps {
  src?: string | null;
  alt?: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  placeholderClassName?: string;
  viewTransitionName?: string;
  /** Slot width for browsers without lazy-image auto sizes. */
  sizes?: string;
  onImageLoad?: (image: HTMLImageElement) => void;
}

const sizeMap = {
  sm: { className: 'h-9 w-9 sm:h-10 sm:w-10 rounded-md', width: 36, sizes: '(min-width: 640px) 40px, 36px' },
  md: { className: 'h-16 w-16 sm:h-20 sm:w-20 rounded-xl', width: 64, sizes: '(min-width: 640px) 80px, 64px' },
  lg: { className: 'h-24 w-24 sm:h-32 sm:w-32 rounded-xl', width: 96, sizes: '(min-width: 640px) 128px, 96px' },
} as const;

type LoadPhase = 'pending' | 'loaded' | 'retry' | 'original-loaded' | 'unavailable';

export default function CoverImage({
  src,
  alt = '',
  size = 'md',
  className = '',
  placeholderClassName = '',
  viewTransitionName,
  sizes,
  onImageLoad,
}: CoverImageProps) {
  const url = src || null;
  const slot = useRef<HTMLDivElement>(null);
  const canShow = useUploadCoverAccess(url, slot);
  const [state, setState] = useState<{ url: string | null; phase: LoadPhase }>({ url, phase: 'pending' });
  // A stale or broken URL must not keep a later cover in the failed state.
  const phase = state.url === url ? state.phase : 'pending';
  if (state.url !== url) setState({ url, phase });

  const originalOnly = phase === 'retry' || phase === 'original-loaded';
  const srcSet = url && !originalOnly ? coverSrcSet(url) : undefined;
  const loaded = canShow && (phase === 'loaded' || phase === 'original-loaded');
  const showImage = !!url && canShow && phase !== 'unavailable';

  return (
    <div
      ref={slot}
      style={{ ['--vt-name' as string]: viewTransitionName }}
      className={`relative shrink-0 overflow-hidden bg-[var(--muted)] flex items-center justify-center cover-transition ${sizeMap[size].className} ${className}`}
    >
      <Music
        className={`absolute h-5 w-5 text-[var(--muted-foreground)]/40 transition-opacity duration-300 ${loaded ? 'opacity-0' : 'opacity-100'} ${placeholderClassName}`}
      />
      {showImage && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={`${url}:${originalOnly ? 'original' : 'preferred'}`}
          alt={alt}
          loading="lazy"
          decoding="async"
          crossOrigin={onImageLoad ? 'anonymous' : undefined}
          width={sizeMap[size].width}
          height={sizeMap[size].width}
          sizes={srcSet ? `auto, ${sizes ?? sizeMap[size].sizes}` : undefined}
          srcSet={srcSet}
          src={url ? coverRequestUrl(url) : undefined}
          onLoad={({ currentTarget }) => {
            setState({ url, phase: originalOnly ? 'original-loaded' : 'loaded' });
            onImageLoad?.(currentTarget);
          }}
          onError={({ currentTarget }) => setState({
            url,
            phase: srcSet && currentTarget.currentSrc !== currentTarget.src ? 'retry' : 'unavailable',
          })}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'}`}
        />
      )}
    </div>
  );
}
