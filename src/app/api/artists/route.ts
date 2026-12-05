import type { NextRequest } from 'next/server';
import { getAuthUser } from '@/lib/auth';
import { getDB } from '@/lib/db';
import { createArtistApiHandlers, withArtistPortraits } from '@/lib/artist-library';
import { getArtistProfile } from '@/lib/artist-metadata';
import { readArtistPortraits } from '@/lib/artist-profile-store';
import { readCachedArtistProfiles } from '@/lib/artist-profile-managed';

export const dynamic = 'force-dynamic';

const handlers = createArtistApiHandlers({
  getDB,
  getUser: getAuthUser,
  getProfile: (name, songs, viewer) => getArtistProfile(name, songs, viewer?.email),
});

export async function GET(request: NextRequest) {
  const response = await handlers.list(request);
  if (!response.ok) return response;
  try {
    const body = await response.json() as { artists: Array<{ name: string; songCount: number; albumCount: number }> };
    const portraits = await readCachedArtistProfiles(
      body.artists.map((artist) => artist.name),
      (names) => readArtistPortraits(getDB(), names),
    );
    return Response.json({ artists: withArtistPortraits(body.artists, portraits) }, { status: response.status, headers: response.headers });
  } catch { return response; }
}
