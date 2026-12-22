import { NextRequest, NextResponse } from 'next/server';
import { getDB, sql } from '@/lib/db';
import { getAuthUser } from '@/lib/auth';
import { hasUnknownFields, isSameOriginRequest, parseStrictJson, writeAuditLog } from '@/lib/admin';
import { decodeCoverData, LIBRARY_EXPORT_COVER_MODE } from '@/lib/library-export';
import {
  librarySongChecksum,
  LibraryImportError,
  planLibraryImport,
  type LibraryImportPlan,
} from '@/lib/library-import';
import { putCover } from '@/lib/cover-store';
import { isUploadCover } from '@/lib/cover-thumb.ts';

const ALLOWED_KEYS = new Set(['action', 'backup', 'mode', 'include_favorites', 'include_covers', 'song_ids']);

interface ExistingSong {
  id: string;
  checksum: string;
  updated_at: string;
  coverUrl: string | null;
}

async function loadExisting(db: unknown): Promise<ExistingSong[]> {
  return (db as { all: (q: unknown) => Promise<ExistingSong[]> }).all(sql`
    SELECT s.id, s.updated_at,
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
  `).then((rows) => rows.map((row) => {
    const snapshot = JSON.parse((row as unknown as { snapshot: string }).snapshot);
    return {
      id: row.id,
      updated_at: row.updated_at,
      checksum: librarySongChecksum(snapshot),
      coverUrl: typeof snapshot.cover_url === 'string' && snapshot.cover_url.length > 0
        ? snapshot.cover_url
        : null,
    };
  }));
}

/**
 * Row count of a Drizzle `run()` call: libsql returns `{ rowsAffected }`, D1
 * returns `{ meta: { changes } }`. `undefined` when the driver reports neither.
 */
function rowsAffected(result: unknown): number | undefined {
  const r = result as {
    rowsAffected?: unknown; changes?: unknown; meta?: { changes?: unknown };
  } | null | undefined;
  if (typeof r?.rowsAffected === 'number') return r.rowsAffected;
  if (typeof r?.changes === 'number') return r.changes;
  if (typeof r?.meta?.changes === 'number') return r.meta.changes;
  return undefined;
}

async function saveSongs(
  tx: unknown,
  plan: LibraryImportPlan,
  mode: 'merge' | 'replace',
  existingSongs: ExistingSong[] = [],
): Promise<void> {
  const run = (tx as { run: (q: unknown) => Promise<unknown> }).run;
  // Lightweight backups have no cover bytes. Writing their local upload URL
  // into an empty library would leave a dangling reference, so drop it while
  // keeping external (Spotify) URLs and the cached palette untouched. In
  // replace mode a target cover stays intact: the backup has no bytes to
  // replace it with, and the preview promises existing covers are untouched.
  const omitUploads = plan.coverMode === LIBRARY_EXPORT_COVER_MODE.OMITTED;
  const existingCovers = new Map(existingSongs.map((song) => [song.id, song.coverUrl]));
  for (const song of plan.document.songs) {
    const existingCoverUrl = existingCovers.get(song.id) ?? null;
    let coverUrl = song.cover_url;
    if (omitUploads) {
      if (mode === 'replace' && existingCoverUrl !== null) {
        coverUrl = existingCoverUrl;
      } else if (isUploadCover(coverUrl ?? '')) {
        coverUrl = null;
      }
    }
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
      coverUrl,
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
    // Column names come from the fixed whitelist above; values are bound
    // parameters. No user text is ever interpolated into the SQL string.
    const keys = Object.keys(values);
    const columns = keys.map((k) => `"${k}"`).join(', ');
    const placeholders = keys.map(() => '?').join(', ');
    const args = Object.values(values);
    // ISSUE #701: merge keeps an existing song row untouched, so its derived
    // per-language cache has to be kept untouched as well — only a genuinely
    // new song writes translations. `DO NOTHING` reports 0 changed rows for a
    // skipped song and 1 for an inserted one; the write for a new song is
    // still `DO NOTHING` so a concurrent writer's translation is never
    // overwritten either. Replace rewrites the song, so it rewrites them too.
    if (mode === 'merge') {
      const inserted = await run({ sql: `INSERT INTO songs (${columns}) VALUES (${placeholders}) ON CONFLICT(id) DO NOTHING`, args });
      if (rowsAffected(inserted) === 0) continue;
      for (const t of song.translations) {
        await run(sql`INSERT INTO song_translations (song_id, lang, lines, reasoning, updated_at)
          VALUES (${song.id}, ${t.lang}, ${t.lines}, ${t.reasoning}, ${t.updated_at})
          ON CONFLICT(song_id, lang) DO NOTHING`);
      }
      continue;
    }
    const updates = keys.filter((k) => k !== 'id').map((k) => `"${k}" = excluded."${k}"`).join(', ');
    await run({ sql: `INSERT INTO songs (${columns}) VALUES (${placeholders}) ON CONFLICT(id) DO UPDATE SET ${updates}`, args });
    for (const t of song.translations) {
      await run(sql`INSERT INTO song_translations (song_id, lang, lines, reasoning, updated_at)
        VALUES (${song.id}, ${t.lang}, ${t.lines}, ${t.reasoning}, ${t.updated_at})
        ON CONFLICT(song_id, lang) DO UPDATE SET
          lines = excluded.lines, reasoning = excluded.reasoning, updated_at = excluded.updated_at`);
    }
  }
}

