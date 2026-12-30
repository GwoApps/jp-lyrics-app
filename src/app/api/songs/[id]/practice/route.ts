import { after, type NextRequest } from 'next/server';
import { getAuthUser } from '@/lib/auth';
import { eq, getDB, schema } from '@/lib/db';
import { isSongVisibleToUser } from '@/lib/song-visibility';
import { guestPracticeEnabled } from '@/lib/practice/guest';
import { alignmentKey } from '@/lib/practice/model';
import { hasPracticeModels } from '@/lib/practice/worker';
import { readUpload } from '@/lib/practice/media';
import {
  analyzeTrack, audioResponse, calibrateTrack, listTracks, PRIVATE_HEADERS,
  removeTrack, replaceTrack, retryTrack, selectAnalysis,
} from '@/lib/practice/store';

type Context = { params: Promise<{ id: string }> };

function error(code: string, status: number) {
  return Response.json({ error: code }, { status, headers: PRIVATE_HEADERS });
}

/** Guests may opt into read-only practice on public songs. */
async function handle(request: NextRequest, { params }: Context) {
  const user = await getAuthUser(request);
  const read = request.method === 'GET' || request.method === 'HEAD';
  if (!user && (!read || !guestPracticeEnabled())) return error('login_required', 401);
  const { id } = await params;
  const { songs } = schema;
  const song = await getDB().select({ isPublic: songs.isPublic, createdBy: songs.createdBy })
    .from(songs).where(eq(songs.id, id)).get();
  if (!song || !isSongVisibleToUser(song, user)) return error('song_not_found', 404);
  const canEdit = !!user && (user.isAdmin || song.createdBy === user.id);
  const canAnalyze = hasPracticeModels();
  const state = async () => ({ ...await listTracks(id, canEdit), canAnalyze });
  if (!read && !canEdit) return error('forbidden', 403);
  const query = request.nextUrl.searchParams;
  const kind = query.get('kind');
  if (read && !kind) return Response.json(await state(), { headers: PRIVATE_HEADERS });
  if (kind !== 'original' && kind !== 'backing') return error('invalid_track', 400);
  const version = query.get('version');
  if (read) {
    if (!version) return error('missing_track', 404);
    return audioResponse(id, { kind, version }, request, query.get('stems') === '1');
  }

  const library = await listTracks(id, canEdit);
  const track = library[kind];
  if ((track?.version ?? null) !== version) return error('stale_track', 409);
  if (!canAnalyze && request.method === 'POST') return error('analysis_unavailable', 503);
  if (request.method === 'PUT') {
    let name: string;
    try { name = decodeURIComponent(request.headers.get('x-audio-name') ?? '').trim(); }
    catch { return error('invalid_audio', 400); }
    if (!name || name.length > 255 || !/\.(mp3|wav|m4a)$/i.test(name)) return error('invalid_audio', 400);
    const audio = await readUpload(request);
    const mime = { 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/wav': '.wav' };
    if (!audio || !name.toLowerCase().endsWith(mime[audio.type as keyof typeof mime])) return error('invalid_audio', 400);
    const mode = query.get('mode') ?? 'auto';
    if (mode !== 'auto' && mode !== 'direct') return error('invalid_mode', 400);
    const job = await replaceTrack(id, kind, name, audio, track, mode, canAnalyze).catch(async failure => {
      // Another editor may have finished a replacement during this upload.
      const latest = (await listTracks(id, canEdit))[kind];
      if (latest?.version !== track?.version) return null;
      throw failure;
    });
    if (!job) return error('stale_track', 409);
    if (kind === 'original' && canAnalyze) after(() => analyzeTrack(id, job, audio));
  } else if (!track) {
    return error('missing_track', 404);
  } else if (request.method === 'DELETE') {
    await removeTrack(id, track);
  } else if (request.method === 'PATCH') {
    const body = await request.json().catch(() => null);
    const offset = body?.offsetMs;
    if (!Number.isInteger(offset) || Math.abs(offset) > 3_600_000) return error('invalid_offset', 400);
    let alignedWith = null;
    if (body.confirm) {
      if (kind !== 'backing' || !library.original || body.confirm !== alignmentKey(library.original, { ...track, offsetMs: offset })) {
        return error('stale_track', 409);
      }
      alignedWith = body.confirm;
    }
    if (!await calibrateTrack(id, track, offset, alignedWith)) return error('stale_track', 409);
  } else if (request.method === 'POST' && query.has('mode')) {
    const mode = query.get('mode');
    if (kind !== 'original' || (mode !== 'auto' && mode !== 'direct' && mode !== 'paired')) {
      return error('invalid_mode', 400);
    }
    if (query.get('attempt') !== String(track.attempt)) return error('stale_track', 409);
    const backing = mode === 'paired' ? library.backing?.version : undefined;
    if (mode === 'paired' && (!backing || backing !== query.get('backing'))) return error('stale_track', 409);
    if (mode !== track.mode || track.status === 'failed') {
      const selection = await selectAnalysis(id, track, mode, backing);
      if (!selection) return error('stale_track', 409);
      if (!selection.cached) after(() => analyzeTrack(id, selection.job));
    }
  } else if (request.method === 'POST') {
    if (kind !== 'original' || (track.status !== 'failed' && (track.status !== 'ready' || track.stems))) return error('not_retryable', 409);
    const job = await retryTrack(id, track);
    if (!job) return error('stale_track', 409);
    after(() => analyzeTrack(id, job));
  }
  return Response.json(await state(), { headers: PRIVATE_HEADERS });
}

export { handle as GET, handle as PUT, handle as PATCH, handle as DELETE, handle as POST };
