import { worker, previewWorker } from './worker.ts';
import { MAX_AUDIO_BYTES, type AnalysisMode, type PitchPoint } from './model.ts';
export { ANALYSIS_TIMEOUT } from './worker.ts';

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

export async function extractMelody(audio: Blob, onProgress: (progress: number) => Promise<void>, mode: AnalysisMode = 'auto', backing?: Blob) {
  const { notes, engine, mix } = await (mode === 'direct' ? previewWorker : worker).run(audio, onProgress, mode, backing);
  const points = Array.isArray(notes) && !notes.length ? [] : parseMelody(notes, engine);
  if (!mix) return { points };
  if (mix.size < 12 || mix.size > MAX_AUDIO_BYTES || await mix.slice(4, 8).text() !== 'ftyp') {
    throw new Error('invalid_stems');
  }
  return { points, stems: mix };
}
