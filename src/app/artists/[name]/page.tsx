import type { Metadata } from 'next';
import ArtistDetailPage from '@/components/artists/ArtistDetailPage';
import { readRequestLocaleForMetadata } from '@/app/layout';
import { artistDetailDescription } from '@/lib/route-metadata';

export async function generateMetadata(
  { params }: { params: Promise<{ name: string }> },
): Promise<Metadata> {
  const [{ name: segment }, locale] = await Promise.all([params, readRequestLocaleForMetadata()]);
  const name = decodeURIComponent(segment).trim();
  return {
    ...(name ? { title: name } : {}),
    description: artistDetailDescription(name, locale),
  };
}

export default async function Page({ params }: { params: Promise<{ name: string }> }) {
  const { name: segment } = await params;
  // App-page params retain the encoded segment in our Next.js runtime (API-route
  // params do not). Decode exactly once here, preserving literal %20 in names.
  const name = decodeURIComponent(segment);
  return <ArtistDetailPage key={name} name={name} />;
}
