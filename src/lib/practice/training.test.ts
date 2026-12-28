import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeRow, alignmentKey, isAligned, lineRange, practiceLines, referenceDelta, scoreSegments,
  type PitchPoint, type PracticeTrack, type Segment,
} from './model.ts';
import { initialSelection, initialSettings } from './preferences.ts';
import { createVocalDetector, noteName } from './pitch.ts';
import { compareTake, direction, pitchAt, recommendedLine, scoreLine } from './scoring.ts';

function track(kind: PracticeTrack['kind'], offsetMs = 0): PracticeTrack {
  return { kind, version: kind, name: kind + '.wav', offsetMs, alignedWith: null, status: 'idle', progress: 0, melody: [] };
}

function tone(ms: number, pitch = 57, start = 0, hop = 20): PitchPoint[] {
  return Array.from({ length: Math.floor(ms / hop) }, (_, i) => [start + hop * (i + 0.5), pitch]);
}

const line: Segment = { start: 0, end: 10_000, line: 18 };
const target = tone(line.end);

test('A02 · YIN, live feedback and scoring agree at +80, −80, +50 and −50 cents', () => {
  for (const rate of [44100, 48000, 96000]) {
    const length = rate > 56000 ? 4096 : 2048;
    const detect = createVocalDetector(rate, length);
    for (const [cents, side] of [[80, 'high'], [-80, 'low'], [50, 'close'], [-50, 'close']] as const) {
      const hz = 220 * 2 ** (cents / 1200);
      const value = detect(Float32Array.from({ length }, (_, i) => 0.4 * Math.sin(2 * Math.PI * hz * i / rate)))!;
      assert.ok(Math.abs((value - 57) * 100 - cents) < 0.5);
      assert.equal(direction((value - 57) * 100), side);
      const result = scoreLine(line, target, tone(line.end, value), 0, false);
      assert.equal(result.hit, side === 'close' ? 100 : 0);
      assert.equal(result.issue?.direction ?? 'close', side);
    }
    assert.equal(detect(new Float32Array(length)), null);
    assert.equal(detect(new Float32Array(length).fill(0.2)), null);
  }
  assert.equal(noteName(57), 'A3');
});

test('A03 · a clipped chorus row compares with the full same row, independent of the other selected lines', () => {
  const sing = (correctMs: number) => scoreLine(line, target,
    [...tone(correctMs), ...tone(line.end - correctMs, 56.2, correctMs)], 0, false);
  const previous = new Map<string, number>();
  const take = compareTake([{ ...sing(8800), line: 17 }, sing(5800)], 'original/0.8', previous);
  const pick = recommendedLine(take)!;
  assert.equal(pick.line, 18);
  assert.equal(pick.hit, 58);
  assert.deepEqual(pick.issue, { direction: 'low', start: 5800, end: line.end });
  const invalid = scoreLine(line, target, [], 0, false);
  assert.equal(compareTake([invalid], 'original/0.8', previous)[0].change, undefined);
  const retry = compareTake([sing(8100)], 'original/0.8', previous)[0];
  assert.equal(retry.hit, 81);
  assert.equal(retry.change, 23);
  assert.equal(compareTake([sing(8100)], 'original/1', previous)[0].change, undefined);
  assert.equal(compareTake([{ ...sing(8100), start: 100 }], 'original/0.8', previous)[0].change, undefined);
});

test('A04 · coverage counts missing singing, excludes target silence, and gates short or thin takes', () => {
  const four = scoreLine(line, target, tone(4000), 0, false);
  assert.equal(four.coverage, 40);
  assert.equal(four.hit, null);
  assert.equal(four.issue, null);
  assert.equal(scoreLine(line, target, tone(6000), 0, false).hit, 100);
  assert.equal(scoreLine({ ...line, end: 999 }, target, target, 0, false).hit, null);
  assert.equal(scoreLine({ ...line, end: 1000 }, target, target, 0, false).hit, 100);
  const pauses = [...tone(2000), ...tone(2000, 57, 8000)];
  assert.equal(pitchAt(pauses, 5000), null);
  assert.equal(scoreLine(line, pauses, pauses, 0, false).coverage, 100);
  assert.equal(scoreLine(line, [], target, 0, false).hit, null);
  const tooBrief = scoreLine(line, target, [...tone(9740), ...tone(260, 56, 9740)], 0, false);
  assert.equal(tooBrief.issue, null);
  assert.equal(recommendedLine([four, tooBrief]), null);
});

test('A05 · offsets map 82.4–91.4 s of backing to 80–89 s of vocals, including a line boundary', () => {
  const original = track('original');
  const backing = track('backing', 2400);
  const library = { original, backing, canEdit: false };
  assert.equal(isAligned(library), false);
  backing.alignedWith = alignmentKey(original, backing);
  assert.equal(isAligned(library), true);
  const lines = practiceLines('a\n\nb\nc', [80000, null, 84000, 89000], backing.offsetMs);
  const range = lineRange(lines, 0, 2, 120000)!;
  assert.deepEqual(range, { start: 82400, end: 91400 });
  assert.equal(activeRow(lines, 86399), 0);
  assert.equal(activeRow(lines, 86400), 2);
  assert.deepEqual(lines.map(row => row.number), [1, 2, 3]);
  const rows = scoreSegments(lines, range, 120000);
  assert.deepEqual(rows, [{ start: 82400, end: 86400, line: 0 }, { start: 86400, end: 91400, line: 2 }]);
  const delta = referenceDelta(backing, original);
  assert.equal(rows[1].start + delta, 84000);
  const result = scoreLine(rows[1], tone(5000, 57, 84000), tone(5000, 57, 86400, 16), delta, false);
  assert.equal(result.hit, 100);
  assert.equal(result.coverage, 100);
  assert.equal(isAligned({ ...library, original: { ...original, offsetMs: 100 } }), false);
  assert.equal(isAligned({ ...library, backing: { ...backing, version: 'replacement' } }), false);
});

test('A06 · octave shift applies to the target only', () => {
  const sung = tone(line.end, 45);
  assert.equal(scoreLine(line, target, sung, 0, false).hit, 0);
  assert.equal(scoreLine(line, target, sung, 0, true).hit, 100);
  assert.equal(target[0][1], 57);
});

test('untimed lyrics use an A–B segment and settings survive only compatible changes', () => {
  const lines = practiceLines('a\nb\nc', [0, null, 5000], 0);
  const range = { start: 1000, end: 9000 };
  assert.equal(lineRange(lines, 0, 0, 10000), null);
  assert.deepEqual(scoreSegments(lines, range, 10000), [{ ...range, line: null }]);
  assert.deepEqual(scoreSegments(lines, { ...range, start: 5000 }, 10000), [{ ...range, start: 5000, line: 2 }]);
  assert.deepEqual(initialSettings('bad'), { speed: 1, repeats: 3, rest: 2, alternate: false, octaveDown: false });
  assert.equal(initialSettings('{"repeats":0,"rest":0}').repeats, 0);
  const file = track('original');
  const saved = JSON.stringify({ version: file.version, revision: '1', selection: { first: 0, last: 2 } });
  assert.deepEqual(initialSelection(saved, file, '1'), { first: 0, last: 2 });
  assert.equal(initialSelection(saved, file, '2'), null);
  assert.deepEqual(initialSelection(saved, track('backing'), '1'), { first: 0, last: 2 });
  const clip = JSON.stringify({ version: file.version, revision: '1', selection: range });
  assert.equal(initialSelection(clip, { ...file, version: 'new' }, '1'), null);
});
