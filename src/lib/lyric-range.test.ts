import assert from 'node:assert/strict';
import test from 'node:test';
import { copyLyricRangeText, lyricRange, lyricRangeQuery, resolveShareSelection } from './lyric-range.ts';

const raw = ['始まり', '', '二番', '三番', '終わり'];

test('normalizes reverse drags without losing empty source rows', () => {
  const range = lyricRange(3, 0);
  assert.deepEqual(range, { start: 0, end: 3 });
  assert.equal(copyLyricRangeText(raw, range), '始まり\n\n二番\n三番');
  assert.equal(lyricRangeQuery(range), 'line=0&lineEnd=3');
  assert.equal(lyricRangeQuery(lyricRange(0, 0)), 'line=0');
});

test('copies only aligned translations; missing translations cannot leak other rows', () => {
  const translations = ['开始', '', '', '第三行', '结束'];
  assert.equal(copyLyricRangeText(translations, lyricRange(0, 3)), '开始\n\n\n第三行');
  assert.equal(copyLyricRangeText(translations, lyricRange(1, 2)), '');
});

test('share preselection uses the original indices, skips blank rows and preserves single-line links', () => {
  const lines = [0, 2, 3, 4].map(index => ({ index }));
  assert.deepEqual(resolveShareSelection(lines, '0', '3', raw.length), [0, 1, 2]);
  assert.deepEqual(resolveShareSelection(lines, '2', null, raw.length), [1]);
  assert.deepEqual(resolveShareSelection(lines, '1', null, raw.length), []);
  assert.deepEqual(resolveShareSelection(lines, '1', '3', raw.length), [1, 2]);
  assert.deepEqual(resolveShareSelection(lines, '3', '2', raw.length), [2]);
  assert.deepEqual(resolveShareSelection(lines, '0', '999999', raw.length), [0]);
  assert.deepEqual(resolveShareSelection(lines, 'bad', '3', raw.length), []);
});

test('a filtered final source row still includes every shareable lyric in the range', () => {
  const lines = [{ index: 0 }, { index: 1 }];
  assert.deepEqual(resolveShareSelection(lines, '0', '2', 3), [0, 1]);
  assert.deepEqual(resolveShareSelection(lines, '0', '3', 3), [0]);
  assert.deepEqual(resolveShareSelection(lines, '2', '2', 3), []);
});
