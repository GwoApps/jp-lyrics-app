const SPOTIFY_PREFIXES = [
  [64, '00004851'],
  [300, '00001e02'],
  [640, '0000b273'],
] as const;

const CUSTOM_WIDTHS = [96, 192, 384, 640] as const;
export type CoverWidth = (typeof CUSTOM_WIDTHS)[number];

export function parseCoverWidth(raw: string | null): CoverWidth | null {
  return CUSTOM_WIDTHS.find((width) => String(width) === raw) ?? null;
}

export function coverSrcSet(source: string): string | undefined {
  // Legacy records have a single album image URL. The CDN prefixes are
  // empirically verified, not a public rewrite API. Keep the source as fallback.
  const album = /^(https:\/\/i\.scdn\.co\/image\/ab67616d)([0-9a-f]{8})([0-9a-f]{24})$/.exec(source);
  if (album) {
    const [, prefix, code, id] = album;
    const index = SPOTIFY_PREFIXES.findIndex(([, token]) => token === code);
    if (index < 1) return undefined;
    return SPOTIFY_PREFIXES.slice(0, index + 1).map(([width, token]) => `${prefix}${token}${id} ${width}w`).join(', ');
  }

  // Only the app's relative upload endpoint can request server-side resizing.
  if (!/^\/api\/songs\/[a-zA-Z0-9_-]+\/cover-image(?:\?[^#]*)?$/.test(source)) return undefined;
  const url = new URL(source, 'https://cover.invalid');
  if (url.searchParams.has('w')) return undefined;
  return CUSTOM_WIDTHS.map((width) => {
    url.searchParams.set('w', String(width));
    return `${url.pathname}${url.search} ${width}w`;
  }).join(', ');
}
