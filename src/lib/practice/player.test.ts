import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { PracticePlayer, type Plan } from './player.ts';

class TestAudio extends EventTarget {
  paused = true;
  muted = false;
  ended = false;
  currentTime = 0;
  playbackRate = 1;
  preservesPitch = false;
  pause() { this.paused = true; }
  async play() { this.paused = false; }
}

const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function setup(t: TestContext, check = false) {
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const win = new EventTarget();
  const audio = new TestAudio();
  const track = Object.assign(new EventTarget(), { stop: t.mock.fn() });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const devices = { getUserMedia: async () => stream };
  const callbacks = new Map<number, FrameRequestCallback>();
  let now = performance.now() + 100, frame = 0;
  const input = Float32Array.from({ length: 16384 }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 220 * i / 48000));
  class TestContextAudio {
    sampleRate = 48000;
    state = 'running';
    async resume() {}
    async close() { this.state = 'closed'; }
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() { return { getFloatTimeDomainData(buffer: Float32Array) { buffer.set(input); } }; }
  }
  for (const [key, value] of Object.entries({
    window: win, document: doc, navigator: { mediaDevices: devices }, AudioContext: TestContextAudio,
    requestAnimationFrame: (fn: FrameRequestCallback) => { callbacks.set(++frame, fn); return frame; },
    cancelAnimationFrame: (id: number) => callbacks.delete(id),
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  function advance(ms: number) {
    audio.currentTime = ms / 1000;
    now += 20;
    const todo = [...callbacks.values()];
    callbacks.clear();
    todo.forEach(fn => fn(now));
  }
  const player = new PracticePlayer(audio as unknown as HTMLAudioElement, () => {}, check);
  const plan: Plan = {
    start: 82400, end: 91400, speed: 0.8, delta: -2400, latencyMs: 0,
    repeats: 3, rest: 2, alternate: false, octaveDown: false, conditions: 'backing',
    segments: [{ line: 17, start: 82400, end: 86400 }, { line: 18, start: 86400, end: 91400 }],
    reference: Array.from({ length: 450 }, (_, i) => [80010 + i * 20, 57]),
  };
  return { player, doc, audio, track, stream, devices, advance, plan, win, callbacks };
}

test('A05 · all three slow passes seek the audio clock, rest is unscored and restart discards a partial pass', async t => {
  const { player, audio, advance, plan, track } = setup(t);
  player.start(plan, 'measure');
  await settle();
  advance(83400);
  assert.ok(player.trace.length > 0 && player.trace.length < 20, 'only recover actual buffered frames');
  player.restart();
  await settle();
  assert.equal(player.trace.length, 0);
  assert.equal(player.previous.size, 0);
  for (let round = 1; round <= 3; round++) {
    assert.equal(audio.currentTime, 82.4);
    assert.equal(audio.playbackRate, 0.8);
    assert.equal(audio.preservesPitch, true);
    assert.equal(player.state.round, round);
    assert.equal(player.state.resultsRound, round - 1);
    // On the second pass the renderer only wakes every 200 ms.
    for (let i = 82400; i < 91400; i += round === 2 ? 160 : 16) advance(i);
    advance(91400);
    assert.equal(audio.paused, true);
    assert.equal(player.state.resultsRound, round);
    assert.deepEqual(player.state.results.map(row => row.hit), [100, 100]);
    assert.deepEqual(player.state.results.map(row => row.coverage), [100, 100]);
    assert.equal(player.state.results[1].change, round === 1 ? undefined : 0);
    if (round < 3) {
      assert.equal(player.state.state, 'rest');
      player.skipRest();
      await settle();
    }
  }
  assert.equal(player.state.state, 'ended');
  assert.equal(player.state.micOpen, false);
  assert.equal(track.stop.mock.callCount(), 2);
  player.destroy();
});

test('A07 · mic check, listening, silent solo and suspension use separate states', async t => {
  const { player, audio, advance, plan, doc, win, callbacks } = setup(t, true);
  player.start({ ...plan, alternate: true, repeats: 1 }, 'measure');
  await settle();
  advance(plan.start);
  assert.equal(player.state.state, 'checking');
  assert.equal(audio.paused, true);
  assert.ok(player.state.actual);
  assert.equal(player.trace.length, 0);
  player.confirmMic();
  await settle();
  assert.equal(player.state.phase, 'listen');
  assert.equal(audio.muted, false);
  advance(86000);
  assert.equal(player.trace.length, 0);
  advance(plan.end);
  assert.equal(player.state.results.length, 0);
  player.skipRest();
  await settle();
  assert.equal(audio.muted, true);
  assert.equal(player.state.phase, 'sing');
  advance(83000);
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(audio.paused, true);
  assert.equal(player.state.micOpen, false);
  assert.equal(player.state.state, 'paused');
  assert.equal(callbacks.size, 0);
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(player.state.state, 'paused');
  player.resume();
  await settle();
  assert.equal(audio.currentTime, 83);
  assert.equal(audio.muted, true);
  win.dispatchEvent(new Event('pagehide'));
  assert.equal(player.state.micOpen, false);
  player.destroy();
});

test('A07 · no target gives a trace without a grade, denial leaves playback available', async t => {
  const { player, plan, devices, advance, audio } = setup(t);
  player.start({ ...plan, reference: [], repeats: 1 }, 'measure');
  await settle();
  advance(plan.start + 500);
  advance(plan.end);
  assert.ok(player.trace.length);
  assert.deepEqual(player.state.results, []);
  devices.getUserMedia = async () => { throw new Error('denied'); };
  player.start(plan, 'measure');
  await settle();
  assert.equal(player.state.error, 'micError');
  player.start(plan, 'preview');
  await settle();
  assert.equal(audio.paused, false);
  advance(plan.end);
  assert.equal(player.state.state, 'ended');
  assert.equal(player.previous.size, 0);
  player.destroy();
});

test('late microphone permission after navigation closes its stream and never starts playback', async t => {
  const { player, plan, devices, stream, track, audio } = setup(t);
  let grant!: () => void;
  devices.getUserMedia = () => new Promise(resolve => { grant = () => resolve(stream); });
  player.start(plan, 'measure');
  await settle();
  player.destroy();
  grant();
  await settle();
  assert.equal(audio.paused, true);
  assert.equal(track.stop.mock.callCount(), 1);
});

test('scrubbing freezes the audio clock and sampling, cancelling keeps the same take and stream', async t => {
  const { player, audio, plan, advance, track, callbacks } = setup(t);
  player.start(plan, 'measure');
  await settle();
  advance(83600);
  const take = player.trace;
  assert.ok(take.length);
  player.beginScrub();
  audio.dispatchEvent(new Event('pause'));
  assert.equal(player.state.state, 'scrubbing');
  assert.equal(audio.paused, true);
  assert.equal(callbacks.size, 0);
  assert.equal(player.state.actual, null);
  player.finishScrub(null, 180000);
  await settle();
  assert.equal(player.trace, take);
  assert.equal(audio.currentTime, 83.6);
  assert.equal(audio.paused, false);
  assert.equal(track.stop.mock.callCount(), 0);
  assert.equal(callbacks.size, 1);
  player.destroy();
});

test('after a seek the first pitch window contains no sound from the drag, even at slow speed', async t => {
  const { player, plan, advance } = setup(t);
  player.start(plan, 'measure');
  await settle();
  advance(83000);
  player.beginScrub();
  player.finishScrub(85000, 180000);
  await settle();
  advance(85016);
  advance(85032);
  assert.equal(player.trace.length, 0);
  // The 2048-sample detector at 48 kHz needs a full fresh frame. Backfilling
  // from a delayed UI tick must observe the same cutoff on the file clock.
  advance(85120);
  assert.ok(player.trace.length);
  assert.ok(player.trace[0][0] >= 85000 + 2048 / 48000 * 1000 * plan.speed);
  player.destroy();
});

test('a seek in a measured pass retains the loop and only scores complete subsequent lines', async t => {
  const { player, audio, plan, advance, track } = setup(t);
  player.start(plan, 'measure');
  await settle();
  advance(83200);
  const first = player.trace;
  player.beginScrub();
  player.finishScrub(84800, 180000);
  await settle();
  assert.notEqual(player.trace, first);
  assert.equal(audio.currentTime, 84.8);
  assert.equal(audio.paused, false);
  assert.equal(player.state.micOpen, true);
  assert.equal(track.stop.mock.callCount(), 0);
  for (let time = 84800; time < plan.end; time += 16) advance(time);
  advance(plan.end);
  assert.deepEqual(player.state.results.map(row => [row.line, row.hit]), [[18, 100]]);
  assert.equal(player.previous.size, 1);
  player.beginScrub();
  player.finishScrub(null, 180000);
  assert.equal(player.state.state, 'rest');
  player.skipRest();
  await settle();
  assert.equal(audio.currentTime, 82.4);
  assert.equal(player.state.round, 2);
  for (let time = plan.start; time < plan.end; time += 16) advance(time);
  advance(plan.end);
  assert.deepEqual(player.state.results.map(row => [row.line, row.change]), [[17, undefined], [18, 0]]);
  player.destroy();
});

test('starting at an idle seek survives the mic check, paused seeks never start audio or open the mic', async t => {
  const { player, audio, plan, track } = setup(t, true);
  player.finishScrub(85100, 180000);
  assert.equal(player.state.state, 'idle');
  assert.equal(audio.paused, true);
  player.start(plan, 'measure', 1, player.state.position);
  await settle();
  assert.equal(player.state.state, 'checking');
  player.confirmMic();
  await settle();
  assert.equal(audio.currentTime, 85.1);
  player.pause();
  player.beginScrub();
  player.finishScrub(84000, 180000);
  assert.equal(audio.currentTime, 84);
  assert.equal(player.state.state, 'paused');
  assert.equal(audio.paused, true);
  assert.equal(player.state.micOpen, false);
  assert.equal(track.stop.mock.callCount(), 1);
  player.resume();
  await settle();
  assert.equal(audio.currentTime, 84);
  assert.equal(player.state.micOpen, true);
  player.destroy();
});

test('leaving the loop switches a muted solo to unscored playback and reaching the file end stays stopped', async t => {
  const { player, audio, plan, advance, track } = setup(t);
  player.start({ ...plan, alternate: true }, 'measure');
  await settle();
  advance(plan.end);
  player.skipRest();
  await settle();
  assert.equal(audio.muted, true);
  player.beginScrub();
  player.finishScrub(73000, 180000);
  await settle();
  assert.equal(player.state.phase, 'preview');
  assert.equal(audio.currentTime, 73);
  assert.equal(audio.paused, false);
  assert.equal(audio.muted, false);
  assert.equal(player.state.measuring, false);
  assert.equal(track.stop.mock.callCount(), 1);
  player.beginScrub();
  player.finishScrub(180000, 180000);
  await settle();
  assert.equal(audio.paused, true);
  assert.equal(audio.currentTime, 180);
  assert.equal(player.state.state, 'idle');
  assert.equal(player.previous.size, 0);
  player.destroy();
});

test('a background interruption during a drag cannot restart playback or microphone capture', async t => {
  const { player, audio, plan, doc, track, callbacks } = setup(t);
  player.start(plan, 'measure');
  await settle();
  player.beginScrub();
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  player.finishScrub(null, 180000);
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  await settle();
  assert.equal(player.state.state, 'paused');
  assert.equal(player.state.micOpen, false);
  assert.equal(track.stop.mock.callCount(), 1);
  assert.equal(audio.paused, true);
  assert.equal(callbacks.size, 0);
  player.destroy();
});
