import type { Metadata } from 'next';
import SongLibraryPage from '@/components/home/SongLibraryPage';
import { readRequestLocaleForMetadata } from '@/lib/request-metadata';
import { ALBUMS_DESCRIPTION } from '@/lib/route-metadata';

export async function generateMetadata(): Promise<Metadata> {
  return { description: ALBUMS_DESCRIPTION[await readRequestLocaleForMetadata()] };
}

export default function AlbumsPage() {
  return <SongLibraryPage key="albums" listKind="albums" />;
}
