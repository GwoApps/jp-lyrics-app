// Launch the sibling pitch-trainer without touching its project, existing
// uploads, or cache. The authoritative audio and pitch data live in lyrics-app.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const root = fileURLToPath(new URL('../', import.meta.url));
const backend = resolve(process.env.PITCH_TRAINER_DIR || join(root, '../pitch-trainer'), 'backend');
const python = process.env.PITCH_TRAINER_PYTHON || join(backend, '.venv', 'bin', 'python');
const port = Number(process.env.PITCH_TRAINER_PORT || 8123);
if (!existsSync(join(backend, 'main.py')) || !existsSync(python)) {
  console.error('Missing pitch-trainer backend or Python environment. See docs/singing-practice.md.');
  process.exit(1);
}
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PITCH_TRAINER_PORT');

const modelDir = resolve(process.env.PRACTICE_MODEL_DIR || join(root, 'data/practice-rmvpe'));
const lib = join(modelDir, 'lib');
if (process.argv[2] === '--setup') {
  // Reuse the trainer's scientific stack without modifying its virtualenv.
  const install = ['pip', 'install', '--python', python, '--target', lib];
  execFileSync('uv', [...install, '--no-deps', '-r', join(root, 'scripts/practice-requirements.txt'),
    'flatbuffers', 'protobuf>=4.25.8'], { stdio: 'inherit' });
  execFileSync('uv', [...install, 'huggingface-hub==1.9.0'], { stdio: 'inherit' });
  execFileSync(python, [join(root, 'scripts/setup_practice_model.py')], {
    env: { ...process.env, PRACTICE_MODEL_DIR: modelDir }, stdio: 'inherit',
  });
  process.exit(0);
}

const scratch = mkdtempSync(join(tmpdir(), 'jplrc-pitch-'));
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
const codecs = join(root, 'data', 'practice-codecs', 'imageio_ffmpeg', 'binaries');
const bundled = existsSync(codecs) && readdirSync(codecs).find(file => file.startsWith('ffmpeg-'));
if (bundled) symlinkSync(join(codecs, bundled), join(scratch, 'ffmpeg'));

const children = new Set();
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill('SIGTERM');
}
function launch(executable, args, cwd, env) {
  const child = spawn(executable, args, { cwd, env, stdio: 'inherit' });
  children.add(child);
  child.on('error', error => {
    console.error(error.message);
    stop(1);
  });
  child.on('exit', code => { children.delete(child); stop(code ?? 1); });
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

const pythonArgs = process.argv[2] === '--test'
  ? [join(root, 'scripts', 'practice_backend_test.py')]
  : ['-m', 'uvicorn', 'practice_backend:app', '--app-dir', join(root, 'scripts'), '--host', '127.0.0.1', '--port', String(port)];
launch(python, pythonArgs, scratch, {
  ...process.env,
  PATH: [scratch, process.env.PATH].join(delimiter),
  PRACTICE_MODEL_DIR: modelDir,
  HF_HUB_OFFLINE: '1',
  PYTHONPATH: [backend, lib].join(delimiter),
  PYTHONDONTWRITEBYTECODE: '1',
  NUMBA_CACHE_DIR: process.env.NUMBA_CACHE_DIR || join(root, 'data', 'practice-numba'),
  OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || '2',
});
if (process.argv[2] === '--dev') {
  // Avoid dev reload loops from Turbopack HMR hash mismatches on this
  // workspace's mounted filesystem. The regular dev/build commands are unchanged.
  const args = process.argv.slice(3);
  if (!args.some(arg => ['--webpack', '--turbo', '--turbopack'].includes(arg))) args.unshift('--webpack');
  launch(process.execPath, [join(root, 'node_modules/next/dist/bin/next'), 'dev', ...args], root, {
    ...process.env, JPLRC_LOCAL_PRACTICE: '1', PITCH_TRAINER_URL: 'http://127.0.0.1:' + port,
  });
}
