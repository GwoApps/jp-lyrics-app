/**
 * Issue #588 — the library page must warm the offline cache from the visible
 * song range and share a single, bounded precache path with hover prefetch.
 * Source-level assertions keep the wiring in place without mounting the whole
 * data-heavy page.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('./SongLibraryPage.tsx', import.meta.url), 'utf8');

test('visible song cards are observed and precached through the shared helper', () => {
  assert.match(source, /import \{ observeVisibleSongs, precacheSongLyrics \} from '@\/lib\/song-lyrics-precache'/);
  assert.match(source, /observeVisibleSongs\(songListRef\.current,\s*precacheSongLyrics\)/);
  // Hover prefetch goes through the same one-shot helper, not a raw fetch that
  // would bypass Save-Data / offline guards and duplicate visible-range traffic.
  assert.match(source, /onPrefetch=\{\(\) => precacheSongLyrics\(song\.id\)\}/);
  assert.doesNotMatch(source, /fetch\(`\/api\/songs\/\$\{song\.id\}`\)/);
});

test('no cover work is introduced by the precache wiring', () => {
  // The only cover-related call in the page remains the existing list cache
  // warm-up; precaching sends just the song JSON request.
  // The precache feature adds no new cover-cache calls; the page's existing
  // three (list result, session-cache adoption, import result) stay untouched.
  const cacheCalls = source.match(/\bcacheSongCovers\(/g) ?? [];
  assert.equal(cacheCalls.length, 3, 'existing cover cache calls unchanged');
  // The precache helper line imports no cover module and passes no cover URL.
  const importLine = source.split('\n').find((line) => line.includes('song-lyrics-precache')) ?? '';
  assert.doesNotMatch(importLine, /cover/i);
});


test('the reader opt-out gates both visible-range and hover precache paths', () => {
  assert.match(source, /useLyricsAutoCache\(\)/);
  assert.match(source, /if \(!autoCacheLyrics\) return;/);
  assert.match(source, /onPrefetch=\{\(\) => precacheSongLyrics\(song\.id\)\}/);
  assert.match(source, /autoCacheLyrics=\{autoCacheLyrics\}/);
});


test('the first-screen hold is released only after the settings read settles', () => {
  const shell = readFileSync(new URL('../AppShell.tsx', import.meta.url), 'utf8');
  assert.match(shell, /Promise\.resolve\(fetchAndSyncSettings\(\{ setTheme, setLocale \}\)\)\s*\.finally\(unlockPrecachingForFirstScreen\)/);
  const precache = readFileSync(new URL('../../lib/song-lyrics-precache.ts', import.meta.url), 'utf8');
  assert.match(precache, /let firstScreenUnlocked = typeof window === 'undefined'/);
  assert.match(precache, /!precacheEnabled \|\| !firstScreenUnlocked/);
});
