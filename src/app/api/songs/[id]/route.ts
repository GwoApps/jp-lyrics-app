import { NextRequest, NextResponse } from 'next/server';
import { getDB, schema } from '@/lib/db';
import { and, eq } from 'drizzle-orm';
import type { CoverPaletteJson, Song, SongData } from '@/lib/types';
import { getAuthUser } from '@/lib/auth';
import { withOfflineIdentity } from '@/lib/offline-identity';
import { cleanupSongCover } from '@/lib/song-cover-cleanup';
import { guestPracticeEnabled } from '@/lib/practice/guest';
import { isSongVisibleToUser } from '@/lib/song-visibility';
import { findLrcConflicts, resolveTimelineSave } from '@/lib/lrc';
import { buildSongUpdateSet } from '@/lib/song-update';
import { applyManualPins, glossaryLangOf, validateGlossaryInput } from '@/lib/lyrics-glossary';
import { clearSongTranslations, listSongTranslationLangs, readSongTranslation } from '@/lib/song-translations';

/** Strip internal email while exposing server-authoritative capabilities. */
function sanitizeSong(song: Song, canEdit: boolean): SongData {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { created_by, ...rest } = song;
  return { ...rest, permissions: {
    can_edit: canEdit,
    ...(song.is_public === 1 && guestPracticeEnabled() ? { guest_practice: true } : {}),
  } };
}

/** Parse the stored cover_palette TEXT into an object, or null when absent/invalid. */
function parsePalette(raw: string | null | undefined): CoverPaletteJson | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed && parsed.primary && parsed.secondary && parsed.tertiary
      && ['primary', 'secondary', 'tertiary'].every((k) => {
        const c = parsed[k];
        return c && Number.isInteger(c.r) && Number.isInteger(c.g) && Number.isInteger(c.b);
      })
    ) {
      return parsed as CoverPaletteJson;
    }
  } catch { /* fall through */ }
  return null;
}

function isCoverPaletteShape(value: unknown): value is CoverPaletteJson {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return ['primary', 'secondary', 'tertiary'].every((k) => {
    const c = p[k] as Record<string, unknown> | undefined;
    return !!c && typeof c.r === 'number' && typeof c.g === 'number' && typeof c.b === 'number'
      && c.r >= 0 && c.r <= 255 && c.g >= 0 && c.g <= 255 && c.b >= 0 && c.b <= 255;
  });
}

const songFields = {
  id: schema.songs.id,
  title: schema.songs.title,
  artist: schema.songs.artist,
  lyrics_raw: schema.songs.lyricsRaw,
  lyrics_furigana: schema.songs.lyricsFurigana,
  reading_scheme: schema.songs.readingScheme,
  reading_scheme_confirmed: schema.songs.readingSchemeConfirmed,
  lyrics_synced: schema.songs.lyricsSynced,
  lyrics_translation: schema.songs.lyricsTranslation,
  lyrics_translation_lang: schema.songs.lyricsTranslationLang,
  lyrics_translation_reasoning: schema.songs.lyricsTranslationReasoning,
  lyrics_glossary: schema.songs.lyricsGlossary,
  cover_url: schema.songs.coverUrl,
  cover_palette: schema.songs.coverPalette,
  spotify_track_id: schema.songs.spotifyTrackId,
  spotify_uri: schema.songs.spotifyUri,
  spotify_album: schema.songs.spotifyAlbum,
  spotify_duration_ms: schema.songs.spotifyDurationMs,
  spotify_canonical_title: schema.songs.spotifyCanonicalTitle,
  spotify_canonical_artist: schema.songs.spotifyCanonicalArtist,
  lyrics_source: schema.songs.lyricsSource,
  lyrics_confidence: schema.songs.lyricsConfidence,
  lyrics_needs_review: schema.songs.lyricsNeedsReview,
  lyrics_fetched_at: schema.songs.lyricsFetchedAt,
  created_by: schema.songs.createdBy,
  created_by_name: schema.songs.createdByName,
  is_public: schema.songs.isPublic,
  public_requested: schema.songs.publicRequested,
  created_at: schema.songs.createdAt,
  updated_at: schema.songs.updatedAt,
};

function findSong(id: string) {
  return getDB().select(songFields).from(schema.songs).where(eq(schema.songs.id, id)).get()
    .then((row: { cover_palette: string | null } | undefined) => {
      if (!row) return undefined;
      const { cover_palette, ...rest } = row;
      return { ...rest, cover_palette: parsePalette(cover_palette) } as Song;
    });
}

