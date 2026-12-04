import assert from 'node:assert/strict';
import test from 'node:test';

import { isNonJapaneseCreditLine } from './credit-line';

// Issue #606: only high-confidence non-Japanese credit lines are suppressed.
test('recognizes Chinese lyric/composer credit lines with simplified glyphs', () => {
  for (const line of [
    '作词：周杰伦',
    '作曲：林俊杰',
    '编曲：小明',
    '作词: 陈没 / 作曲: 五月天',
    '[00:12.00] 作词：周杰伦',
    '  [作词:杰伦]',
    '（作曲：杰伦）',
  ]) {
    assert.equal(isNonJapaneseCreditLine(line), true, line);
  }
});

test('leaves Japanese, ambiguous and no-colon credit lines untouched', () => {
  for (const line of [
    '作詞：秋元康',
    '作曲：山田太郎',       // only shared glyphs — ambiguous
    '作曲：AKB48',          // same
    '作词：あい',           // kana anywhere — mixed/Japanese
    '作词 周杰伦',          // no colon
    '歌词里写着作词',       // credit word in body text
    '作词和作曲：A',        // combined, not a single leading label
    '词：周杰伦',           // label not recognized
    'Lyrics: John',         // non-CJK label
  ]) {
    assert.equal(isNonJapaneseCreditLine(line), false, line);
  }
});
