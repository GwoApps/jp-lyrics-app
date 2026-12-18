import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import { parseAutoCacheLyrics } from './useLyricsAutoCache.ts';

test('lyric auto-cache defaults on and is disabled only by an explicit false', () => {
  assert.equal(parseAutoCacheLyrics(null), true, 'unset preference keeps the existing behaviour');
  assert.equal(parseAutoCacheLyrics('true'), true);
  assert.equal(parseAutoCacheLyrics('false'), false);
});


test('the hook listens on the shared sync event channel and gates on resolution', () => {
  const source = readFileSync(new URL('./useLyricsAutoCache.ts', import.meta.url), 'utf8');
  assert.match(source, /window\.addEventListener\('jplrc-auto-cache-lyrics-change'/);
  assert.match(source, /if \(stored !== null\) setPrecachingEnabled\(enabled\)/);
});