/**
 * Personalized song responses must never be persisted by shared caches or the
 * service worker (issue #298): the payload is ACL-gated per caller (`getAuthUser`
 * + `isSongVisibleToUser`), so a cached copy would keep being served to the next
 * account on this browser after logout/switch — even while offline, where the
 * ACL is never re-evaluated. `private` forbids shared/CDN caching, `no-store`
 * forbids any persistence; `sw.js` honors the latter by skipping its cache write.
 */
const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' } as const;

// GET /api/songs/[id] - get single song
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getAuthUser(request);
  const { id } = await params;
  const song = await findSong(id);
  if (!song || !isSongVisibleToUser(song, user)) {
    return NextResponse.json({ error: 'song_not_found' }, { status: 404 });
  }
  const canEdit = !!user && (user.isAdmin || song.created_by === user.id);
  const db = getDB();
  const availableTranslationLangs = await listSongTranslationLangs(db, id, {
    lyrics_translation: song.lyrics_translation,
    lyrics_translation_lang: song.lyrics_translation_lang,
  });
  // ISSUE #485: `?translation_lang=` projects the requested language's cache
  // onto the legacy fields the whole client already reads. Switching target
  // language then becomes an instant view change: no re-translation, no new
  // client-side cache format. Unknown languages simply return the default view.
  const requestedLang = request.nextUrl.searchParams.get('translation_lang')?.trim();
  let view = song;
  if (requestedLang) {
    const selected = await readSongTranslation(db, id, requestedLang, {
      lyrics_translation: song.lyrics_translation,
      lyrics_translation_lang: song.lyrics_translation_lang,
      lyrics_translation_reasoning: song.lyrics_translation_reasoning,
    });
    if (selected) {
      view = {
        ...song,
        lyrics_translation: selected.lines,
        lyrics_translation_lang: requestedLang,
        lyrics_translation_reasoning: selected.reasoning,
      };
    }
  }
  return withOfflineIdentity(
    NextResponse.json(
      { ...sanitizeSong(view, canEdit), available_translation_langs: availableTranslationLangs },
      { headers: NO_STORE_HEADERS },
    ),
    user?.id,
  );
}