async function saveFavoritesAndCollections(
  tx: unknown,
  plan: LibraryImportPlan,
): Promise<void> {
  const run = (tx as { run: (q: unknown) => Promise<unknown> }).run;
  for (const fav of plan.document.favorites) {
    await run(sql`INSERT INTO favorites (user_email, song_id, in_unclassified, created_at)
      VALUES (${fav.user_email}, ${fav.song_id}, ${fav.in_unclassified}, ${fav.created_at})
      ON CONFLICT(user_email, song_id) DO NOTHING`);
  }
  for (const col of plan.document.collections) {
    await run(sql`INSERT INTO collections (id, user_email, name, created_at)
      VALUES (${col.id}, ${col.user_email}, ${col.name}, ${col.created_at})
      ON CONFLICT(id) DO NOTHING`);
    for (const songId of col.song_ids) {
      await run(sql`INSERT INTO collection_songs (collection_id, song_id)
        VALUES (${col.id}, ${songId}) ON CONFLICT DO NOTHING`);
    }
  }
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
  const options: import('@/lib/library-import').LibraryImportOptions = {
    mode,
    includeFavorites: body.include_favorites !== false,
    includeCovers: body.include_covers !== false,
    songIds,
  };

  const db = getDB();
  let existing: ExistingSong[];
  let plan: LibraryImportPlan;
  try {
    if (typeof body.backup !== 'string' || body.backup.length === 0) {
      throw new LibraryImportError('backup_required');
    }
    existing = await loadExisting(db);
    plan = planLibraryImport(body.backup, options, existing);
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
    await db.transaction(async (tx: unknown) => {
      await saveSongs(tx, plan, mode, existing);
      if (options.includeFavorites) {
        await saveFavoritesAndCollections(tx, plan);
      }
      if (options.includeCovers) {
        for (const cover of plan.document.covers) {
          const bytes = decodeCoverData(cover.data);
          if (!bytes) continue;
          await (tx as { run: (q: unknown) => Promise<unknown> }).run(sql`
            INSERT INTO song_covers (song_id, mime, data, updated_at)
            VALUES (${cover.song_id}, ${cover.mime}, ${bytes},
                    ${new Date().toISOString()})
            ON CONFLICT(song_id) DO UPDATE SET
              mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at`);
        }
      }
      await writeAuditLog(tx, {
        actorUserId: user.id,
        action: 'restore_library',
        targetType: 'library',
        targetId: plan.document.exported_at || 'backup',
        afterJson: JSON.stringify({
          mode,
          include_favorites: options.includeFavorites,
          include_covers: options.includeCovers,
          song_ids: options.songIds ?? null,
          counts: plan.counts,
        }),
        reason: `restore v${plan.version} backup`,
      });
    });
    // R2 is outside the transaction: write it after the DB commit so a failed
    // object upload never rolls back recoverable song data.
    if (options.includeCovers) {
      for (const cover of plan.document.covers) {
        const bytes = decodeCoverData(cover.data);
        if (!bytes) continue;
        try {
          await putCover(cover.song_id, cover.mime, bytes.buffer.slice(
            bytes.byteOffset, bytes.byteOffset + bytes.byteLength,
          ) as ArrayBuffer);
        } catch { /* DB copy is already restored; R2 can be retried. */ }
      }
    }
    return NextResponse.json({ success: true, counts: plan.counts });
  } catch (error) {
    console.error('library restore failed', error);
    return errorResponse(error);
  }
}
