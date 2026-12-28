import { randomId } from '../random-id.ts';
import { lte } from 'drizzle-orm';
import { and, eq, getDB, or, schema } from '@/lib/db';
import { ANALYSIS_TIMEOUT, extractMelody } from './analyze.ts';
import type { PracticeLibrary, PracticeTrack, TrackKind } from './model.ts';
import { requestedBytes } from './media.ts';

const { practiceTracks: tracks, practiceChunks: chunks } = schema;
type TrackRow = typeof tracks.$inferSelect;
const CHUNK_BYTES = 512 * 1024;
export const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };

export async function listTracks(songId: string, canEdit: boolean): Promise<PracticeLibrary> {
  const rows: TrackRow[] = await getDB().select().from(tracks).where(eq(tracks.songId, songId));
  const result: PracticeLibrary = { canEdit };
  for (const { kind, version, name, offsetMs, alignedWith, status, progress, melody, startedAt, heartbeatAt } of rows) {
    // A process restart during extraction leaves a recoverable job.
    const stale = status === 'analyzing' && Date.now() - Math.max(startedAt, heartbeatAt) >= ANALYSIS_TIMEOUT;
    result[kind] = {
      kind, version, name, offsetMs, alignedWith,
      status: stale ? 'failed' : status,
      progress, melody: JSON.parse(melody),
    };
  }
  return result;
}

function matchVersion(songId: string, track: Pick<PracticeTrack, 'kind' | 'version'>) {
  return and(eq(tracks.songId, songId), eq(tracks.kind, track.kind), eq(tracks.version, track.version));
}

/** The replacement and all its chunks commit in one SQLite batch. A conflicting
 * insert rolls the batch back, retaining the working audio and its analysis. */
export async function replaceTrack(songId: string, kind: TrackKind, name: string, audio: Blob, previous?: PracticeTrack) {
  const db = getDB();
  const version = randomId();
  const startedAt = Date.now();
  const batch = [];
  if (previous) batch.push(db.delete(tracks).where(matchVersion(songId, previous)));
  batch.push(db.insert(tracks).values({
    songId, kind, version, name, mime: audio.type, size: audio.size,
    status: kind === 'original' ? 'analyzing' : 'idle', startedAt,
  }));
  for (let pos = 0; pos < audio.size; pos += CHUNK_BYTES) {
    const data = await audio.slice(pos, pos + CHUNK_BYTES).arrayBuffer();
    batch.push(db.insert(chunks).values({ version, part: pos / CHUNK_BYTES, data }));
  }
  await db.batch(batch);
  return { version, startedAt };
}

export async function removeTrack(songId: string, track: PracticeTrack) {
  await getDB().delete(tracks).where(matchVersion(songId, track)).run();
}

export async function calibrateTrack(songId: string, track: PracticeTrack, offsetMs: number, alignedWith: string | null) {
  return getDB().update(tracks).set({ offsetMs, alignedWith })
    .where(matchVersion(songId, track)).returning({ version: tracks.version }).get();
}

async function readPart(version: string, part: number): Promise<Uint8Array<ArrayBuffer>> {
  const row = await getDB().select({ data: chunks.data }).from(chunks)
    .where(and(eq(chunks.version, version), eq(chunks.part, part))).get();
  if (!row) throw new Error('missing_audio_part');
  return new Uint8Array(row.data);
}

export async function audioResponse(songId: string, track: Pick<PracticeTrack, 'kind' | 'version'>, request: Request) {
  const row: Pick<TrackRow, 'mime' | 'size'> | undefined = await getDB()
    .select({ mime: tracks.mime, size: tracks.size }).from(tracks).where(matchVersion(songId, track)).get();
  if (!row) return new Response(null, { status: 404, headers: PRIVATE_HEADERS });
  const { size, mime } = row;
  const range = request.headers.get('range');
  const bytes = requestedBytes(range, size);
  if (!bytes) return new Response(null, {
    status: 416, headers: { ...PRIVATE_HEADERS, 'Content-Range': 'bytes */' + size },
  });
  const { start, end } = bytes;
  let part = Math.floor(start / CHUNK_BYTES);
  const stream = request.method === 'HEAD' ? null : new ReadableStream({
    async pull(controller) {
      const pos = part * CHUNK_BYTES;
      const data = await readPart(track.version, part++);
      controller.enqueue(data.subarray(Math.max(0, start - pos), end + 1 - pos));
      if (pos + data.length > end) controller.close();
    },
  });
  return new Response(stream, {
    status: range ? 206 : 200,
    headers: {
      ...PRIVATE_HEADERS,
      'Content-Type': mime,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    },
  });
}

export async function retryTrack(songId: string, original: PracticeTrack) {
  const startedAt = Date.now();
  const cutoff = startedAt - ANALYSIS_TIMEOUT;
  const abandoned = and(eq(tracks.status, 'analyzing'), lte(tracks.startedAt, cutoff), lte(tracks.heartbeatAt, cutoff));
  const row = await getDB().update(tracks).set({ status: 'analyzing', progress: 0, startedAt, heartbeatAt: 0 })
    .where(and(matchVersion(songId, original), or(eq(tracks.status, 'failed'), abandoned)))
    .returning({ version: tracks.version }).get();
  return row ? { version: original.version, startedAt } : null;
}

/** after() runs without a browser connection. A late callback can only ever
 * update the exact uploaded file AND extraction attempt it was started for. */
export async function analyzeTrack(songId: string, job: { version: string; startedAt: number }, audio?: Blob) {
  const db = getDB();
  const where = and(matchVersion(songId, { version: job.version, kind: 'original' }), eq(tracks.startedAt, job.startedAt));
  try {
    if (!audio) {
      const row = await db.select({ size: tracks.size, mime: tracks.mime }).from(tracks).where(where).get();
      if (!row) return;
      const parts = [];
      for (let part = 0; part * CHUNK_BYTES < row.size; part++) parts.push(await readPart(job.version, part));
      audio = new Blob(parts, { type: row.mime });
    }
    const points = await extractMelody(audio, async progress => {
      const current = await db.update(tracks).set({ progress, heartbeatAt: Date.now() }).where(where).returning({ version: tracks.version }).get();
      if (!current) throw new Error('track_replaced');
    });
    await db.update(tracks).set({ status: 'ready', progress: 100, melody: JSON.stringify(points) }).where(where).run();
  } catch (error) {
    console.warn('[practice] reference analysis failed', error instanceof Error ? error.name : 'unknown');
    await db.update(tracks).set({ status: 'failed' }).where(where).run();
  }
}
