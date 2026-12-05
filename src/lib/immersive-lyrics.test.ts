import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import {
  centeredLyricScrollTop, isLyricsView, lyricsViewUrl,
  LYRIC_FOLLOW_RESUME_MS, shouldFollowImmersiveLyrics, shouldExitImmersiveOnEscape,
  IMMERSIVE_FONT_SIZES, parseImmersiveFontStep,
} from './immersive-lyrics.ts';

const hook = readFileSync(new URL('../hooks/useImmersiveLyrics.ts', import.meta.url), 'utf8');
const page = readFileSync(new URL('../app/songs/[id]/page.tsx', import.meta.url), 'utf8');

test('lyrics view URLs retain other query parameters and hashes', () => {
  const source = 'https://example.test/songs/abc?source=list#lyrics';
  assert.equal(lyricsViewUrl(source, true), '/songs/abc?source=list&view=lyrics#lyrics');
  assert.equal(lyricsViewUrl('https://example.test/songs/abc?view=lyrics&source=list#lyrics', false), '/songs/abc?source=list#lyrics');
  assert.equal(isLyricsView('https://example.test/songs/abc?view=lyrics'), true);
  assert.equal(isLyricsView('https://example.test/songs/abc?view=other'), false);
});

test('centering uses the line and container viewport geometry', () => {
  assert.equal(centeredLyricScrollTop(250, 800, 410, 100), 310);
  assert.equal(centeredLyricScrollTop(0, 700, 350, 80), 40);
});

test('manual browsing resumes six seconds after the latest input, or immediately when cleared', () => {
  assert.equal(LYRIC_FOLLOW_RESUME_MS, 6000);
  const firstDeadline = 1000 + LYRIC_FOLLOW_RESUME_MS;
  const latestDeadline = 4000 + LYRIC_FOLLOW_RESUME_MS;
  assert.equal(shouldFollowImmersiveLyrics(firstDeadline, latestDeadline), false);
  assert.equal(shouldFollowImmersiveLyrics(latestDeadline - 1, latestDeadline), false);
  assert.equal(shouldFollowImmersiveLyrics(latestDeadline, latestDeadline), true);
  assert.equal(shouldFollowImmersiveLyrics(4000, 0), true);
});

test('shared-line landing borrows the manual deadline without the manual UI', () => {
  const pause = hook.match(/const pauseFollowingForSharedLine = useCallback\(\(\) => \{[\s\S]*?\n  \}, \[centerCurrent, resumeCenteredLine\]\);/);
  assert.ok(pause);
  assert.match(pause[0], /manualUntil\.current = performance\.now\(\) \+ LYRIC_FOLLOW_RESUME_MS/);
  assert.match(pause[0], /if \(activeRef\.current\) requestAnimationFrame\(centerCurrent\);/);
  assert.match(pause[0], /else if \(currentLine\.current >= 0\) requestAnimationFrame\(resumeCenteredLine\);/);
  assert.doesNotMatch(pause[0], /setManualBrowsing/);
  assert.match(hook, /const shouldFollow = useCallback\(\(now: number = performance\.now\(\)\) => shouldFollowImmersiveLyrics\(now, manualUntil\.current\), \[\]\)/);
  assert.match(hook, /if \(debugRef\.current \|\| !followEnabledRef\.current \|\| !shouldFollow\(\)\) return;/);
  assert.match(hook, /if \(!active \|\| !shouldFollow\(\)\) return;/);
  assert.match(page, /immersive\.pauseFollowingForSharedLine\(\);/);
  assert.match(page, /\{ active: immersiveActive, shouldFollow: shouldFollowImmersive \} = immersive/);
  assert.match(page, /syncRefs\.current\.shouldFollowLyrics = \(\) => shouldFollowRange\(\) && shouldFollowImmersive\(\);/);
});

test('stored fullscreen size is independent, bounded, and every step changes the rendered size', () => {
  for (const invalid of [null, '', ' ', '-1', '5', '20', 'NaN', '1.5', '1px']) {
    assert.equal(parseImmersiveFontStep(invalid), 2);
  }
  for (let step = 0; step < IMMERSIVE_FONT_SIZES.length; step++) {
    assert.equal(parseImmersiveFontStep(String(step)), step);
    if (step > 0) {
      assert.ok(IMMERSIVE_FONT_SIZES[step].mobile > IMMERSIVE_FONT_SIZES[step - 1].mobile);
      assert.ok(IMMERSIVE_FONT_SIZES[step].desktop > IMMERSIVE_FONT_SIZES[step - 1].desktop);
    }
  }
});

test('Escape closes the view only when no layer above it claimed the key', () => {
  assert.equal(shouldExitImmersiveOnEscape('Escape', false, false), true);
  assert.equal(shouldExitImmersiveOnEscape('Escape', true, false), false);
  assert.equal(shouldExitImmersiveOnEscape('Escape', false, true), false);
  assert.equal(shouldExitImmersiveOnEscape('Enter', false, false), false);
  assert.equal(shouldExitImmersiveOnEscape('Esc', false, false), false);
});

test('the hook owns Escape, entry focus and trigger focus restore', () => {
  // The listener lives in the active effect next to popstate/fullscreen.
  assert.match(hook, /document\.addEventListener\('keydown', onKeyDown\)/);
  assert.match(hook, /document\.removeEventListener\('keydown', onKeyDown\)/);
  assert.match(hook, /shouldExitImmersiveOnEscape\(event\.key, event\.defaultPrevented/);
  // Entry focus waits for the container to become focusable in the immersive state.
  assert.match(hook, /requestAnimationFrame\(\(\) => \{[\s\S]*?lyricsRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  // Exit focus returns to the recorded trigger on every close path.
  assert.match(hook, /target\?\.isConnected\) target\.focus\(\{ preventScroll: true \}\)/);
  assert.match(hook, /window\.history\.replaceState\(null, '', lyricsViewUrl\(window\.location\.href, false\)\);\s*handBackFocus\(\);/);
  assert.match(hook, /if \(!enabled\) \{[\s\S]*?handBackFocus\(\);/);
});

test('the page only wires the entry controls, without duplicating the behaviour', () => {
  const triggers = page.match(/ref=\{immersiveTriggerRef\}/g) ?? [];
  assert.equal(triggers.length, 2);
  assert.match(page, /useImmersiveLyrics\(lyricsRef, lineRefs, sync\.activeLine,\s*data\.debug, !!sync\.isSameSong, immersiveTriggerRef\)/);
  // The page only handles Escape for a lyric range, not for immersive mode.
  const escapeChecks = page.match(/[^\n]*'Escape'[^\n]*/g) ?? [];
  assert.equal(escapeChecks.length, 1);
  assert.match(escapeChecks[0], /!isSelecting \|\| event\.key !== 'Escape'/);
  assert.doesNotMatch(page, /immersiveTriggerRef\.current\?\.focus/);
});
