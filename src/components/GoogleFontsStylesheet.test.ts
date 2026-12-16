/**
 * Issue #708 — the language menu switched the copy and `<html lang>` but the
 * first-screen Google Fonts sheet kept the URL the server rendered with, so a
 * zh-CN page that became Japanese never requested Noto Sans JP.
 *
 * The root layout renders this component in `<head>`, above `I18nProvider`
 * (which lives in `<body>`), so the `locale` prop alone cannot follow an
 * in-app switch: the component has to read the active locale from `useI18n()`.
 * These tests mount the real component (TSX → CommonJS) with the server
 * renderer and a stubbed `useI18n()`, which is the same value the live switch
 * re-renders with.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { load } from 'cheerio';
import { fontFamiliesForLocale, fontFamiliesForTags, googleFontsHref, isCompactFontPage } from '../lib/font-families.ts';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('./GoogleFontsStylesheet.tsx', import.meta.url), 'utf8');

/** Render the component with a given prop locale, live locale and pathname. */
function render({
  propLocale,
  liveLocale = propLocale,
  pathname = '/',
  songTags = null,
}: {
  propLocale: string;
  liveLocale?: string;
  pathname?: string;
  songTags?: readonly (string | null)[] | null;
}): string {
  const exports: { default?: (props: { locale: string }) => React.ReactNode } = {};
  const code = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  new Function('exports', 'require', code)(exports, (specifier: string) => {
    if (specifier === 'next/navigation') return { usePathname: () => pathname };
    if (specifier === '@/lib/i18n') return { useI18n: () => ({ locale: liveLocale }) };
    if (specifier === '@/lib/song-font-tags') return { useSongFontTags: () => songTags };
    if (specifier === '@/lib/font-families') {
      return { fontFamiliesForLocale, fontFamiliesForTags, googleFontsHref, isCompactFontPage };
    }
    return require(specifier);
  });
  return renderToStaticMarkup(React.createElement(exports.default!, { locale: propLocale }));
}

/** `<noscript>` holds a real `<link>`; parse with scripting off to see it. */
function parse(html: string) {
  return load(html, { scriptingEnabled: false });
}

function hrefOf(html: string): string | undefined {
  return parse(html)('#google-fonts-stylesheet').attr('href');
}

test('the sheet follows the live locale instead of the server-rendered prop (issue #708)', () => {
  // Server rendered zh-CN, the reader then picked 日本語 from the menu.
  const html = render({ propLocale: 'zh-CN', liveLocale: 'ja' });
  const href = hrefOf(html);
  assert.ok(href, 'the link must still be rendered');
  assert.match(href, /family=Inter:wght@400;500;600;700/);
  assert.match(href, /family=Noto\+Sans\+JP:wght@400;500;700/);
  assert.ok(!href.includes('Noto+Sans+SC'), 'the zh-CN family must be dropped');
  // ja is not the compact page, so the full weights apply.
  assert.ok(!href.includes('Inter:wght@400;500&'));
});

test('a switch to zh-TW loads Noto Sans TC and never the compact zh-CN weights', () => {
  const href = hrefOf(render({ propLocale: 'zh-CN', liveLocale: 'zh-TW' }))!;
  assert.match(href, /family=Noto\+Sans\+TC:wght@400;500;700/);
  assert.ok(!href.includes('Noto+Sans+SC'));
});

test('switching back from en to zh-CN on the library route loads the compact zh-CN sheet', () => {
  for (const pathname of ['/', '/albums', '/artists/foo', '/collections', '/settings']) {
    const href = hrefOf(render({ propLocale: 'en', liveLocale: 'zh-CN', pathname }))!;
    assert.match(href, /family=Inter:wght@400;500(&|$)/, pathname);
    assert.match(href, /family=Noto\+Sans\+SC:wght@400;700/, pathname);
    assert.ok(!href.includes('Noto+Sans+JP'), pathname);
  }
  // Off the library routes the full sheet comes back.
  const full = hrefOf(render({ propLocale: 'en', liveLocale: 'zh-CN', pathname: '/songs/abc' }))!;
  assert.match(full, /family=Inter:wght@400;500;600;700/);
  assert.match(full, /family=Noto\+Sans\+SC:wght@400;500;700/);
});

test('without a provider (server render) the prop locale still builds the sheet', () => {
  const href = hrefOf(render({ propLocale: 'zh-CN', liveLocale: 'zh-CN' }))!;
  assert.equal(href, googleFontsHref(fontFamiliesForLocale('zh-CN'), 'compact'));
});

test('song tags still union into the families computed from the live locale', () => {
  const tags = ['ja', 'yue-Latn'] as const;
  const href = hrefOf(render({ propLocale: 'en', liveLocale: 'zh-CN', pathname: '/songs/abc', songTags: tags }))!;
  const expected = googleFontsHref(
    new Set([...fontFamiliesForLocale('zh-CN'), ...fontFamiliesForTags(tags)]),
    'full',
  );
  assert.equal(href, expected);
  assert.match(href, /Noto\+Sans\+JP/);
  assert.match(href, /Noto\+Sans\+SC/);
});

test('a new href gets its own link and its own non-blocking promotion script', () => {
  const html = render({ propLocale: 'zh-CN', liveLocale: 'ja' });
  const $ = parse(html);
  assert.equal($('#google-fonts-stylesheet').attr('media'), 'print', 'still off the render-blocking path');
  assert.equal($('noscript link[rel="stylesheet"]').attr('href'), hrefOf(html), 'no-JS fallback matches');
  const scripts = $('script').toArray().map((node) => $(node).html() ?? '');
  assert.equal(scripts.length, 1);
  assert.match(scripts[0], /getElementById\('google-fonts-stylesheet'\)/);
  assert.match(scripts[0], /link\.media = 'all'/);
  // Keyed by href so React re-mounts both the <link> and the script when the
  // locale changes; without the key the script would not re-run for the new URL.
  assert.match(source, /<link key=\{href\}/);
  assert.match(source, /<script\s+key=\{`promote:\$\{href\}`\}/);
});
