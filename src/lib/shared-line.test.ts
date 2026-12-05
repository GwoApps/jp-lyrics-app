import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSharedSongUrl, parseSharedSourceLine, resolveSharedLyricLine, resolveVisibleLineToSource, sourceLineVisibleNumber, visibleLineNumbersForSource } from './shared-line.ts';

test('parseSharedSourceLine ignores invalid and negative values', () => {
  assert.equal(parseSharedSourceLine('12'), 12);
  assert.equal(parseSharedSourceLine(' 3 '), 3);
  assert.equal(parseSharedSourceLine(null), null);
  assert.equal(parseSharedSourceLine(''), null);
  assert.equal(parseSharedSourceLine('-1'), null);
  assert.equal(parseSharedSourceLine('abc'), null);
  assert.equal(parseSharedSourceLine('1.5'), null);
});

test('buildSharedSongUrl appends a valid line for QR and copy-link', () => {
  assert.equal(buildSharedSongUrl('https://example.com', 's1', '12'), 'https://example.com/songs/s1?line=12');
  assert.equal(buildSharedSongUrl('https://example.com', 's1', null), 'https://example.com/songs/s1');
  assert.equal(buildSharedSongUrl('https://example.com', 's1', 'abc'), 'https://example.com/songs/s1');
});

test('resolveSharedLyricLine keeps blank source separators in place', () => {
  const lyrics = 'First\n\nSecond\n\n\nThird';
  assert.equal(resolveSharedLyricLine('0', lyrics), 0);
  assert.equal(resolveSharedLyricLine('2', lyrics), 2);
  assert.equal(resolveSharedLyricLine('5', lyrics), 5);
});

test('resolveSharedLyricLine ignores blank, out-of-range and invalid lines', () => {
  const lyrics = 'First\n\nSecond';
  assert.equal(resolveSharedLyricLine('1', lyrics), null);
  assert.equal(resolveSharedLyricLine('3', lyrics), null);
  assert.equal(resolveSharedLyricLine('99', lyrics), null);
  assert.equal(resolveSharedLyricLine('abc', lyrics), null);
  assert.equal(resolveSharedLyricLine('2', null), null);
});

test('resolveVisibleLineToSource skips blank separators and uses 1-based numbers', () => {
  const lyrics = 'First\n\nSecond\n\n\nThird';
  assert.deepEqual(resolveVisibleLineToSource('1', lyrics), { ok: true, sourceLine: 0, visibleNumber: 1 });
  assert.deepEqual(resolveVisibleLineToSource('2', lyrics), { ok: true, sourceLine: 2, visibleNumber: 2 });
  assert.deepEqual(resolveVisibleLineToSource('3', lyrics), { ok: true, sourceLine: 5, visibleNumber: 3 });
  assert.equal(sourceLineVisibleNumber(lyrics, 0), 1);
  assert.equal(sourceLineVisibleNumber(lyrics, 2), 2);
  assert.equal(sourceLineVisibleNumber(lyrics, 5), 3);
  assert.equal(sourceLineVisibleNumber(lyrics, 1), null);
});

test('resolveVisibleLineToSource reports invalid, empty and out-of-range input', () => {
  const lyrics = 'First\n\nSecond';
  assert.deepEqual(resolveVisibleLineToSource('0', lyrics), { ok: false, reason: 'invalid' });
  assert.deepEqual(resolveVisibleLineToSource('-1', lyrics), { ok: false, reason: 'invalid' });
  assert.deepEqual(resolveVisibleLineToSource('abc', lyrics), { ok: false, reason: 'invalid' });
  assert.deepEqual(resolveVisibleLineToSource('1.5', lyrics), { ok: false, reason: 'invalid' });
  assert.deepEqual(resolveVisibleLineToSource('3', lyrics), { ok: false, reason: 'outOfRange' });
  assert.deepEqual(resolveVisibleLineToSource('1', '\n\n'), { ok: false, reason: 'noLyrics' });
  assert.deepEqual(resolveVisibleLineToSource('1', null), { ok: false, reason: 'noLyrics' });
});

test('visibleLineNumbersForSource numbers non-blank rows and skips separators', () => {
  const lyrics = 'First\n\nSecond\n  \nThird';
  assert.deepEqual(visibleLineNumbersForSource(lyrics), [1, null, 2, null, 3]);
  assert.deepEqual(visibleLineNumbersForSource(''), [null]);
  assert.deepEqual(visibleLineNumbersForSource(null), [null]);
  const numbers = visibleLineNumbersForSource(lyrics);
  for (let i = 0; i < numbers.length; i += 1) {
    const n = numbers[i];
    assert.equal(n === null ? null : sourceLineVisibleNumber(lyrics, i), n);
    if (n !== null) assert.deepEqual(resolveVisibleLineToSource(String(n), lyrics), { ok: true, sourceLine: i, visibleNumber: n });
  }
});
