import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { resizeCover } from './cover-resize.ts';

async function png(width: number, height: number) {
  const buffer = await sharp({ create: { width, height, channels: 4, background: '#bada5588' } }).png().toBuffer();
  return { bytes: new Uint8Array(buffer).buffer, mime: 'image/png' };
}

test('local thumbnail bounds both axes, retains alpha and reduces the response bytes', async () => {
  const source = await png(500, 800);
  const thumbnail = await resizeCover(source, 192);
  assert.ok(thumbnail);
  assert.equal(thumbnail.mime, 'image/webp');
  assert.ok(thumbnail.bytes.byteLength < source.bytes.byteLength);
  const metadata = await sharp(Buffer.from(thumbnail.bytes)).metadata();
  assert.deepEqual([metadata.width, metadata.height, metadata.hasAlpha], [120, 192, true]);
});

test('local processing does not enlarge small images, convert GIFs, or break on invalid uploads', async () => {
  const small = await png(48, 64);
  assert.equal(await resizeCover(small, 192), null);
  assert.equal(await resizeCover({ ...small, mime: 'image/gif' }, 96), null);
  assert.equal(await resizeCover({ mime: 'image/png', bytes: new ArrayBuffer(10) }, 96), null);
});
