import assert from 'node:assert/strict';
import test from 'node:test';

import { parseAutoCacheLyrics } from './useLyricsAutoCache.ts';

test('lyric auto-cache defaults on and is disabled only by an explicit false', () => {
  assert.equal(parseAutoCacheLyrics(null), true, 'unset preference keeps the existing behaviour');
  assert.equal(parseAutoCacheLyrics('true'), true);
  assert.equal(parseAutoCacheLyrics('false'), false);
});
