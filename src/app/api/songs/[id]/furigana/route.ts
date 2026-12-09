import { NextRequest, NextResponse } from 'next/server';
import { getDB, schema } from '@/lib/db';
import { getAuthUser } from '@/lib/auth';
import { and, eq } from 'drizzle-orm';
import { validateFuriganaPayload } from '@/lib/furigana-validation';
import { nowUtcSql } from '@/lib/db-time-sql';
import { canBackfillPublicFurigana, hasAnnotatedReading } from '@/lib/public-furigana-backfill';

// PUT /api/songs/[id]/furigana — save client-computed furigana to server
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const db = getDB();
  const { id } = await params;

  const user = await getAuthUser(request);
  if (!user) {
    return NextResponse.json({ error: 'login_required' }, { status: 401 });
  }

  const body = await request.json();
  const { lyrics_furigana, reading_scheme, source_lyrics, only_if_empty, public_backfill, expected_updated_at } = body;
  const publicBackfill = public_backfill === true;
  if (publicBackfill && !user.isAdmin) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  if (publicBackfill && (typeof expected_updated_at !== 'string' || !expected_updated_at.trim())) {
    return NextResponse.json({ error: 'invalid_version' }, { status: 400 });
  }

  if (!Array.isArray(lyrics_furigana)) {
    return NextResponse.json({ error: 'missing_furigana' }, { status: 400 });
  }
  if (reading_scheme !== 'ja-kana' && reading_scheme !== 'yue-jyutping') {
    return NextResponse.json({ error: 'invalid_reading_scheme' }, { status: 400 });
  }
  if (typeof source_lyrics !== 'string') {
    return NextResponse.json({ error: 'missing_source_lyrics' }, { status: 400 });
  }

  const existing = await db.select({
    id: schema.songs.id,
    createdBy: schema.songs.createdBy,
    readingScheme: schema.songs.readingScheme,
    readingSchemeConfirmed: schema.songs.readingSchemeConfirmed,
    lyricsRaw: schema.songs.lyricsRaw,
    isPublic: schema.songs.isPublic,
    lyricsFurigana: schema.songs.lyricsFurigana,
    updatedAt: schema.songs.updatedAt,
  }).from(schema.songs).where(eq(schema.songs.id, id)).get();
  if (!existing) {
    return NextResponse.json({ error: 'song_not_found' }, { status: 404 });
  }

  if (!user.isAdmin && existing.createdBy !== user.id) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  if (reading_scheme !== existing.readingScheme || source_lyrics !== existing.lyricsRaw
    || (publicBackfill && (existing.updatedAt !== expected_updated_at || !canBackfillPublicFurigana(existing)))) {
    return NextResponse.json({ error: 'stale_annotation_source' }, { status: 409 });
  }

  const validation = validateFuriganaPayload(lyrics_furigana, source_lyrics);
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 });
  }
  if (publicBackfill && !hasAnnotatedReading(validation.lines)) {
    return NextResponse.json({ error: 'invalid_furigana' }, { status: 400 });
  }
  const furiganaStr = JSON.stringify(validation.lines);

  const updated = await db.update(schema.songs).set({
    lyricsFurigana: furiganaStr,
    updatedAt: nowUtcSql(),
  }).where(and(
    eq(schema.songs.id, id),
    eq(schema.songs.readingScheme, reading_scheme),
    eq(schema.songs.lyricsRaw, source_lyrics),
    // A delayed background conversion must not overwrite a manual correction.
    only_if_empty === true || publicBackfill ? eq(schema.songs.lyricsFurigana, '[]') : undefined,
    publicBackfill ? eq(schema.songs.isPublic, 1) : undefined,
    publicBackfill ? eq(schema.songs.readingSchemeConfirmed, existing.readingSchemeConfirmed) : undefined,
    publicBackfill ? eq(schema.songs.updatedAt, expected_updated_at) : undefined,
  )).returning({ id: schema.songs.id, updatedAt: schema.songs.updatedAt }).get();

  if (!updated) {
    return NextResponse.json({ error: 'stale_annotation_source' }, { status: 409 });
  }

  return NextResponse.json(publicBackfill ? { ok: true, updated_at: updated.updatedAt } : { ok: true });
}
