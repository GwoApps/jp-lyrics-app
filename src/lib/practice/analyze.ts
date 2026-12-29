import { readSseFrames } from '../sse-reader.ts';
import { MAX_AUDIO_BYTES, type PitchPoint } from './model.ts';

// Demucs on a CPU can take longer than the timeout to finish a song.
// Timeout only a silent service. Both pitch-trainer endpoints stream status
// even when the percentage stays constant during separation.
export const ANALYSIS_TIMEOUT = 15 * 60_000;
const HEARTBEAT_INTERVAL = 60_000;

// The sibling service emits { notes: { count, notes: [...] } } for both
// cached and freshly extracted results. Its timestamps are source seconds.
export function parseMelody(value: unknown, engine?: string): PitchPoint[] {
  // RMVPE uses 10 ms frames and salience scores, distinct from pYIN probabilities.
  const neural = engine === 'rmvpe';
  if (!Array.isArray(value) || value.length > (neural ? 200_000 : 80_000)) throw new Error('invalid_melody');
  const points: PitchPoint[] = [];
  for (const note of value) {
    if (!note || !Number.isFinite(note.time) || note.time < 0 || !Number.isFinite(note.midi)
        || note.midi < 0 || note.midi > 127 || !Number.isFinite(note.prob) || note.prob > 1
        || (neural ? note.prob <= 0.03 : note.prob < 0.5)) continue;
    const ms = Math.round(note.time * 1000);
    if (points.length && ms <= points[points.length - 1][0]) continue;
    points.push([ms, Math.round(note.midi * 100) / 100]);
  }
  if (!points.length) throw new Error('no_vocals');
  return points;
}

/** Same upload + SSE protocol as pitch-trainer's MelodyUploader.vue.
 * Keep the service address, raw cache keys and diagnostic messages server-side. */
export async function extractMelody(
  audio: Blob, onProgress: (progress: number) => Promise<void>,
  base = process.env.PITCH_TRAINER_URL || 'http://127.0.0.1:8123',
): Promise<{ points: PitchPoint[]; stems?: Blob }> {
  const url = base.replace(/\/+$/, '');
  const controller = new AbortController();
  const expire = () => controller.abort();
  let timer = setTimeout(expire, ANALYSIS_TIMEOUT);
  let lastWrite = Date.now();
  const options = { signal: controller.signal, cache: 'no-store', redirect: 'error' } as const;
  try {
    const form = new FormData();
    const ext = audio.type === 'audio/mp4' ? 'm4a' : audio.type === 'audio/mpeg' ? 'mp3' : 'wav';
    form.append('file', audio, 'reference.' + ext);
    const upload = await fetch(url + '/api/upload', { ...options, method: 'POST', body: form });
    if (!upload.ok) throw new Error('upload_failed');
    const { file_id: fileId } = await upload.json();
    if (typeof fileId !== 'string' || !/^[0-9a-f]{64}$/i.test(fileId)) throw new Error('invalid_file_id');

    const response = await fetch(url + '/api/extract-melody-progress/' + fileId + '?stems=1', options);
    if (!response.ok || !response.body) throw new Error('analysis_unavailable');
    let last = 0;
    for await (const { data } of readSseFrames(response.body)) {
      const event = JSON.parse(data);
      if (event.stage === 'error') throw new Error('analysis_failed');
      if (event.done) {
        const notes = event.notes?.notes;
        if (!event.notes?.stems) return { points: parseMelody(notes) };
        const points = Array.isArray(notes) && !notes.length ? [] : parseMelody(notes, event.notes?.engine);
        const response = await fetch(url + '/api/stems/' + fileId, options);
        const size = Number(response.headers.get('content-length'));
        if (!response.ok || response.headers.get('content-type') !== 'audio/mp4'
          || !Number.isSafeInteger(size) || size < 12 || size > MAX_AUDIO_BYTES) throw new Error('invalid_stems');
        const stems = await response.blob();
        if (stems.size !== size || await stems.slice(4, 8).text() !== 'ftyp') throw new Error('invalid_stems');
        return { points, stems };
      }
      const progress = Math.min(99, Math.floor(event.progress));
      if (Number.isFinite(progress) && (progress >= last + 5 || Date.now() - lastWrite >= HEARTBEAT_INTERVAL)) {
        clearTimeout(timer);
        timer = setTimeout(expire, ANALYSIS_TIMEOUT);
        lastWrite = Date.now();
        last = Math.max(last, progress);
        await onProgress(last);
      }
    }
    throw new Error('analysis_interrupted');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
