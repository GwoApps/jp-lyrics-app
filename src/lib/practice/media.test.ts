import assert from 'node:assert/strict';
import test from 'node:test';
import { readUpload, requestedBytes } from './media.ts';
import { MAX_AUDIO_BYTES } from './model.ts';
import { spawn } from 'node:child_process';
import { PracticeWorker } from './worker.ts';
import { parseMelody } from './analyze.ts';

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

test('pitch filtering rejects empty melodies and drops duplicate timestamps', () => {
  const note = { time: 0.125, midi: 57.001, prob: 0.8 };
  assert.throws(() => parseMelody([{ ...note, prob: 0.45 }, { ...note, time: -1 }]), /no_vocals/);
  assert.deepEqual(parseMelody([note, note, { ...note, time: 0.1 }, { ...note, midi: NaN }]), [[125, 57]]);
});

test('IPC serializes concurrent requests and reuses a worker after successful jobs', async t => {
  let launches = 0;
  const queue = new PracticeWorker(() => {
    launches++;
    return spawn(process.execPath, ['-e', `
      const fs = require('node:fs'), path = require('node:path');
      let busy = false;
      require('node:readline').createInterface({input:process.stdin}).on('line', line => {
        if (busy) process.exit(2);
        busy = true;
        const {dir,id} = JSON.parse(line);
        const data = fs.readFileSync(path.join(dir,'reference.wav'));
        console.log(JSON.stringify({id,progress:55}));
        setTimeout(() => {
          fs.writeFileSync(path.join(dir,'mix.m4a'),data);
          busy = false;
          console.log(JSON.stringify({id, done:true, engine:'pyin', notes:[]}));
        }, 30);
      });
    `], { stdio: ['pipe','pipe','inherit'] });
  });
  t.after(() => queue.close());
  const progress: number[] = [];
  const run = async (value: string) => {
    const result = await queue.run(new Blob([value]), async n => { progress.push(n); });
    return result.mix?.text();
  };
  assert.deepEqual(await Promise.all([run('one'), run('two')]), ['one','two']);
  assert.equal(launches, 1);
  assert.deepEqual(progress, [0,55,0,55]);
});

test('worker crash and silence reject the current job and allow restart', async t => {
  let launches = 0;
  const queue = new PracticeWorker(() => spawn(process.execPath,
    ['-e', launches++ ? 'process.stdin.resume()' : 'process.exit(1)'],
    { stdio: ['pipe','pipe','inherit'] }), 1500);
  t.after(() => queue.close());
  const run = () => queue.run(new Blob(['x']), async () => {});
  await assert.rejects(run, /analysis_interrupted/);
  await assert.rejects(run, /analysis_timeout/);
  assert.equal(launches, 2);
});

test('RMVPE salience uses its own threshold without weakening legacy pYIN filtering', () => {
  const notes = [0.03, 0.031, 0.49, 0.5, 1, 1.1].map((prob, i) => ({ time: i / 100, midi: 60, prob }));
  assert.deepEqual(parseMelody(notes, 'rmvpe'), [[10, 60], [20, 60], [30, 60], [40, 60]]);
  for (const engine of [undefined, 'pyin', 'unknown']) {
    assert.deepEqual(parseMelody(notes, engine), [[30, 60], [40, 60]]);
  }
});
