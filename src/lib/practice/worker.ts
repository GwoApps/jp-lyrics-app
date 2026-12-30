import type { AnalysisMode } from './model.ts';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';

export const ANALYSIS_TIMEOUT = 15 * 60_000;
type Child = ChildProcessByStdio<Writable, Readable, null>;
type Result = { notes: unknown; engine: string; mix?: Blob };
type Progress = (value: number) => Promise<void>;

export function hasPracticeModels() {
  const home = process.env.HIBIKI_HOME || join(process.cwd(), 'data/hibiki');
  return existsSync(join(home, 'edge/core.py')) && existsSync(join(home, 'edge/pitch.py'))
    && existsSync(join(home, 'models/mixed/manifest.json')) && existsSync(join(home, 'models/pitch/rmvpe-int8.onnx'));
}

function launch() {
  const root = process.cwd();
  const win = process.platform === 'win32';
  const python = process.env.PITCH_TRAINER_PYTHON ||
    join(root, 'data/venv', win ? 'Scripts/python.exe' : 'bin/python');
  const dir = mkdtempSync(join(tmpdir(), 'jplrc-worker-'));
  const codecs = join(root, 'data/practice-codecs/imageio_ffmpeg/binaries');
  const ffmpeg = existsSync(codecs) && readdirSync(codecs).find(name => name.startsWith('ffmpeg-'));
  if (ffmpeg) copyFileSync(join(codecs, ffmpeg), join(dir, win ? 'ffmpeg.exe' : 'ffmpeg'));
  const child = spawn(python, ['-u', join(root, 'scripts/edge_worker.py')], {
    cwd: dir, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
    env: {
      ...process.env, HIBIKI_HOME: process.env.HIBIKI_HOME || join(root, 'data/hibiki'),
      OPENBLAS_NUM_THREADS: '1', MKL_NUM_THREADS: '2', PATH: [dir, process.env.PATH].join(delimiter),
      PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1',
      OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || '2',
    },
  });
  const stop = () => child.kill();
  process.once('exit', stop);
  child.once('close', () => {
    process.off('exit', stop);
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return child;
}

export class PracticeWorker {
  private queue = Promise.resolve();
  private child?: Child;
  private start: () => Child;
  private timeout: number;

  constructor(start = launch, timeout = ANALYSIS_TIMEOUT) {
    this.start = start;
    this.timeout = timeout;
  }

  run(audio: Blob, report: Progress, mode: AnalysisMode = 'auto', backing?: Blob) {
    // Spool before queueing so waiting jobs do not hold full recordings in RAM.
    return this.enqueue(audio, report, mode, backing);
  }

  private async enqueue(audio: Blob, report: Progress, mode: AnalysisMode, backing?: Blob) {
    const dir = await mkdtemp(join(tmpdir(), 'jplrc-job-'));
    const extension = (audio: Blob) => audio.type === 'audio/mp4' ? 'm4a' : audio.type === 'audio/mpeg' ? 'mp3' : 'wav';
    let cancelled = false;
    const beat = setInterval(() => {
      report(0).catch(() => { cancelled = true; });
    }, 60_000);
    try {
      await writeFile(join(dir, 'reference.' + extension(audio)), new Uint8Array(await audio.arrayBuffer()));
      if (backing) await writeFile(join(dir, 'backing.' + extension(backing)), new Uint8Array(await backing.arrayBuffer()));
      const job = this.queue.then(async () => {
        clearInterval(beat);
        if (cancelled) throw new Error('track_replaced');
        await report(0);
        return this.execute(dir, report, mode);
      });
      this.queue = job.then(() => {}, () => {});
      return await job;
    } finally {
      clearInterval(beat);
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  private connect() {
    const child = this.start();
    this.child = child;
    const lines = createInterface({ input: child.stdout });
    const lost = () => {
      if (this.child !== child) return;
      this.child = undefined;
      child.kill();
      this.active?.reject(new Error('analysis_interrupted'));
    };
    child.on('error', lost);
    child.stdin.on('error', lost);
    lines.on('error', lost);
    lines.on('close', lost);
    child.on('close', lost);
    lines.on('line', line => {
      if (this.child !== child || !this.active) return;
      try { this.active.event(JSON.parse(line)); } catch { lost(); }
    });
    return child;
  }

  private active?: {
    reject: (error: Error) => void;
    event: (msg: {id: string; progress: number; error?: string; done?: boolean; notes: unknown; engine: string}) => void;
  };

  private async execute(dir: string, report: Progress, mode: AnalysisMode): Promise<Result> {
    const child = this.child ?? this.connect();
    const id = randomUUID();
    let last = 0, written = Date.now();
    let writes = Promise.resolve();
    const timer = setTimeout(() => this.active?.reject(new Error('analysis_timeout')), this.timeout);
    try {
      const result = await new Promise<Result>((resolve, reject) => {
        this.active = { reject, event: msg => {
          if (msg.id !== id) return;
          timer.refresh();
          if (msg.error) return reject(new Error(msg.error === 'pair_mismatch' ? msg.error : 'analysis_failed'));
          if (msg.done) return resolve({ notes: msg.notes, engine: msg.engine });
          const progress = Math.min(99, Math.floor(msg.progress));
          if (Number.isFinite(progress) && (progress >= last + 5 || Date.now() - written >= 60_000)) {
            written = Date.now();
            last = Math.max(last, progress);
            const value = last;
            writes = writes.then(() => report(value));
            writes.catch(reject);
          }
        }};
        child.stdin.write(JSON.stringify({ id, dir, mode }) + '\n');
      });
      await writes;
      if (mode === 'direct') return result;
      const data = await readFile(join(dir, 'mix.m4a'));
      return { ...result, mix: new Blob([new Uint8Array(data)], { type: 'audio/mp4' }) };
    } catch (error) {
      this.close();
      throw error;
    } finally {
      clearTimeout(timer);
      this.active = undefined;
    }
  }

  close() {
    this.child?.kill();
    this.child = undefined;
    this.active?.reject(new Error('analysis_interrupted'));
  }
}

// Next dev can reload route modules while the Python model is still warm.
const state = globalThis as typeof globalThis & { practiceWorker?: PracticeWorker; pitchWorker?: PracticeWorker };
export const worker = state.practiceWorker ??= new PracticeWorker();
// A user requesting a preview need not wait behind a song-length separation.
export const previewWorker = state.pitchWorker ??= new PracticeWorker();
