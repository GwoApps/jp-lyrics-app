import assert from 'node:assert/strict';
import { test } from 'node:test';
import { artistIndexAtScrollPosition } from './useArtistIndexScroll.ts';

const position = (tops: number[], scrollTop: number, maxScroll: number) =>
  artistIndexAtScrollPosition(tops, 56, scrollTop, maxScroll);

test('tracks the most recent heading at the sticky line, in either direction', () => {
  assert.equal(position([154, 310, 630], 0, 1200), 0);
  assert.equal(position([-96, 60, 380], 250, 1200), 0);
  assert.equal(position([-99, 57, 377], 253, 1200), 1, 'allows fractional scroll rounding');
  assert.equal(position([-420, -264, 56], 574, 1200), 2);
  assert.equal(position([-110, 46, 366], 264, 1200), 1);
});

test('includes the last group when scrolling reaches the bottom without aligning its heading', () => {
  assert.equal(position([-250, 90, 280], 450, 450), 2);
  assert.equal(position([156, 215, 267], 0, 0), 0, 'a non-scrollable list starts at the first group');
  assert.equal(position([], 0, 0), -1);
});
