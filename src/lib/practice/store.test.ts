import assert from 'node:assert/strict';
import test from 'node:test';
import * as schema from '../schema.ts';
import { createTestDb } from '../test-db.ts';
import { alignmentKey, isAligned } from './model.ts';
import { ANALYSIS_TIMEOUT } from './analyze.ts';

test('A01/A08 · shared tracks, atomic uploads, stale jobs, retry, byte ranges and cascading deletion', async t => {
  const { path, client } = createTestDb(t, 'practice', schema);
  // Import the production migrator only after pointing it at this file.
  const previous = process.env.TURSO_URL;
  process.env.TURSO_URL = 'file:' + path;
  t.after(() => {
    if (previous == null) delete process.env.TURSO_URL;
    else process.env.TURSO_URL = previous;
  });
  const { getDB, eq } = await import('../db.ts');
  const { listTracks, replaceTrack, removeTrack, calibrateTrack, audioResponse, analyzeTrack, retryTrack } = await import('./store.ts');
  const db = getDB();
  t.after(() => db.$client.close());
  const id = 'test-song';
  await db.insert(schema.songs).values({ id, title: 'test' }).run();
  const boundary = 512 * 1024;
  const data = new Uint8Array(boundary + 3);
  data.set([8, 9, 10, 11], boundary - 1);
  const blob = new Blob([data], { type: 'audio/wav' });
  const job = await replaceTrack(id, 'original', 'one.wav', blob);
  let calls = 0;
  let provideStems = false;
  const mix = data.slice();
  mix.set(new TextEncoder().encode('ftyp'), 4);
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/api/upload')) {
      calls++;
      assert.equal(((init.body as FormData).get('file') as File).size, blob.size);
      return Response.json({ file_id: 'a'.repeat(64) });
    }
    if (url.includes('/api/stems/')) {
      return new Response(mix, { headers: { 'Content-Type': 'audio/mp4', 'Content-Length': String(mix.length) } });
    }
    const payload = { done: true, notes: { stems: provideStems, notes: [{ time: 0, midi: 57, prob: 1 }] } };
    return new Response('data: ' + JSON.stringify(payload) + '\n\n');
  });
  await analyzeTrack(id, job, blob);
  const owner = await listTracks(id, true), reader = await listTracks(id, false);
  assert.equal(reader.canEdit, false);
  assert.deepEqual(owner.original, reader.original);
  const original = owner.original!;
  assert.equal(original.status, 'ready');
  assert.deepEqual(original.melody, [[0, 57]]);
  const request = (range: string) => new Request('https://example.invalid/', { headers: { Range: range } });
  const part = await audioResponse(id, original, request('bytes=524287-524289'));
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), 'bytes 524287-524289/524291');
  assert.equal(part.headers.get('content-length'), '3');
  assert.deepEqual([...new Uint8Array(await part.arrayBuffer())], [8, 9, 10]);
  assert.equal((await audioResponse(id, original, request('bytes=524291-'))).status, 416);

  await replaceTrack(id, 'backing', 'backing.wav', blob);
  const backing = (await listTracks(id, true)).backing!;
  await calibrateTrack(id, backing, 2400, alignmentKey(original, { ...backing, offsetMs: 2400 }));
  assert.ok(isAligned(await listTracks(id, false)));
  await replaceTrack(id, 'backing', 'different.wav', blob, backing);
  const second = await listTracks(id, true);
  assert.equal(second.backing?.offsetMs, 0);
  assert.equal(isAligned(second), false);
  assert.deepEqual(second.original, original);
  assert.equal(calls, 1);

  // Simulate a chunk write failure after the old row has been deleted within the batch.
  await client.execute("CREATE TRIGGER fail_part BEFORE INSERT ON song_practice_chunks WHEN NEW.part = 1 BEGIN SELECT RAISE(ABORT, 'test_write_failed'); END");
  await assert.rejects(replaceTrack(id, 'original', 'broken.wav', blob, original));
  await client.execute('DROP TRIGGER fail_part');
  assert.deepEqual((await listTracks(id, true)).original, original);
  assert.deepEqual([...new Uint8Array(await (await audioResponse(id, original, request('bytes=-3'))).arrayBuffer())], [9, 10, 11]);

  assert.equal((await audioResponse(id, original, request('bytes=0-3'), true)).status, 404);
  provideStems = true;
  const split = await retryTrack(id, original);
  assert.ok(split);
  await analyzeTrack(id, split);
  assert.ok((await listTracks(id, false)).original?.stems);
  assert.equal(await retryTrack(id, original), null); // stale editor cannot rerun completed split
  assert.deepEqual((await listTracks(id, false)).backing, second.backing);
  const packed = await audioResponse(id, original, request('bytes=524287-524289'), true);
  assert.equal(packed.status, 206);
  assert.equal(packed.headers.get('content-type'), 'audio/mp4');
  assert.deepEqual([...new Uint8Array(await packed.arrayBuffer())], [8, 9, 10]);
  assert.equal((await audioResponse(id, original, request('bytes=4-7'), true)).status, 206);
  assert.equal((await audioResponse('another-song', original, request('bytes=0-1'), true)).status, 404);
  assert.equal((await audioResponse(id, second.backing!, request('bytes=0-1'), true)).status, 404);

  const replacement = await replaceTrack(id, 'original', 'two.wav', blob, original);
  assert.deepEqual(await db.select().from(schema.practiceStems), []);
  await analyzeTrack(id, job, blob); // late completion for a previous file
  const pending = (await listTracks(id, false)).original!;
  assert.equal(pending.status, 'analyzing');
  assert.deepEqual(pending.melody, []);
  assert.equal((await audioResponse(id, original, request('bytes=0-1'))).status, 404);
  assert.equal(await retryTrack(id, pending), null);
  const expired = Date.now() - ANALYSIS_TIMEOUT - 100;
  await db.update(schema.practiceTracks).set({ startedAt: expired, heartbeatAt: Date.now() })
    .where(eq(schema.practiceTracks.version, replacement.version)).run();
  assert.equal((await listTracks(id, true)).original!.status, 'analyzing');
  assert.equal(await retryTrack(id, pending), null);
  await db.update(schema.practiceTracks).set({ heartbeatAt: expired })
    .where(eq(schema.practiceTracks.version, replacement.version)).run();
  const stale = (await listTracks(id, true)).original!;
  assert.equal(stale.status, 'failed');
  const retry = await retryTrack(id, stale);
  assert.ok(retry);
  await analyzeTrack(id, { version: stale.version, startedAt: expired }, blob);
  assert.equal((await listTracks(id, true)).original?.status, 'analyzing');
  await analyzeTrack(id, retry); // reassembles the stored chunks without another upload
  assert.equal((await listTracks(id, true)).original?.status, 'ready');
  assert.ok((await listTracks(id, true)).original?.stems);
  await removeTrack(id, pending);
  assert.deepEqual(await db.select().from(schema.practiceStems), []);
  assert.equal((await listTracks(id, true)).original, undefined);
  await db.delete(schema.songs).where(eq(schema.songs.id, id)).run();
  assert.deepEqual(await db.select().from(schema.practiceTracks), []);
  assert.deepEqual(await db.select().from(schema.practiceChunks), []);
});
