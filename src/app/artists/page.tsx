import type { Metadata } from 'next';
import ArtistsPage from '@/components/artists/ArtistsPage';
import { readRequestLocaleForMetadata } from '@/lib/request-metadata';
import { ARTISTS_DESCRIPTION } from '@/lib/route-metadata';

export async function generateMetadata(): Promise<Metadata> {
  return { description: ARTISTS_DESCRIPTION[await readRequestLocaleForMetadata()] };
}

export default function Page() {
  return <ArtistsPage />;
}
