import assert from 'node:assert/strict';
import test from 'node:test';
import { followWindow, pitchSpan, pitchTimeline } from './pitch-timeline.ts';
import { pitchAt } from './scoring.ts';
import { referenceDelta, type PitchPoint, type PracticeTrack } from './model.ts';

test('the pitch timeline retains the full file clock, quiet sections and notes outside the practice line', () => {
  const points: PitchPoint[] = [[6000, 42], [83985, 57], [84008, 58], [87000, 61], [172000, 79]];
  const song = pitchTimeline(points, 180000, 0, false);
  assert.equal(song.start, 0);
  assert.equal(song.end, 180000);
  assert.deepEqual(song.points, points);
  assert.ok(song.low < 42 && song.high > 79);
  assert.equal(pitchAt(song.points, 0), null);
  assert.equal(pitchAt(song.points, 84000), 58);
  assert.equal(pitchAt(song.points, 120000), null);
  assert.equal(pitchAt(song.points, 179000), null);
});

test('backing lead-in and octave changes transform the entire reference without shifting the scoring data', () => {
  const offset = (offsetMs: number) => ({ offsetMs }) as PracticeTrack;
  const points: PitchPoint[] = [[300, 60], [84000, 57], [179999, 62], [180000, 63]];
  const song = pitchTimeline(points, 182400, referenceDelta(offset(2400), offset(0)), true);
  assert.deepEqual(song.points, [[2700, 48], [86400, 45], [182399, 50]]);
  assert.equal(pitchAt(song.points, 84000), null);
  assert.equal(pitchAt(song.points, 86400), 45);
  assert.deepEqual(points[1], [84000, 57]);
  const early = pitchTimeline(points, 180000, 3000, false);
  assert.deepEqual(early.points, [[81000, 57], [176999, 62], [177000, 63]]);
});

test('the follow window crosses a lyric boundary and stops only at file edges, including after slow seeks', () => {
  const window = followWindow(180000, 84000, 1);
  assert.ok(window.start < 84000 && window.end > 84000);
  assert.equal(window.end - window.start, 5000);
  assert.equal(followWindow(180000, 84001, 1).start, window.start + 1);
  assert.deepEqual(followWindow(180000, 100, 0.8), { start: 0, end: 4000 });
  assert.deepEqual(followWindow(180000, 180000, 0.8), { start: 176000, end: 180000 });
  assert.deepEqual(followWindow(180000, 84000, 1), window);
  assert.deepEqual(followWindow(2000, 200, 1), { start: 0, end: 2000 });
});

test('zoom keeps the playhead anchored, handles short files and resets to five seconds of playback', () => {
  assert.equal(pitchSpan(8000, 1), 5000);
  assert.equal(pitchSpan(180000, 0.8, null), 4000);
  assert.equal(pitchSpan(180000, 0.8, 2500), 2500);
  assert.equal(pitchSpan(180000, 1, 120), 1000);
  assert.equal(pitchSpan(800, 1, 120), 800);
  assert.equal(pitchSpan(0, 1, 2000), 0);
  for (const ms of [1000, 2500, 5000, 10000, 60000]) {
    const view = followWindow(180000, 84000, 1, ms);
    assert.equal(view.end - view.start, ms);
    assert.equal((84000 - view.start) / ms, 0.58);
  }
  assert.deepEqual(followWindow(180000, 84000, 1, 240000), { start: 0, end: 180000 });
  assert.deepEqual(followWindow(180000, 179990, 1, 500), { start: 179000, end: 180000 });
});

test('a missing reference keeps the microphone display range and leaves the target empty', () => {
  const song = pitchTimeline([], 90000, 0, false);
  assert.equal(song.end, 90000);
  assert.deepEqual(song.points, []);
  assert.ok(song.low < 57 && song.high > 57);
  assert.equal(pitchTimeline([[0, 57]], 0, 0, false).points.length, 0);
});
