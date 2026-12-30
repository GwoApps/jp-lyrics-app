import { randomId } from '../random-id.ts';
import { exists, lte, notExists, sql } from 'drizzle-orm';
import { and, eq, getDB, or, schema } from '@/lib/db';
import { ANALYSIS_TIMEOUT, extractMelody } from './analyze.ts';
import type { AnalysisMode, PracticeLibrary, PracticeTrack, TrackKind } from './model.ts';
import { requestedBytes } from './media.ts';

const { practiceTracks: tracks, practiceChunks: chunks, practiceStems: stems, practiceResults: results } = schema;
type TrackRow = typeof tracks.$inferSelect;
const CHUNK_BYTES = 512 * 1024;
export const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };

export async function listTracks(songId: string, canEdit: boolean): Promise<PracticeLibrary> {
  const rows: TrackRow[] = await getDB().select().from(tracks).where(eq(tracks.songId, songId));
  const result: PracticeLibrary = { canEdit };
  for (const { kind, version, name, offsetMs, alignedWith, status, progress, melody, startedAt, heartbeatAt, analysisKey, analysisError } of rows) {
    // A process restart during extraction leaves a recoverable job.
    const stale = status === 'analyzing' && Date.now() - Math.max(startedAt, heartbeatAt) >= ANALYSIS_TIMEOUT;
    const split = kind === 'original' && status === 'ready' && modeOf(analysisKey) !== 'direct' && await stemInfo(version, startedAt);
    result[kind] = {
      stems: !!split,
      ...(kind === 'original' ? { attempt: startedAt, mode: modeOf(analysisKey), mismatch: analysisError === 'pair_mismatch' } : {}),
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
export async function replaceTrack(songId: string, kind: TrackKind, name: string, audio: Blob, previous?: PracticeTrack, mode: AnalysisMode = 'auto', analyze = true) {
  const db = getDB();
  const version = randomId();
  const startedAt = Date.now();
  const batch = [];
  if (previous) batch.push(db.delete(tracks).where(matchVersion(songId, previous)));
  batch.push(db.insert(tracks).values({
    songId, kind, version, name, mime: audio.type, size: audio.size,
    analysisKey: kind === 'original' && analyze ? keyFor(mode) : 'legacy',
    status: kind === 'original' && analyze ? 'analyzing' : 'idle', startedAt,
  }));
  for (let pos = 0; pos < audio.size; pos += CHUNK_BYTES) {
    const data = await audio.slice(pos, pos + CHUNK_BYTES).arrayBuffer();
    batch.push(db.insert(chunks).values({ version, part: pos / CHUNK_BYTES, data }));
  }
  await db.batch(batch);
  return { version, startedAt, mode };
}

export async function removeTrack(songId: string, track: PracticeTrack) {
  await getDB().delete(tracks).where(matchVersion(songId, track)).run();
}

export async function calibrateTrack(songId: string, track: PracticeTrack, offsetMs: number, alignedWith: string | null) {
  return getDB().update(tracks).set({ offsetMs, alignedWith })
    .where(matchVersion(songId, track)).returning({ version: tracks.version }).get();
}

function stemInfo(version: string, attempt: number) {
  return getDB().select({ size: stems.size }).from(stems)
    .where(and(eq(stems.version, version), eq(stems.attempt, attempt), eq(stems.part, 0))).get();
}

async function readStemPart(version: string, attempt: number, part: number) {
  const row = await getDB().select({ data: stems.data }).from(stems)
    .where(and(eq(stems.version, version), eq(stems.attempt, attempt), eq(stems.part, part))).get();
  if (!row) throw new Error('missing_stem_part');
  return new Uint8Array(row.data);
}

async function readPart(version: string, part: number): Promise<Uint8Array<ArrayBuffer>> {
  const row = await getDB().select({ data: chunks.data }).from(chunks)
    .where(and(eq(chunks.version, version), eq(chunks.part, part))).get();
  if (!row) throw new Error('missing_audio_part');
  return new Uint8Array(row.data);
}

export async function audioResponse(songId: string, track: Pick<PracticeTrack, 'kind' | 'version'>, request: Request, split = false) {
  const row = await getDB()
    .select({ mime: tracks.mime, size: tracks.size, attempt: tracks.startedAt, status: tracks.status, key: tracks.analysisKey }).from(tracks).where(matchVersion(songId, track)).get();
  if (!row) return new Response(null, { status: 404, headers: PRIVATE_HEADERS });
  const info = split && track.kind === 'original' && row.status === 'ready' && modeOf(row.key) !== 'direct' && await stemInfo(track.version, row.attempt);
  if (split && !info) return new Response(null, { status: 404, headers: PRIVATE_HEADERS });
  const { size, mime } = info ? { size: info.size, mime: 'audio/mp4' } : row;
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
      const data = split ? await readStemPart(track.version, row.attempt, part++) : await readPart(track.version, part++);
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
  const startedAt = Math.max(Date.now(), (original.attempt ?? 0) + 1);
  const cutoff = startedAt - ANALYSIS_TIMEOUT;
  const abandoned = and(eq(tracks.status, 'analyzing'), lte(tracks.startedAt, cutoff), lte(tracks.heartbeatAt, cutoff));
  const legacy = original.status === 'ready' && !original.stems
    ? and(eq(tracks.status, 'ready'), notExists(getDB().select({ part: stems.part }).from(stems)
      .where(and(eq(stems.version, tracks.version), eq(stems.attempt, tracks.startedAt)))))
    : undefined;
  const row = await getDB().update(tracks).set({ status: 'analyzing', progress: 0, startedAt, heartbeatAt: 0, analysisKey: keyFor('auto'), analysisError: null })
    .where(and(matchVersion(songId, original), or(eq(tracks.status, 'failed'), legacy, abandoned)))
    .returning({ version: tracks.version }).get();
  return row ? { version: original.version, startedAt, mode: 'auto' as const } : null;
}


type Job = { version: string; startedAt: number; mode?: AnalysisMode; backing?: string };

function keyFor(mode: AnalysisMode, backing?: string) {
  if (mode === 'paired' && !backing) throw new Error('missing_backing');
  return 'edge11:' + mode + (mode === 'paired' ? ':' + backing : '');
}

function modeOf(key: string): AnalysisMode | undefined {
  if (key.startsWith('edge11:paired:')) return 'paired';
  if (key === keyFor('direct')) return 'direct';
  if (key === keyFor('auto')) return 'auto';
}

function cached(version: string, key: string) {
  return getDB().select().from(results).where(and(eq(results.version, version), eq(results.cacheKey, key))).get();
}

/** Switches the active result without replacing uploaded audio. Never allow an older
 * request, or a result for another backing file, to replace the current attempt. */
export async function selectAnalysis(songId: string, track: PracticeTrack, mode: AnalysisMode, backing?: string) {
  const db = getDB();
  const key = keyFor(mode, backing);
  const hit = await cached(track.version, key);
  const preview = hit ?? await cached(track.version, keyFor('direct'));
  // The fast preview can share its producing attempt with the final mix.
  // Give direct playback a fresh revision so the UI drops any active stem mixer.
  const startedAt = (mode === 'direct' ? undefined : hit?.attempt) ?? Math.max(Date.now(), (track.attempt ?? 0) + 1);
  const liveBacking = mode === 'paired' ? exists(db.select({ v: tracks.version }).from(tracks)
    .where(matchVersion(songId, { kind: 'backing', version: backing! }))) : undefined;
  const updated = await db.update(tracks).set({
    analysisKey: key, analysisError: null, startedAt, heartbeatAt: 0,
    progress: hit ? 100 : 0, status: hit ? 'ready' : 'analyzing',
    melody: preview?.melody ?? '[]',
  }).where(and(matchVersion(songId, track), eq(tracks.startedAt, track.attempt!), liveBacking))
    .returning({ version: tracks.version }).get();
  if (!updated) return null;
  return { cached: !!hit, job: { version: track.version, startedAt, mode, backing } };
}

async function storedAudio(songId: string, kind: TrackKind, version: string) {
  const row = await getDB().select({ size: tracks.size, mime: tracks.mime }).from(tracks)
    .where(matchVersion(songId, { kind, version })).get();
  if (!row) throw new Error('track_replaced');
  const parts = [];
  for (let part = 0; part * CHUNK_BYTES < row.size; part++) parts.push(await readPart(version, part));
  return new Blob(parts, { type: row.mime });
}

export async function analyzeTrack(songId: string, job: Job, audio?: Blob) {
  const db = getDB();
  const mode = job.mode ?? 'auto';
  const key = keyFor(mode, job.backing);
  const where = and(matchVersion(songId, { version: job.version, kind: 'original' }),
    eq(tracks.startedAt, job.startedAt), eq(tracks.analysisKey, key), eq(tracks.status, 'analyzing'));
  const report = async (progress: number) => {
    const current = await db.update(tracks).set({ progress: sql`max(progress, ${progress})`, heartbeatAt: Date.now() })
      .where(where).returning({ version: tracks.version }).get();
    if (!current) throw new Error('track_replaced');
  };
  // Cache writes share the same attempt guard as publication, including when a
  // different mode was selected between the last heartbeat and the transaction.
  const remember = (cacheKey: string, melody: string) => db.insert(results).select(
    db.select({ version: tracks.version, cacheKey: sql`${cacheKey}`.as('cache_key'),
      attempt: tracks.startedAt, melody: sql`${melody}`.as('melody') }).from(tracks).where(where)
  ).onConflictDoNothing();
  try {
    await report(0);
    const source = audio ?? await storedAudio(songId, 'original', job.version);
    const fast = await cached(job.version, keyFor('direct'));
    if (mode === 'direct' || !fast) {
      const { points } = await extractMelody(source, async () => report(1), 'direct');
      const melody = JSON.stringify(points);
      await db.batch([
        remember(keyFor('direct'), melody),
        db.update(tracks).set({ melody, progress: mode === 'direct' ? 100 : 5,
          status: mode === 'direct' ? 'ready' : 'analyzing', heartbeatAt: Date.now() }).where(where),
      ]);
      if (mode === 'direct') return;
    } else {
      await db.update(tracks).set({ melody: fast.melody, progress: 5 }).where(where).run();
    }
    await report(5);
    const backing = job.backing ? await storedAudio(songId, 'backing', job.backing) : undefined;
    const { points, stems: mix } = await extractMelody(source, report, mode, backing);
    await report(99);
    const batch = [];
    if (mix) {
      for (let pos = 0; pos < mix.size; pos += CHUNK_BYTES) {
        const data = await mix.slice(pos, pos + CHUNK_BYTES).arrayBuffer();
        batch.push(db.insert(stems).select(db.select({
          version: tracks.version, attempt: tracks.startedAt,
          part: sql`${pos / CHUNK_BYTES}`.as('part'), size: sql`${mix.size}`.as('size'),
          data: sql`${data}`.as('data'),
        }).from(tracks).where(where)));
      }
    }
    const melody = JSON.stringify(points);
    if (mix) batch.push(remember(key, melody));
    batch.push(db.update(tracks).set({ status: 'ready', progress: 100, melody }).where(where));
    await db.batch(batch);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'analysis_failed';
    if (message === 'track_replaced') return;
    console.warn('[practice] reference analysis failed', error instanceof Error ? error.name : 'unknown');
    await db.update(tracks).set({ status: 'failed',
      analysisError: message === 'pair_mismatch' ? message : 'analysis_failed' }).where(where).run();
  }
}
