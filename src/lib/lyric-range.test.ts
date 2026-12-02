import assert from 'node:assert/strict';
import test from 'node:test';
import { copySelectedLyrics, includeLyricRange, lyricRange, lyricSelectionQuery, resolveShareSelection, toggleLyricRow } from './lyric-range.ts';

const raw = ['始まり', '', '二番', '三番', '終わり'];

test('normalizes reverse drags without losing empty source rows', () => {
  const range = lyricRange(3, 0);
  assert.deepEqual(range, { start: 0, end: 3 });
  const selected = includeLyricRange(new Set(), raw, range);
  assert.equal(copySelectedLyrics(raw, raw, selected), '始まり\n\n二番\n三番');
  assert.equal(lyricSelectionQuery(selected), 'line=0&lines=0,2,3');
  assert.equal(lyricSelectionQuery(new Set([0])), 'line=0');
});

test('copies only aligned translations; missing translations cannot leak other rows', () => {
  const translations = ['开始', '', '', '第三行', '结束'];
  assert.equal(copySelectedLyrics(translations, raw, new Set([0, 2, 3])), '开始\n\n\n第三行');
  assert.equal(copySelectedLyrics(translations, raw, new Set([2])), '');
});

test('click toggles only one row and a second drag adds without changing existing picks', () => {
  const initial = new Set([0, 2, 3]);
  const picked = toggleLyricRow(toggleLyricRow(initial, 2), 4);
  assert.deepEqual([...picked], [0, 3, 4]);
  assert.deepEqual([...initial], [0, 2, 3]);
  assert.equal(copySelectedLyrics(raw, raw, picked), '始まり\n三番\n終わり');
  assert.deepEqual([...includeLyricRange(picked, raw, lyricRange(2, 3))], [0, 3, 4, 2]);
});

test('sparse selections share exact source rows in song order and ignore malformed indices', () => {
  const lines = [{ index: 0 }, { index: 2 }, { index: 3 }, { index: 4 }];
  assert.equal(lyricSelectionQuery(new Set([4, 0])), 'line=0&lines=0,4');
  assert.deepEqual(resolveShareSelection(lines, '0', '4', raw.length, '4,2,4,3x,99,-1,1'), [1, 3]);
  assert.deepEqual(resolveShareSelection(lines, '0', '4', raw.length, 'bad'), []);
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
