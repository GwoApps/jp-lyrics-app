import assert from 'node:assert/strict';
import test from 'node:test';
import { readUpload, requestedBytes } from './media.ts';
import { MAX_AUDIO_BYTES } from './model.ts';
import { ANALYSIS_TIMEOUT, extractMelody, parseMelody } from './analyze.ts';

function request(data: Uint8Array, size = data.length) {
  return new Request('https://example.invalid/', {
    method: 'PUT', body: new Blob([data as Uint8Array<ArrayBuffer>]),
    headers: { 'Content-Length': String(size) },
  });
}

test('audio upload checks actual container and payload before replacement', async () => {
  const wav = Buffer.alloc(60);
  wav.write('RIFF');
  wav.writeUInt32LE(52, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(44100, 24);
  wav.writeUInt32LE(88200, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(16, 40);
  assert.equal((await readUpload(request(wav)))?.type, 'audio/wav');
  assert.equal(await readUpload(request(wav, MAX_AUDIO_BYTES + 1)), null);
  assert.equal(await readUpload(request(wav, 59)), null);
  assert.equal(await readUpload(request(wav.subarray(0, 59))), null);
  wav.writeUInt16LE(7, 20);
  assert.equal(await readUpload(request(wav)), null);

  const mp3 = Buffer.alloc(512);
  mp3.write('ID3');
  mp3[9] = 15;
  assert.equal(await readUpload(request(mp3)), null);
  mp3.set([255, 251, 144, 0], 25);
  assert.equal((await readUpload(request(mp3)))?.type, 'audio/mpeg');
  assert.equal((await readUpload(request(mp3.subarray(25))))?.type, 'audio/mpeg');

  const box = (tag: string, body: string) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(8 + body.length);
    return Buffer.concat([length, Buffer.from(tag + body)]);
  };
  const mp4 = [box('ftyp', 'isom'), box('mdat', '0123456789')];
  assert.equal((await readUpload(request(Buffer.concat([...mp4, box('moov', 'sounmp4a')]))))?.type, 'audio/mp4');
  assert.equal(await readUpload(request(Buffer.concat([...mp4, box('moov', 'videsounmp4a')]))), null);
});

test('single byte ranges include suffixes and reject unsatisfiable or multipart requests', () => {
  assert.deepEqual(requestedBytes(null, 500), { start: 0, end: 499 });
  assert.deepEqual(requestedBytes('bytes=0-1', 500), { start: 0, end: 1 });
  assert.deepEqual(requestedBytes('bytes=2-', 500), { start: 2, end: 499 });
  assert.deepEqual(requestedBytes('bytes=-30', 500), { start: 470, end: 499 });
  assert.deepEqual(requestedBytes('bytes=400-600', 500), { start: 400, end: 499 });
  for (const bad of ['bytes=-0', 'bytes=-', 'bytes=12-11', 'bytes=500-', 'bytes=1-2,8-9']) {
    assert.equal(requestedBytes(bad, 500), null);
  }
});

test('pitch-trainer SSE adapter handles fresh, cached, interrupted and unusable analyses', async t => {
  const fileId = '1'.repeat(64);
  const root = 'https://pitch.invalid';
  const note = { time: 0.125, midi: 57.001, prob: 0.8 };
  const notes = { count: 1, notes: [note] };
  const frames = (...items: unknown[]) => items.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('');
  let sse = frames({ progress: 1 }, { progress: 5 }, { progress: 7 }, { progress: 98 }, { done: true, notes });
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === root + '/api/upload') {
      assert.equal(init.method, 'POST');
      const file = (init.body as FormData).get('file') as File;
      assert.equal(file.name, 'reference.wav');
      return Response.json({ file_id: fileId });
    }
    assert.equal(url, root + '/api/extract-melody-progress/' + fileId + '?stems=1');
    return new Response(sse);
  });
  const progress: number[] = [];
  const run = () => extractMelody(new Blob(['test'], { type: 'audio/wav' }), async n => { progress.push(n); }, root + '/');
  assert.deepEqual((await run()).points, [[125, 57]]);
  assert.deepEqual(progress, [5, 98]);
  sse = frames({ stage: 'cache_hit', done: true, notes });
  assert.deepEqual((await run()).points, [[125, 57]]);
  sse = frames({ progress: 30 });
  await assert.rejects(run, /interrupted/);
  sse = frames({ stage: 'error', done: true });
  await assert.rejects(run, /analysis_failed/);
  assert.throws(() => parseMelody([{ ...note, prob: 0.45 }, { ...note, time: -1 }]), /no_vocals/);
  assert.deepEqual(parseMelody([note, note, { ...note, time: 0.1 }, { ...note, midi: NaN }]), [[125, 57]]);
});

test('a long separation at the same percentage stays alive until the status stream goes silent', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let signal!: AbortSignal;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/api/upload')) return Response.json({ file_id: 'c'.repeat(64) });
    signal = init.signal!;
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller;
        signal.addEventListener('abort', () => controller.error(new Error('test_timeout')));
      },
    }));
  });
  const progress: number[] = [];
  const job = assert.rejects(extractMelody(new Blob(), async n => { progress.push(n); }), /test_timeout/);
  await settle();
  const frame = new TextEncoder().encode('data: {"progress":55}\n\n');
  for (let i = 0; i < 20; i++) {
    t.mock.timers.tick(60_000);
    stream.enqueue(frame);
    await settle();
  }
  assert.equal(progress.length, 20);
  assert.equal(progress.at(-1), 55);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(ANALYSIS_TIMEOUT);
  assert.equal(signal.aborted, true);
  await job;
});

test('RMVPE salience uses its own threshold without weakening legacy pYIN filtering', () => {
  const notes = [0.03, 0.031, 0.49, 0.5, 1, 1.1].map((prob, i) => ({ time: i / 100, midi: 60, prob }));
  assert.deepEqual(parseMelody(notes, 'rmvpe'), [[10, 60], [20, 60], [30, 60], [40, 60]]);
  for (const engine of [undefined, 'pyin', 'unknown']) {
    assert.deepEqual(parseMelody(notes, engine), [[30, 60], [40, 60]]);
  }
});
