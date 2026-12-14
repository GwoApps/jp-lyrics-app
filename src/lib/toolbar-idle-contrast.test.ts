import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

// Issue #669: fading the whole desktop toolbar with opacity also faded its
// labels below the 4.5:1 text target. Keep the CSS contract here so a future
// "opacity: 0.5" cannot regress it; the contrast math lives in the cover
// control helpers and the browser check described in the issue.
const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
const media = css.slice(css.indexOf('@media (min-width: 640px) and (hover: hover)'), css.indexOf('.song-accent-button--active'));

test('desktop toolbar idle state keeps glyphs opaque and softens only the surface', () => {
  assert.ok(media.includes('.song-detail-toolbar .song-accent-button'));
  assert.ok(media.includes('.song-detail-toolbar .song-detail-font-size'));
  assert.doesNotMatch(media, /opacity:\s*0?\.\d+/);
  assert.match(media, /@layer song-toolbar-idle/);
  assert.match(media, /background-color:\s*color-mix\(in srgb, var\(--background\) 2%/);
  // Hover/focus/open feedback stays owned by the existing unlayered rules.
  assert.doesNotMatch(media, /:is\(:hover, :focus-visible/);
  assert.match(media, /@layer song-toolbar-idle \{[\s\S]*?\}\n  \}/);
});

test('reduced motion still disables the toolbar transitions', () => {
  const reduced = media.slice(media.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(reduced, /transition:\s*none/);
});
