const SPOTIFY_PREFIXES = [
  [64, '00004851'],
  [300, '00001e02'],
  [640, '0000b273'],
] as const;

const CUSTOM_WIDTHS = [96, 192, 384, 640] as const;
export type CoverWidth = (typeof CUSTOM_WIDTHS)[number];
export const SQUARE_COVER_VARIANT = 'square';

export function parseCoverWidth(raw: string | null): CoverWidth | null {
  return CUSTOM_WIDTHS.find((width) => String(width) === raw) ?? null;
}

function uploadUrl(source: string): URL | null {
  const match = /^\/api\/songs\/([^/\\?#]+)\/cover-image(?:\?[^#]*)?$/.exec(source);
  if (!match || /\s/.test(match[1])) return null;
  try {
    const id = decodeURIComponent(match[1]);
    if (id === '.' || id === '..' || id.includes('/') || id.includes('\\')) return null;
  } catch { return null; }
  const url = new URL(source, 'https://cover.invalid');
  url.searchParams.set('cv', '2');
  return url;
}

export function isUploadCover(source: string): boolean {
  return uploadUrl(source) !== null;
}

/** Don't reuse a response cached under the old, immutable policy. */
export function coverRequestUrl(source: string): string {
  const url = uploadUrl(source);
  return url ? url.pathname + url.search : source;
}

/** Decoded <img> data can be reused in a document without an HTTP request. */
export async function checkUploadCoverAccess(source: string, signal?: AbortSignal): Promise<boolean> {
  const url = uploadUrl(source);
  if (!url) return true;
  // A HEAD must not update the stored metadata of an image GET.
  url.searchParams.set('access', '1');
  try {
    return (await fetch(url.pathname + url.search, { method: 'HEAD', cache: 'no-store', signal })).ok;
  } catch { return false; }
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

  const url = uploadUrl(source);
  if (!url || url.searchParams.has('w')) return undefined;
  url.searchParams.set('variant', SQUARE_COVER_VARIANT);
  return CUSTOM_WIDTHS.map((width) => {
    url.searchParams.set('w', String(width));
    return `${url.pathname}${url.search} ${width}w`;
  }).join(', ');
}
