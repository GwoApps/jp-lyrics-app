import { NextRequest, NextResponse } from 'next/server';
import type { D1Database } from '@cloudflare/workers-types/index.ts';
import { getDB, schema, sql } from '@/lib/db';
import type { SQL } from 'drizzle-orm';
import { SQLiteAsyncDialect, type BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import { getAuthUser } from '@/lib/auth';
import { hasUnknownFields, isSameOriginRequest, parseStrictJson } from '@/lib/admin';
import { decodeCoverData, LIBRARY_EXPORT_COVER_MODE } from '@/lib/library-export';
import {
  librarySongChecksum,
  LibraryImportError,
  planLibraryImport,
  type LibraryImportOptions,
  type LibraryImportPlan,
} from '@/lib/library-import';
import { putCover } from '@/lib/cover-store';
import { isUploadCover } from '@/lib/cover-thumb.ts';
import { randomId } from '@/lib/random-id';

const ALLOWED_KEYS = new Set(['action', 'backup', 'mode', 'include_favorites', 'include_covers', 'song_ids']);

interface ExistingSong {
  id: string;
  checksum: string;
}

type RestoreDB = BaseSQLiteDatabase<'async', unknown, typeof schema> & {
  $client?: Partial<Pick<D1Database, 'prepare' | 'batch'>>;
};

async function loadExisting(db: Pick<RestoreDB, 'all'>): Promise<ExistingSong[]> {
  const rows = await db.all<{ id: string; snapshot: string }>(sql`
    SELECT s.id,
           json_object(
             'title', s.title, 'artist', s.artist, 'lyrics', s.lyrics_raw,
             'furigana', s.lyrics_furigana, 'reading_scheme', s.reading_scheme,
             'synced_lyrics', s.lyrics_synced, 'translation', s.lyrics_translation,
             'translation_lang', s.lyrics_translation_lang, 'glossary', s.lyrics_glossary,
             'translations', COALESCE((SELECT json_group_array(json_object(
                'lang', t.lang, 'lines', t.lines, 'reasoning', t.reasoning, 'updated_at', t.updated_at))
                FROM song_translations t WHERE t.song_id = s.id), '[]'),
             'cover_url', s.cover_url, 'cover_palette', s.cover_palette,
             'is_public', s.is_public, 'created_by', s.created_by, 'created_by_name', s.created_by_name
           ) AS snapshot
    FROM songs s
  `);
  return rows.map(({ id, snapshot }) => ({ id, checksum: librarySongChecksum(JSON.parse(snapshot)) }));
}

interface RestoreCover {
  songId: string;
  mime: string;
  bytes: ArrayBuffer;
}

interface RestoreWrite {
  query: SQL;
  /** Cover writes return a row only if they actually wrote the BLOB. */
  cover?: RestoreCover;
}

function* restoreWrites(
  db: RestoreDB,
  plan: LibraryImportPlan,
  options: LibraryImportOptions,
  actorUserId: string,
): Generator<RestoreWrite> {
  const merge = options.mode === 'merge';
  const coverEntries = new Map(options.includeCovers ? plan.document.covers.map((cover) => [cover.song_id, cover]) : []);
  const now = new Date().toISOString();
  for (const song of plan.document.songs) {
    const coverEntry = coverEntries.get(song.id);
    const bytes = decodeCoverData(coverEntry?.data);
    const cover = bytes && coverEntry ? { songId: song.id, mime: coverEntry.mime, bytes: bytes.buffer as ArrayBuffer } : undefined;
    const unavailableUpload = !cover && isUploadCover(song.cover_url ?? '');
    const keepTargetCover = !options.includeCovers || unavailableUpload;
    const values = {
      id: song.id,
      title: song.title,
      artist: song.artist,
      lyricsRaw: song.lyrics,
      lyricsFurigana: song.furigana,
      readingScheme: song.reading_scheme,
      readingSchemeConfirmed: song.reading_scheme_confirmed,
      lyricsSynced: song.synced_lyrics,
      lyricsTranslation: song.translation,
      lyricsTranslationLang: song.translation_lang,
      lyricsTranslationReasoning: song.translation_reasoning,
      lyricsGlossary: song.glossary,
      lyricsSource: song.metadata.lyrics_source,
      lyricsConfidence: song.metadata.lyrics_confidence,
      lyricsNeedsReview: song.lyrics_needs_review,
      lyricsFetchedAt: song.metadata.lyrics_fetched_at,
      coverUrl: unavailableUpload ? null : song.cover_url,
      coverPalette: song.cover_palette,
      spotifyTrackId: song.metadata.spotify_track_id,
      spotifyUri: song.spotify_uri,
      spotifyAlbum: song.metadata.spotify_album,
      spotifyDurationMs: song.metadata.spotify_duration_ms,
      spotifyCanonicalTitle: song.spotify_canonical_title,
      spotifyCanonicalArtist: song.spotify_canonical_artist,
      createdBy: song.created_by,
      createdByName: song.created_by_name,
      isPublic: song.is_public,
      publicRequested: song.public_requested,
      createdAt: song.metadata.created_at,
      updatedAt: song.metadata.updated_at,
    };
    const insert = db.insert(schema.songs).values(values);
    if (merge) {
      yield { query: insert.onConflictDoNothing({ target: schema.songs.id }).getSQL() };
    } else {
      // Read the current cover *at the upsert*, not from the preview's earlier
      // snapshot. With no backup artwork to apply, keep its matching palette too.
      const set = Object.fromEntries((Object.keys(values) as (keyof typeof values)[])
        .filter((key) => key !== 'id')
        .map((key) => [key, sql`excluded.${sql.identifier(schema.songs[key].name)}`]));
      if (keepTargetCover) {
        set.coverUrl = sql`coalesce(nullif(songs.cover_url, ''), excluded.cover_url)`;
        set.coverPalette = sql`CASE WHEN nullif(songs.cover_url, '') IS NOT NULL
          THEN songs.cover_palette ELSE excluded.cover_palette END`;
      }
      yield { query: insert.onConflictDoUpdate({ target: schema.songs.id, set }).getSQL() };
    }

    // Keep these statements adjacent, in this order, on the same SQL connection.
    // In merge, the song INSERT changes one row when new and zero when skipped.
    // The optional single-row BLOB write passes that signal to the translations.
    // Neither depends on the preview or an adapter-specific rowsAffected field.
    const writeChildren = merge ? sql`changes() = 1` : sql`1`;
    if (cover) {
      yield { cover, query: sql`INSERT INTO song_covers (song_id, mime, data, updated_at)
        SELECT ${song.id}, ${cover.mime}, ${cover.bytes}, ${now} WHERE ${writeChildren}
        ON CONFLICT(song_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at
        RETURNING song_id` };
    }
    if (!merge) {
      // The backup is authoritative for a replaced song. Old language rows
      // belong to the former lyrics, even if no translations were in the file.
      yield { query: sql`DELETE FROM song_translations WHERE song_id = ${song.id}` };
    }
    if (song.translations.length > 0) {
      yield { query: sql`INSERT INTO song_translations (song_id, lang, lines, reasoning, updated_at)
        SELECT ${song.id}, json_extract(value, '$.lang'), json_extract(value, '$.lines'),
               json_extract(value, '$.reasoning'), json_extract(value, '$.updated_at')
        FROM json_each(${JSON.stringify(song.translations)}) WHERE ${writeChildren}
        ON CONFLICT(song_id, lang) DO NOTHING` };
    }
  }

  if (options.includeFavorites) {
    for (const fav of plan.document.favorites) {
      yield { query: sql`INSERT INTO favorites (user_email, song_id, in_unclassified, created_at)
        VALUES (${fav.user_email}, ${fav.song_id}, ${fav.in_unclassified}, ${fav.created_at})
        ON CONFLICT(user_email, song_id) DO NOTHING` };
    }
    for (const col of plan.document.collections) {
      yield { query: sql`INSERT INTO collections (id, user_email, name, created_at)
        VALUES (${col.id}, ${col.user_email}, ${col.name}, ${col.created_at})
        ON CONFLICT(id) DO NOTHING` };
      // A collection ID collision must not add songs to another owner's collection.
      yield { query: sql`INSERT INTO collection_songs (collection_id, song_id)
        SELECT ${col.id}, value FROM json_each(${JSON.stringify(col.song_ids)})
        WHERE EXISTS (SELECT 1 FROM collections WHERE id = ${col.id} AND user_email = ${col.user_email})
        ON CONFLICT DO NOTHING` };
    }
  }

  yield { query: db.insert(schema.adminAuditLog).values({
    id: randomId('audit-'), actorUserId, action: 'restore_library', targetType: 'library',
    targetId: plan.document.exported_at || 'backup',
    afterJson: JSON.stringify({
      mode: options.mode,
      include_favorites: options.includeFavorites,
      include_covers: options.includeCovers,
      song_ids: options.songIds ?? null,
      counts: plan.counts,
    }),
    reason: `restore v${plan.version} backup`, result: 'success',
  }).getSQL() };
}

function d1Client(db: RestoreDB) {
  const client = db.$client;
  return typeof client?.prepare === 'function' && typeof client.batch === 'function'
    ? client as Pick<D1Database, 'prepare' | 'batch'>
    : null;
}

function checkD1CoverBudget(db: RestoreDB, plan: LibraryImportPlan, options: LibraryImportOptions) {
  if (!options.includeCovers || !d1Client(db)) return;
  // The Workers D1 client expands BLOB bindings into JS number arrays. Bound the
  // decoded bytes before building that atomic batch; leave headroom below the
  // per-row size and the Worker heap ceiling. The Docker/libSQL path doesn't
  // make this expansion and retains its existing limit.
  const maxCover = 1.5 * 1024 * 1024;
  const maxTotal = 4 * 1024 * 1024;
  let total = 0;
  for (const { data } of plan.document.covers) {
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    const bytes = (data.length / 4) * 3 - padding;
    total += bytes;
    if (bytes > maxCover || total > maxTotal) {
      throw new LibraryImportError('backup_d1_cover_limit');
    }
  }
}

async function executeRestore(db: RestoreDB, writes: Iterable<RestoreWrite>): Promise<RestoreCover[]> {
  const client = d1Client(db);
  if (client) {
    // D1 disallows interactive BEGIN/COMMIT. One batch is atomic; never split
    // it into requests that can commit only part of a restore. Drizzle's D1
    // batch cannot bind raw SQL wrappers, so bind the compiled SQL on D1 itself.
    const dialect = new SQLiteAsyncDialect();
    const entries = [...writes];
    const statements = [];
    for (const { query } of entries) {
      const { sql: text, params } = dialect.sqlToQuery(query);
      statements.push(client.prepare(text).bind(...params));
    }
    const results = await client.batch<{ song_id?: string }>(statements);
    return entries.flatMap(({ cover }, index) =>
      cover && results[index]?.results?.some((row) => row.song_id === cover.songId) ? [cover] : []);
  }
  return db.transaction(async (tx) => {
    const covers: RestoreCover[] = [];
    for (const { query, cover } of writes) {
      if (cover) {
        const result = await tx.all<{ song_id: string }>(query);
        if (result.some((row) => row.song_id === cover.songId)) covers.push(cover);
      } else {
        await tx.run(query);
      }
    }
    return covers;
  });
}

function errorResponse(error: unknown) {
  const code = error instanceof LibraryImportError ? error.code : 'import_failed';
  return NextResponse.json({ error: code }, { status: code === 'import_failed' ? 500 : 400 });
}

/**
 * POST /api/admin/import — preview or execute a full-library restore.
 *
 * Body: { action: 'preview' | 'restore', backup: string, mode, include_favorites,
 *         include_covers, song_ids? }. When `song_ids` is present, only those
 * songs (and their favorites / collections / covers) are restored. Preview
 * only validates and diffs; restore replays the same plan in a transaction.
 */
export async function POST(request: NextRequest) {
  const user = await getAuthUser(request);
  if (!user?.isAdmin) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'invalid_origin' }, { status: 403 });
  }

  const body = await parseStrictJson(request);
  if ('error' in body) return NextResponse.json(body, { status: 400 });
  if (hasUnknownFields(body, ALLOWED_KEYS)) {
    return NextResponse.json({ error: 'invalid_fields' }, { status: 400 });
  }
  const action = body.action === 'preview' || body.action === 'restore' ? body.action : null;
  if (!action) return NextResponse.json({ error: 'invalid_action' }, { status: 400 });
  const mode = body.mode === 'replace' ? 'replace' : body.mode === 'merge' ? 'merge' : null;
  if (!mode) return NextResponse.json({ error: 'invalid_mode' }, { status: 400 });

  let songIds: string[] | undefined;
  if (body.song_ids !== undefined) {
    if (!Array.isArray(body.song_ids) ||
        !body.song_ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 128)) {
      return NextResponse.json({ error: 'invalid_song_ids' }, { status: 400 });
    }
    songIds = body.song_ids as string[];
  }
  const options: LibraryImportOptions = {
    mode,
    includeFavorites: body.include_favorites !== false,
    includeCovers: body.include_covers !== false,
    songIds,
  };

  const db: RestoreDB = getDB();
  let plan: LibraryImportPlan;
  try {
    if (typeof body.backup !== 'string' || body.backup.length === 0) {
      throw new LibraryImportError('backup_required');
    }
    const existing = await loadExisting(db);
    plan = planLibraryImport(body.backup, options, existing);
    checkD1CoverBudget(db, plan, options);
  } catch (error) {
    return errorResponse(error);
  }

  if (action === 'preview') {
    return NextResponse.json({
      format: plan.format,
      version: plan.version,
      exported_at: plan.exported_at,
      mode: plan.mode,
      counts: plan.counts,
      changes: plan.changes,
      collectionPolicy: 'selected_members_only',
      coverMode: plan.coverMode ?? null,
      availableSongs: plan.availableSongs,
    });
  }

  // A lightweight backup declares that uploaded cover bytes were skipped.
  // Writing it with "restore covers" on would silently delete the target
  // library's artwork (no rows means nothing to upsert), so refuse instead.
  if (options.includeCovers && plan.coverMode === LIBRARY_EXPORT_COVER_MODE.OMITTED) {
    return NextResponse.json({ error: 'backup_has_no_covers' }, { status: 400 });
  }

  try {
    const covers = await executeRestore(db, restoreWrites(db, plan, options, user.id));
    // R2 is outside the transaction: write it after the DB commit so a failed
    // object upload never rolls back recoverable song data. Do not re-upsert
    // the authoritative SQLite BLOB on a non-Worker deployment.
    const context = (globalThis as Record<symbol, { env?: { COVER_R2_BUCKET?: unknown } }>)[Symbol.for('__cloudflare-context__')];
    if (context?.env?.COVER_R2_BUCKET) {
      for (const cover of covers) {
        try {
          await putCover(cover.songId, cover.mime, cover.bytes);
        } catch { /* DB copy is already restored; R2 can be retried. */ }
      }
    }
    return NextResponse.json({ success: true, counts: plan.counts });
  } catch (error) {
    // Drizzle errors include the bound backup data (including private lyrics
    // and user IDs). Keep it out of server logs as well as the API response.
    const cause = error instanceof Error ? error.cause ?? error : undefined;
    const code = (cause as { code?: unknown } | undefined)?.code;
    console.error('library restore failed', typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : 'import_failed');
    return errorResponse(error);
  }
}
