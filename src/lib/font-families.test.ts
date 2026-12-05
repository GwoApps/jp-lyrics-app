import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ALL_FONT_FAMILIES,
  fontFamiliesForLocale,
  fontFamiliesForTags,
  googleFontsHref,
  isCompactFontPage,
  type GoogleFontFamily,
} from './font-families.ts';

function sorted(families: Iterable<GoogleFontFamily>): string[] {
  return [...families].sort();
}

test('fontFamiliesForTags maps each language to its Noto family', () => {
  assert.deepEqual(sorted(fontFamiliesForTags(['ja'])), ['jp']);
  assert.deepEqual(sorted(fontFamiliesForTags(['zh-CN'])), ['sc']);
  assert.deepEqual(sorted(fontFamiliesForTags(['zh-TW', 'zh-HK', 'yue-Hant'])), ['tc']);
  assert.deepEqual(sorted(fontFamiliesForTags(['en', 'yue-Latn'])), ['latin']);
  assert.deepEqual(sorted(fontFamiliesForTags(['pt-BR', '  ', null])), []);
});

test('fontFamiliesForTags unions all languages visible on a song page', () => {
  assert.deepEqual(sorted(fontFamiliesForTags(['ja', 'yue-Latn', 'zh-CN'])), ['jp', 'latin', 'sc']);
  assert.deepEqual(sorted(fontFamiliesForTags(['yue-Hant', 'zh-TW'])), ['tc']);
  // Latin is always loaded (UI + readings); locale adds one CJK family.
  assert.deepEqual(sorted(fontFamiliesForTags(['ja', 'en'])), ['jp', 'latin']);
});

test('fontFamiliesForLocale follows the UI locale and always keeps Latin', () => {
  assert.deepEqual(sorted(fontFamiliesForLocale('ja')), ['jp', 'latin']);
  assert.deepEqual(sorted(fontFamiliesForLocale('zh-CN')), ['latin', 'sc']);
  assert.deepEqual(sorted(fontFamiliesForLocale('zh-TW')), ['latin', 'tc']);
  assert.deepEqual(sorted(fontFamiliesForLocale('en')), ['latin']);
});

test('googleFontsHref keeps a stable order and only the requested families', () => {
  const href = googleFontsHref(new Set<GoogleFontFamily>(['sc', 'jp']));
  assert.match(href, /^https:\/\/fonts\.googleapis\.com\/css2\?/);
  assert.ok(href.indexOf('family=Inter:') < href.indexOf('family=Noto+Sans+JP:'));
  assert.ok(href.indexOf('family=Noto+Sans+JP:') < href.indexOf('family=Noto+Sans+SC:'));
  assert.ok(!href.includes('Noto+Sans+TC'));
  assert.ok(href.endsWith('&display=swap'));
  assert.equal(googleFontsHref(new Set()), '');
  assert.equal(new Set(ALL_FONT_FAMILIES).size, 4);
});

test('full variant keeps the historical weight set', () => {
  const href = googleFontsHref(new Set<GoogleFontFamily>(['latin', 'sc', 'jp', 'tc']));
  assert.match(href, /family=Inter:wght@400;500;600;700/);
  assert.match(href, /family=Noto\+Sans\+JP:wght@400;500;700/);
  assert.match(href, /family=Noto\+Sans\+SC:wght@400;500;700/);
  assert.match(href, /family=Noto\+Sans\+TC:wght@400;500;700/);
});

test('compact variant drops Inter 600/700 and SC 500 (issue #607)', () => {
  const href = googleFontsHref(new Set<GoogleFontFamily>(['latin', 'sc']), 'compact');
  assert.match(href, /family=Inter:wght@400;500/);
  assert.ok(!href.includes('Inter:wght@400;500;600'));
  assert.match(href, /family=Noto\+Sans\+SC:wght@400;700/);
  assert.ok(!href.includes('SC:wght@400;500'));
});

test('compact variant leaves JP/TC families untouched', () => {
  const href = googleFontsHref(new Set<GoogleFontFamily>(['latin', 'jp', 'tc']), 'compact');
  assert.match(href, /family=Noto\+Sans\+JP:wght@400;500;700/);
  assert.match(href, /family=Noto\+Sans\+TC:wght@400;500;700/);
});

test('only zh-CN library routes with no song tags are compact', () => {
  for (const path of ['/', '/albums', '/artists', '/artists/foo', '/collections', '/settings']) {
    assert.equal(isCompactFontPage('zh-CN', path, null), true, path);
  }
  assert.equal(isCompactFontPage('zh-CN', '/songs/abc', null), false);
  assert.equal(isCompactFontPage('zh-CN', '/', ['zh-CN']), false);
  assert.equal(isCompactFontPage('zh-TW', '/', null), false);
  assert.equal(isCompactFontPage('ja', '/', null), false);
  assert.equal(isCompactFontPage('en', '/albums', null), false);
});
