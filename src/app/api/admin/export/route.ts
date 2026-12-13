import { NextRequest, NextResponse } from 'next/server';
import { getDB, sql } from '@/lib/db';
import { getAuthUser } from '@/lib/auth';
import {
  buildLibraryExport,
  encodeCoverData,
  LIBRARY_EXPORT_COVER_MODE,
  libraryExportFilename,
  type LibraryExportCover,
  type LibraryExportFavorite,
  type LibraryExportRow,
} from '@/lib/library-export';

const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'Content-Disposition': `attachment; filename="lyrics-backup.json"`,
};

/**
 * GET /api/admin/export — full-library JSON backup (ISSUE #471, #560).
 *
 * Admin only. v2 exports the complete song rows plus favorites, collections
 * and cover artwork so the file can be used for disaster recovery. Uploaded
 * covers are read from both the SQLite BLOB and the R2 binding.
 *
 * `?include_covers=0` produces a lightweight export: cover bytes are never
 * read from SQLite or R2, external cover URLs and palettes are still kept,
 * and the document is marked `cover_mode: 'omitted'`.
 */
export async function GET(request: NextRequest) {
  const user = await getAuthUser(request);
  if (!user?.isAdmin) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  const includeCovers = new URL(request.url).searchParams.get('include_covers') !== '0';
  const coverMode = includeCovers ? undefined : LIBRARY_EXPORT_COVER_MODE.OMITTED;

  const db = getDB();
  const rows = (await db.all(sql`
    SELECT s.*,
           (SELECT json_group_array(json_object('lang', t.lang, 'lines', t.lines,
                                               'reasoning', t.reasoning, 'updated_at', t.updated_at))
            FROM song_translations t WHERE t.song_id = s.id) AS song_translations
    FROM songs s
    ORDER BY s.created_at ASC, s.id ASC
  `)) as LibraryExportRow[];

  const favorites = (await db.all(sql`
    SELECT user_email, song_id, in_unclassified, created_at
    FROM favorites ORDER BY created_at ASC, user_email ASC, song_id ASC
  `)) as LibraryExportFavorite[];

  const collectionRows = (await db.all(sql`
    SELECT id, user_email, name, created_at
    FROM collections ORDER BY created_at ASC, id ASC
  `)) as Array<{ id: string; user_email: string; name: string; created_at: string }>;
  const membership = (await db.all(sql`
    SELECT collection_id, song_id FROM collection_songs
  `)) as Array<{ collection_id: string; song_id: string }>;
  const songsByCollection = new Map<string, string[]>();
  for (const m of membership) {
    const list = songsByCollection.get(m.collection_id) ?? [];
    list.push(m.song_id);
    songsByCollection.set(m.collection_id, list);
  }
  const collections = collectionRows.map((c) => ({
    ...c,
    song_ids: (songsByCollection.get(c.id) ?? []).sort(),
  }));

  // Covers live in R2 on Cloudflare and/or the song_covers BLOB locally.
  // A lightweight export skips both reads entirely: no BLOB query, no R2 list.
  const covers: LibraryExportCover[] = [];
  if (includeCovers) {
    const coverRows = (await db.all(sql`
      SELECT song_id, mime, data FROM song_covers
    `)) as Array<{ song_id: string; mime: string; data: unknown }>;
    covers.push(...coverRows.map((row) => ({
      song_id: row.song_id,
      mime: row.mime,
      data: encodeCoverData(row.data as Uint8Array | ArrayBuffer),
    })));
    try {
      const bucket = await getR2Bucket();
      if (bucket) {
        const listed = await bucket.list({ prefix: 'covers/' });
        for (const object of listed.objects) {
          const songId = object.key.slice('covers/'.length);
          if (!songId || covers.some((c) => c.song_id === songId)) continue;
          const stored = await bucket.get(object.key);
          if (!stored?.body) continue;
          const bytes = await new Response(stored.body).arrayBuffer();
          covers.push({
            song_id: songId,
            mime: stored.httpMetadata?.contentType ?? object.httpMetadata?.contentType ?? 'image/jpeg',
            data: encodeCoverData(bytes),
          });
        }
      }
    } catch {
      // R2 is optional: a local backup of the SQLite BLOBs is still complete.
    }
  }

  const payload = buildLibraryExport(rows, new Date(), { favorites, collections, covers, coverMode });
  const headers = {
    ...NO_STORE_HEADERS,
    'Content-Disposition': `attachment; filename="lyrics-backup.json"; filename*=UTF-8''${encodeURIComponent(libraryExportFilename(new Date(), coverMode))}`,
  };
  return NextResponse.json(payload, { headers });
}

interface R2Like {
  list(options: { prefix: string }): Promise<{
    objects: Array<{ key: string; httpMetadata?: { contentType?: string } }>;
  }>;
  get(key: string): Promise<{ body: ReadableStream | null; httpMetadata?: { contentType?: string } } | null>;
}

async function getR2Bucket(): Promise<R2Like | null> {
  try {
    const { getCloudflareContext } = await import('@opennextjs/cloudflare');
    const ctx = await getCloudflareContext({ async: true });
    return (ctx.env as Record<string, unknown>).COVER_R2_BUCKET as R2Like | undefined ?? null;
  } catch {
    return null;
  }
}
