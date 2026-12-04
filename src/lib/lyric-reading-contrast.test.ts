import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const css = read('app/globals.css');
const page = read('app/songs/[id]/page.tsx');

// Issue #621: dimming non-active lines is only meaningful when a line can be
// active. These are static DOM/style contracts: visitors, unplayed songs and
// pre-roll must render at full reading contrast, while live following keeps
// highlighting the current line.
test('inactive lyric lines dim only while a current line is actually following', () => {
  assert.match(css, /\.lyric-line \{[^}]*opacity:\s*1/);
  assert.match(css, /\[data-following-line="true"\][^{}]*\.lyric-line \{[^}]*opacity:\s*0\.4/);
  // The active-line rule must have equal specificity to the dimming rule so
  // source order keeps the current line at full brightness while following.
  assert.match(css, /\.lyric-line\.lyric-line--active \{[^}]*opacity:\s*1/);
});

test('the interactive scroller marks following mode only for a current line on the same song', () => {
  assert.match(page, /const isSynced = isSameSong && activeLine >= 0;/);
  assert.match(page, /data-following-line=\{isSynced \? true : undefined\}/);
});

test('the SSR first-paint lyrics never dim, and still run through the shared .lyric-line style', () => {
  const initial = read('components/song/InitialLyrics.tsx');
  assert.match(initial, /className="lyric-line leading-\[2\.2\] sm:leading-\[2\.8\]"/);
  assert.doesNotMatch(initial, /data-following-line/);
});

test('immersive mode keeps its full-contrast override and range selection still full-opacity', () => {
  assert.match(css, /\.lyrics-immersive-active \.lyric-line \{[^}]*opacity:\s*1/);
  assert.match(css, /\.lyrics-scroll \[data-range-selected\] \.lyric-line \{ opacity: 1; \}/);
});