// PUT /api/songs/[id] - update song
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getAuthUser(request);
  if (!user) {
    return NextResponse.json({ error: 'login_required' }, { status: 401 });
  }

  const db = getDB();
  const { id } = await params;
  const body = await request.json();
  const { title, artist, lyrics_raw, lyrics_synced, reading_scheme, reading_scheme_confirmed, clear_furigana, clear_translation, clear_reasoning, clear_glossary, cover_palette, source_lyrics, lyrics_glossary, glossary_lang } = body;

  if (cover_palette !== undefined && cover_palette !== null && !isCoverPaletteShape(cover_palette)) {
    return NextResponse.json({ error: 'invalid_cover_palette' }, { status: 400 });
  }

  // Hand-edited terminology table (issue #341). The column feeds the system
  // prompt of EVERY later translation, so it is validated here: entry shape,
  // count cap, per-field length and duplicate `original` values. Each target
  // language owns its own table (issue #605); edits never cross languages.
  const requestedGlossaryLang = typeof glossary_lang === 'string' ? glossary_lang.trim() : undefined;
  if (lyrics_glossary !== undefined && requestedGlossaryLang && !glossaryLangOf(requestedGlossaryLang)) {
    return NextResponse.json({ error: 'glossary_language_unsupported' }, { status: 400 });
  }
  const glossaryTarget = glossaryLangOf(requestedGlossaryLang) ?? 'zh-CN';
  let glossaryPatch: {
    lyrics_glossary?: { original: string; translation: string }[] | null;
    glossary_lang?: string;
  } = {};
  let submittedGlossary: { original: string; translation: string }[] | null = null;
  if (lyrics_glossary !== undefined) {
    if (lyrics_glossary === null) {
      glossaryPatch = { lyrics_glossary: null, glossary_lang: glossaryTarget };
    } else {
      const validation = validateGlossaryInput(lyrics_glossary);
      if (!validation.ok) {
        return NextResponse.json({ error: validation.error }, { status: 400 });
      }
      // Pinning is resolved against the stored table (only new/changed terms
      // are the user's own correction), which needs the existing row.
      glossaryPatch = { lyrics_glossary: validation.entries, glossary_lang: glossaryTarget };
      submittedGlossary = validation.entries;
    }
  }

  if (reading_scheme !== undefined && reading_scheme !== 'ja-kana' && reading_scheme !== 'yue-jyutping') {
    return NextResponse.json({ error: 'invalid_reading_scheme' }, { status: 400 });
  }
  if (reading_scheme_confirmed !== undefined && typeof reading_scheme_confirmed !== 'boolean') {
    return NextResponse.json({ error: 'invalid_reading_confirmation' }, { status: 400 });
  }

  const existing = await findSong(id);
  if (!existing) {
    return NextResponse.json({ error: 'song_not_found' }, { status: 404 });
  }
  if (!user.isAdmin && existing.created_by !== user.id) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  // Reject LRC whose timestamps are not strictly increasing (including duplicate
  // timestamps). The editor and the playback highlight engine both rely on
  // monotonic ordering; silently storing broken data causes skipped highlights.
  if (lyrics_synced !== undefined && (typeof lyrics_synced !== 'string' || findLrcConflicts(lyrics_synced).length > 0)) {
    return NextResponse.json({ error: 'timestamps_not_ordered' }, { status: 400 });
  }

  // Concurrency guard for the timeline workspace: the client loads the song
  // once and may edit for a long time. If it submits a synced timeline while
  // another tab/session already rewrote the plain lyrics, the submitted LRC
  // would otherwise be reverse-written into lyrics_raw, silently clobbering
  // the newer lyrics text. Refuse instead of overwriting (mirrors the
  // stale-source protection in the furigana/translation save endpoints).
  // Opt-in: the guard only applies when the client submits the `source_lyrics`
  // snapshot it was built from — the timeline workspace always does. Other
  // callers that intentionally replace lyrics (e.g. the song editor's LRC
  // mode) keep their previous behaviour.
  const timelineGuarded = lyrics_synced !== undefined && typeof source_lyrics === 'string';
  if (timelineGuarded) {
    const guard = resolveTimelineSave(existing.lyrics_raw, existing.lyrics_synced, lyrics_synced, source_lyrics);
    if (!guard.ok) {
      return NextResponse.json({ error: guard.error }, { status: guard.error === 'stale_timeline_source' ? 409 : 400 });
    }
  }

  if (submittedGlossary) {
    glossaryPatch = {
      lyrics_glossary: applyManualPins(submittedGlossary, existing.lyrics_glossary, glossaryPatch.glossary_lang),
      glossary_lang: glossaryPatch.glossary_lang,
    };
  }

  // Minimal-set UPDATE: only fields present in the payload are written, with
  // cross-field invalidation expressed as SQL CASE against the live column
  // values (issue #211 — see lib/song-update.ts).
  const set = buildSongUpdateSet(existing, {
    title, artist, cover_palette, reading_scheme, reading_scheme_confirmed,
    lyrics_raw, lyrics_synced, clear_furigana, clear_translation, clear_reasoning, clear_glossary,
    glossary_lang: glossaryTarget,
    ...glossaryPatch,
  });

  const updatedRow = await db.update(schema.songs)
    .set(set)
    .where(timelineGuarded
      ? and(eq(schema.songs.id, id), eq(schema.songs.lyricsRaw, source_lyrics))
      : eq(schema.songs.id, id))
    .returning({ id: schema.songs.id }).get();

  // Atomicity backstop: the UPDATE above matched `id + lyrics_raw` at execution
  // time, so when it updated no row the source snapshot is already stale —
  // nothing was written and we surface the conflict (mirrors the
  // furigana/translation stale-source pattern). This closes the race between
  // the pre-check and the write that a plain `WHERE id` update cannot see.
  if (timelineGuarded && !updatedRow) {
    return NextResponse.json({ error: 'stale_timeline_source' }, { status: 409 });
  }

  // ISSUE #485: every per-language cache is indexed by lyrics_raw line number.
  // When the lyrics content changed (or translation was explicitly cleared),
  // all languages must be invalidated — not only the legacy mirror.
  if (clear_translation === true || (set.lyricsTranslation !== undefined && updatedRow)) {
    await clearSongTranslations(db, id);
  }

  const updated = await findSong(id);
  if (!updated) {
    return NextResponse.json({ error: 'song_not_found' }, { status: 404 });
  }
  return NextResponse.json(sanitizeSong(updated, true));
}

// DELETE /api/songs/[id] - delete song
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getAuthUser(request);
  if (!user) {
    return NextResponse.json({ error: 'login_required' }, { status: 401 });
  }

  const db = getDB();
  const { id } = await params;
  const existing = await findSong(id);
  if (!existing) {
    return NextResponse.json({ error: 'song_not_found' }, { status: 404 });
  }
  if (!user.isAdmin && existing.created_by !== user.id) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  await db.delete(schema.songs).where(eq(schema.songs.id, id));
  await cleanupSongCover(id);
  return NextResponse.json({ success: true });
}
