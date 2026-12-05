import { NextRequest, NextResponse } from 'next/server';
import { getCover, type CoverObject } from '@/lib/cover-store';
import { resizeCover } from '@/lib/cover-resize';
import { parseCoverWidth } from '@/lib/cover-thumb';
import { getDB, schema, eq } from '@/lib/db';
import { getAuthUser } from '@/lib/auth';
import { isSongVisibleToUser } from '@/lib/song-visibility';
import { readFile } from 'fs/promises';
import path from 'path';

// GET /api/songs/[id]/cover-image — serve the uploaded custom cover.
// Primary source is cover-store: the R2 object on Cloudflare, the
// song_covers BLOB on local deployments. Legacy data/covers/ files are
// still served as a last-resort fallback. The URL is versioned (?v=...)
// on upload so it can be cached immutably.
const EXT_MIME: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const { searchParams } = new URL(request.url);
  const ext = searchParams.get('ext');
  const width = parseCoverWidth(searchParams.get('w'));

  // ACL: only songs the requester can read may have their cover served.
  // Otherwise the unauthenticated cover endpoint becomes a probe for private
  // song UUIDs and leaks custom cover artwork of private songs.
  const user = await getAuthUser(request);
  const song = await getDB().select({ createdBy: schema.songs.createdBy, isPublic: schema.songs.isPublic })
    .from(schema.songs).where(eq(schema.songs.id, id)).get();
  if (!song || !isSongVisibleToUser(song, user)) {
    return notFound();
  }

  // 1. Active store (R2 on CF, BLOB locally — with R2→BLOB fallback inside).
  let cover: CoverObject | null = await getCover(id);

  // 2. Legacy filesystem cover (pre-BLOB uploads). The song id is validated
  //    against the ACL above; `ext` is constrained to the known whitelist so
  //    it can never be used to traverse outside the covers directory.
  if (!cover && ext && Object.hasOwn(EXT_MIME, ext)) {
    try {
      const buffer = await readFile(path.join(process.cwd(), 'data', 'covers', `${id}.${ext}`));
      cover = { bytes: new Uint8Array(buffer).buffer, mime: EXT_MIME[ext] };
    } catch { /* fall through */ }
  }

  if (!cover) return notFound();

  const thumbnail = width ? await resizeCover(cover, width) : null;
  const image = thumbnail ?? cover;
  // Never publish private artwork to a shared cache. If a variant could not
  // be made, don't cache the original for a year under that variant's URL.
  const cache = song.isPublic !== 1 ? 'private, no-store' :
    width && !thumbnail ? 'public, max-age=300' :
    searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'public, max-age=300';
  return new NextResponse(image.bytes, {
    headers: { 'Content-Type': image.mime, 'Cache-Control': cache },
  });
}

function notFound() {
  return new NextResponse('Not Found', { status: 404, headers: { 'Cache-Control': 'private, no-store' } });
}
