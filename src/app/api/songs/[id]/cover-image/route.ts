import { NextRequest, NextResponse } from 'next/server';
import { getCover, type CoverObject } from '@/lib/cover-store';
import { resizeCover } from '@/lib/cover-resize';
import { SQUARE_COVER_VARIANT, parseCoverWidth } from '@/lib/cover-thumb';
import { getDB, schema, eq } from '@/lib/db';
import { getAuthUser } from '@/lib/auth';
import { isSongVisibleToUser } from '@/lib/song-visibility';
import { readFile } from 'fs/promises';
import path from 'path';

const NO_STORE = 'private, no-store';
const EXT_MIME: Record<string, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

type RouteContext = { params: Promise<{ id: string }> };

async function visibleSong(request: NextRequest, id: string) {
  const user = await getAuthUser(request);
  const song = await getDB().select({ createdBy: schema.songs.createdBy, isPublic: schema.songs.isPublic })
    .from(schema.songs).where(eq(schema.songs.id, id)).get();
  return song && isSongVisibleToUser(song, user) ? song : null;
}

// Explicit visibility check before rendering an image the browser may already have decoded.
export async function HEAD(request: NextRequest, { params }: RouteContext) {
  const { id } = await params;
  const song = await visibleSong(request, id);
  return new NextResponse(null, { status: song ? 200 : 404, headers: { 'Cache-Control': NO_STORE } });
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  const { id } = await params;
  const song = await visibleSong(request, id);
  if (!song) return notFound();
  const { searchParams } = new URL(request.url);
  const ext = searchParams.get('ext');
  const width = parseCoverWidth(searchParams.get('w'));

  // R2 on Cloudflare, BLOB locally, and legacy files as a last resort.
  let cover: CoverObject | null = await getCover(id);
  if (!cover && ext && Object.hasOwn(EXT_MIME, ext)) {
    try {
      const buffer = await readFile(path.join(process.cwd(), 'data', 'covers', `${id}.${ext}`));
      cover = { bytes: new Uint8Array(buffer).buffer, mime: EXT_MIME[ext] };
    } catch { /* fall through */ }
  }
  if (!cover) return notFound();

  const thumbnail = width ? await resizeCover(cover, width) : null;
  // Strict srcset candidates must actually match the advertised width.
  // Old variant URLs still return the original when no thumbnail can be made.
  if (width && !thumbnail && searchParams.get('variant') === SQUARE_COVER_VARIANT) return notFound();
  const image = thumbnail ?? cover;
  const headers = new Headers({ 'Content-Type': image.mime, 'Cache-Control': NO_STORE });
  if (song.isPublic === 1) {
    // Even versioned responses must revalidate. A byte-derived validator
    // describes the exact response, including unfixed-size legacy fallbacks.
    headers.set('Cache-Control', 'private, no-cache');
    const digest = await crypto.subtle.digest('SHA-256', image.bytes);
    const etag = `"${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')}"`;
    headers.set('ETag', etag);
    if (matchesETag(request.headers.get('if-none-match'), etag)) {
      return new NextResponse(null, { status: 304, headers });
    }
  }
  return new NextResponse(image.bytes, { headers });
}

function matchesETag(header: string | null, etag: string): boolean {
  const value = header?.trim();
  if (!value) return false;
  if (value === '*') return true;
  // A comma inside a quoted opaque tag is not a list separator.
  const token = /[ \t]*(?:(?:W\/)?("[!#-~\x80-\xff]*"))?[ \t]*(,|$)/gy;
  let matched = false;
  while (token.lastIndex < value.length) {
    const part = token.exec(value);
    if (!part) return false;
    matched ||= part[1] === etag;
  }
  return matched;
}

function notFound() {
  return new NextResponse('Not Found', { status: 404, headers: { 'Cache-Control': NO_STORE } });
}
