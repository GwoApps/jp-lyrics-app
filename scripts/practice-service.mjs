import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const root = fileURLToPath(new URL('../', import.meta.url));
const venv = join(root, 'data/venv');
const python = process.env.PITCH_TRAINER_PYTHON || join(venv, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const setup = process.argv[2] === '--setup';
if (setup && !existsSync(python) && !process.env.PITCH_TRAINER_PYTHON) {
  execFileSync('uv', ['venv', '--python', '3.12', venv], { stdio: 'inherit' });
}
if (!existsSync(python)) {
  console.error('Run npm run pitch:setup first.');
  process.exit(1);
}

const home = resolve(process.env.HIBIKI_HOME || join(root, 'data/hibiki'));
process.env.HIBIKI_HOME = home;
if (!['edge/core.py', 'edge/pitch.py', 'models/pitch/manifest.json', 'models/mixed/manifest.json']
  .every(file => existsSync(join(home, file)))) {
  throw new Error('Set HIBIKI_HOME to the unpacked Hibiki Edge 1.1 directory. See docs/singing-practice.md');
}
if (setup) {
  execFileSync('uv', ['pip', 'install', '--python', python,
    '-r', join(root, 'scripts/practice-requirements.txt')], { stdio: 'inherit' });
  process.exit(0);
}

if (process.argv[2] === '--dev') {
  execFileSync(process.execPath, [join(root, 'node_modules/next/dist/bin/next'), 'dev', ...process.argv.slice(3)], {
    cwd: root, stdio: 'inherit', env: { ...process.env, JPLRC_LOCAL_PRACTICE: '1' },
  });
  process.exit(0);
}
if (process.argv[2] !== '--test') throw new Error('Expected --setup, --dev or --test');

const scratch = mkdtempSync(join(tmpdir(), 'jplrc-pitch-'));
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));
const codecs = join(root, 'data', 'practice-codecs', 'imageio_ffmpeg', 'binaries');
const bundled = existsSync(codecs) && readdirSync(codecs).find(file => file.startsWith('ffmpeg-'));
if (bundled) copyFileSync(join(codecs, bundled), join(scratch, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'));

execFileSync(python, [join(root, 'scripts/edge_worker_test.py')], {
  cwd: scratch, stdio: 'inherit',
  env: {
    ...process.env,
    PATH: [scratch, process.env.PATH].join(delimiter),
    PYTHONUTF8: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || '2',
  },
});
