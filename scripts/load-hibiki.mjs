// Verify the local offline release before extracting or loading anything.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';

const image = 'hibiki-edge:1.1';
const imageId = 'sha256:b6dbec47747bb6c1b5714bc25fda3ec852802c89f547cd6f87c7cdf72df4b8f5';
const bundleHash = '1ed88e2f7e3e16d31e86666beb6c2dec8560393e854795c62c9db47898738783';
const archiveHash = '198923d691959d90f8f851ecfb64920512e5be3044f3642e9257640c35264806';

async function verify(file, expected) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== expected) throw new Error('Hibiki Edge 1.1 checksum mismatch');
}

const bundle = resolve(process.argv[2] || 'hibiki-edge-1.1-linux-amd64.tar');
await verify(bundle, bundleHash);
const inspect = () => execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}', image],
  { encoding: 'utf8' }).trim();
const exists = execFileSync('docker', ['image', 'ls', '-q', image], { encoding: 'utf8' }).trim();
if (!exists) {
  const dir = await mkdtemp(join(tmpdir(), 'hibiki-edge-'));
  try {
    const entry = 'hibiki-edge/hibiki-edge-1.1.tar.gz';
    execFileSync('tar', ['-xf', bundle, '-C', dir, entry], { stdio: 'inherit' });
    const archive = join(dir, entry);
    await verify(archive, archiveHash);
    execFileSync('docker', ['load', '-i', archive], { stdio: 'inherit' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
if (inspect() !== imageId) throw new Error('Unexpected local image ID for ' + image);
console.log('Verified ' + image + ' ' + imageId);
