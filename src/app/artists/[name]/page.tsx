import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import ArtistDetailPage from '@/components/artists/ArtistDetailPage';
import { InitialArtistProvider } from '@/components/artists/InitialArtistLibrary';
import { readRequestLocaleForMetadata, resolveSiteOrigin } from '@/lib/request-metadata';
import { buildArtistMetadata } from '@/lib/route-metadata';
import { loadArtistPageData } from '@/lib/artist-page-data';

/** Private song titles are viewer-specific; never store artist HTML in a shared cache. */
export const dynamic = 'force-dynamic';

async function resolveName(segment: Promise<{ name: string }>): Promise<string> {
  const { name } = await segment;
  // App-page params retain the encoded segment in our Next.js runtime (API-route
  // params do not). Decode exactly once here, preserving literal %20 in names.
  return decodeURIComponent(name).trim();
}

export async function generateMetadata(
  { params }: { params: Promise<{ name: string }> },
): Promise<Metadata> {
  const [name, locale, siteOrigin] = await Promise.all([
    resolveName(params), readRequestLocaleForMetadata(), resolveSiteOrigin(),
  ]);
  // Metadata is for crawlers/link previews: force the anonymous read even when
  // the page itself is rendered for a signed-in viewer.
  const data = await loadArtistPageData(name, null);
  return buildArtistMetadata({
    name: data.name,
    locale,
    imageUrl: data.imageUrl,
    siteOrigin,
    // No OG/Twitter card unless an anonymous visitor could see public songs.
    // A logged-in viewer's private titles must never leak into share metadata.
    visible: data.publicVisible,
  });
}

export default async function Page({ params }: { params: Promise<{ name: string }> }) {
  const name = await resolveName(params);
  const data = await loadArtistPageData(name);
  // 404 only when the current viewer has no visible songs for this artist.
  // `loadArtistPageData` uses the same session viewer as `/api/artists/[name]`,
  // so a private artist stays reachable for its owner/admin and hidden for others.
  if (!data.ssr) notFound();
  return (
    <InitialArtistProvider value={data.ssr}>
      <ArtistDetailPage key={name} name={name} />
    </InitialArtistProvider>
  );
}
