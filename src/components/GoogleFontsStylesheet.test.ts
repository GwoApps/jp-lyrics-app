import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { jsx, jsxs, Fragment } from 'react/jsx-runtime';
import ts from 'typescript';
import { load } from 'cheerio';
import * as appIdentity from '../lib/app-identity.ts';
import * as fontFamilies from '../lib/font-families.ts';
import * as localeHelpers from '../lib/locale.ts';
import { APP_ICON_REVISION } from '../lib/app-icon.ts';
import { ERROR_COPY } from '../lib/i18n-error-copy.ts';
import { createLocaleDictionaryCache } from '../lib/locale-dictionary-cache.ts';
import { createLocaleSwitcher } from '../lib/locale-switch.ts';
import type { Dictionary } from '../lib/i18n-dictionaries';
import type { Locale } from '../lib/locale';

const require = createRequire(import.meta.url);
const src = new URL('../', import.meta.url);
const linkSelector = '#google-fonts-stylesheet';
const passThrough = ({ children }: { children: React.ReactNode }) => children;
const noop = () => null;

function compile(path: string) {
  const source = readFileSync(new URL(path, src), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  return new Function('exports', 'require', outputText);
}

const requestMetadataModule = compile('lib/request-metadata.ts');
const layoutModule = compile('app/layout.tsx');
const shellModule = compile('components/AppShell.tsx');
const fontsModule = compile('components/GoogleFontsStylesheet.tsx');
const i18nModule = compile('lib/i18n.tsx');

/** Exercise the mounted layout, shell and provider; only stub Next's request/router and unrelated chrome. */
async function render({
  acceptLanguage = '', cookie, pathname = '/', songTags = null, activeLocale,
}: {
  acceptLanguage?: string; cookie?: string; pathname?: string; songTags?: readonly (string | null)[] | null; activeLocale?: Locale;
} = {}) {
  const modules: Record<string, unknown> = {
    'next/headers': {
      cookies: async () => new Map(cookie ? [[localeHelpers.LOCALE_COOKIE, { value: cookie }]] : []),
      headers: async () => new Headers({ 'accept-language': acceptLanguage }),
    },
    'next/navigation': { usePathname: () => pathname },
    'next/link': { __esModule: true, default: noop },
    '@/components/navigation/ViewTransitions': { ViewTransitions: passThrough, Link: noop },
    './globals.css': {},
    './navigation/library-navigation.css': {},
    '@/lib/app-icon': { APP_ICON_REVISION },
    '@/lib/app-identity': appIdentity,
    '@/lib/locale': localeHelpers,
    '@/lib/font-families': fontFamilies,
    '@/lib/song-font-tags': { useSongFontTags: () => songTags },
    '@/lib/theme': { ThemeProvider: passThrough, useTheme: () => ({ theme: 'dark' }) },
    '@/lib/auth-session': { useAuthSession: () => ({ session: null }) },
    '@/lib/sync-settings': {},
    '@/lib/song-lyrics-precache': {},
    '@/lib/app-links': {},
    '@/lib/admin-todo-count': {},
    './locale': localeHelpers,
    './locale-switch': { createLocaleSwitcher },
    './locale-dictionary-cache': { createLocaleDictionaryCache },
    './i18n-error-copy': { ERROR_COPY },
    'lucide-react': { Moon: noop, Sun: noop, Settings: noop },
  };
  for (const component of ['LanguageSwitcher', 'AppIcon', 'AppMetadataSync', 'ServiceWorkerUpdate']) {
    modules[`@/components/${component}`] = { __esModule: true, default: noop };
  }
  const dictionaries = {
    loadDictionary: async (locale: Locale): Promise<Dictionary> => JSON.parse(readFileSync(new URL(`i18n/${locale}.json`, src), 'utf8')),
  };
  modules['./i18n-dictionaries'] = modules['@/lib/i18n-dictionaries'] = dictionaries;
  function evaluate(module: ReturnType<typeof compile>) {
    const exports: Record<string, unknown> = {};
    module(exports, (id: string) => Object.hasOwn(modules, id) ? modules[id] : require(id));
    return exports;
  }
  const i18n = evaluate(i18nModule) as typeof import('../lib/i18n');
  modules['@/lib/i18n'] = i18n;
  if (activeLocale) {
    // Replay the provider's post-switch snapshot without changing the server
    // props. The real context still has to reach the stylesheet consumer.
    const dictionary = await dictionaries.loadDictionary(activeLocale);
    modules['@/lib/i18n'] = {
      ...i18n,
      I18nProvider: (props: React.ComponentProps<typeof i18n.I18nProvider>) => React.createElement(
        i18n.I18nProvider, { ...props, initialLocale: activeLocale, initialDictionary: dictionary },
      ),
    };
  }
  // Keep the real JSX/renderer, capturing only this link's React-only key/event,
  // which are intentionally absent from the serialized SSR markup.
  type FontLinkProps = React.LinkHTMLAttributes<HTMLLinkElement>;
  const links: { key: string | null; props: FontLinkProps }[] = [];
  modules['react/jsx-runtime'] = {
    Fragment, jsxs,
    jsx(type: React.ElementType, props: FontLinkProps, key?: React.Key) {
      const element = jsx(type, props, key);
      if (type === 'link' && props.id === linkSelector.slice(1)) links.push({ key: element.key, props });
      return element;
    },
  };
  modules['@/components/GoogleFontsStylesheet'] = evaluate(fontsModule);
  delete modules['react/jsx-runtime'];
  modules['@/components/AppShell'] = evaluate(shellModule);
  modules['@/lib/request-metadata'] = evaluate(requestMetadataModule);
  const layout = evaluate(layoutModule).default as (props: { children: React.ReactNode }) => Promise<React.ReactElement>;
  const html = renderToStaticMarkup(await layout({ children: 'Page' }));
  // With scripting disabled, parse the real link inside the noscript fallback.
  const $ = load(html, { scriptingEnabled: false });
  const stylesheet = $(linkSelector);
  assert.equal(stylesheet.length, 1);
  assert.equal(links.length, 1);
  const href = stylesheet.attr('href');
  assert.ok(href);
  return { $, stylesheet, href, link: links[0] };
}

test('a fresh Japanese request renders both Japanese html.lang and the full Noto Sans JP stylesheet', async () => {
  const { $, href } = await render({ acceptLanguage: 'ja-JP,ja;q=0.9' });
  assert.equal($('html').attr('lang'), 'ja');
  assert.match(href, /family=Inter:wght@400;500;600;700/);
  assert.match(href, /family=Noto\+Sans\+JP:wght@400;500;700/);
  assert.doesNotMatch(href, /Noto\+Sans\+SC/);
});

test('the locale cookie wins over Accept-Language for the document and stylesheet', async () => {
  const { $, href } = await render({ acceptLanguage: 'ja-JP,ja;q=0.9', cookie: 'zh-TW' });
  assert.equal($('html').attr('lang'), 'zh-TW');
  assert.match(href, /family=Noto\+Sans\+TC:wght@400;500;700/);
  assert.doesNotMatch(href, /Noto\+Sans\+(?:SC|JP)/);
});

test('Simplified Chinese library routes still load compact weights; song tags add full families', async () => {
  for (const pathname of ['/', '/albums', '/artists/foo', '/collections', '/settings']) {
    const { href } = await render({ pathname });
    assert.match(href, /family=Inter:wght@400;500(&|$)/, pathname);
    assert.match(href, /family=Noto\+Sans\+SC:wght@400;700(&|$)/, pathname);
    assert.doesNotMatch(href, /Noto\+Sans\+JP/, pathname);
  }
  const full = await render({ pathname: '/songs/abc', songTags: ['ja', 'zh-TW'] });
  assert.match(full.href, /family=Inter:wght@400;500;600;700/);
  for (const family of ['JP', 'SC', 'TC']) {
    assert.match(full.href, new RegExp(`family=Noto\\+Sans\\+${family}:wght@400;500;700`));
  }
});

test('SSR remains nonblocking, repairs both load timings before hydration and retains the no-JS fallback', async () => {
  const { $, stylesheet, href } = await render({ cookie: 'ja' });
  assert.equal(stylesheet.attr('media'), 'print');
  assert.equal($('head link[rel="preconnect"][href="https://fonts.googleapis.com"]').length, 1);
  assert.equal($('head link[rel="preconnect"][href="https://fonts.gstatic.com"][crossorigin="anonymous"]').length, 1);
  assert.equal($('noscript link[rel="stylesheet"]').attr('href'), href);
  assert.equal($('noscript link[rel="stylesheet"]').attr('media'), undefined);
  const script = $('script').toArray().map((node) => $(node).html() ?? '')
    .find((text) => text.includes('google-fonts-stylesheet'));
  assert.ok(script, 'the initial document must promote the link even before React hydrates');
  for (const sheet of [null, {}]) {
    const link = Object.assign(new EventTarget(), { media: 'print', sheet });
    runInNewContext(script, { document: { getElementById: (id: string) => id === linkSelector.slice(1) ? link : null } });
    assert.equal(link.media, sheet ? 'all' : 'print');
    link.dispatchEvent(new Event('load'));
    assert.equal(link.media, 'all');
  }
});

test('a changed provider locale replaces the link even while the request locale is unchanged', async () => {
  const zh = await render();
  const ja = await render({ activeLocale: 'ja' });
  assert.equal(ja.$('html').attr('lang'), 'zh-CN', 'the server request is still zh-CN in this render');
  assert.notEqual(ja.href, zh.href);
  assert.match(ja.href, /Noto\+Sans\+JP/);
  assert.equal(zh.link.key, zh.href);
  assert.equal(ja.link.key, ja.href);
  assert.equal(ja.link.props.media, 'print');
  assert.ok(ja.link.props.onLoad, 'a React-inserted script is not a reliable way to promote new links');
  const currentTarget = { media: 'print' };
  ja.link.props.onLoad({ currentTarget } as React.SyntheticEvent<HTMLLinkElement>);
  assert.equal(currentTarget.media, 'all');
});
