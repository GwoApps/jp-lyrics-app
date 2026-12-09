import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createLocaleSwitcher } from './locale-switch';
import { createLocaleDictionaryCache } from './locale-dictionary-cache';
import { LOCALES, type Locale } from './locale';
import { ERROR_COPY } from './i18n-error-copy';
import type { Dictionary } from './i18n-dictionaries';

const initial = { locale: 'en' as const, dictionary: { common: { appName: 'Initial', language: 'Language' } } };
const ja = { common: { appName: '日本語' } };
const zh = { common: { appName: '中文' } };

function fixture() {
  let active: { locale: Locale; dictionary: Dictionary } = initial;
  const requests: { locale: Locale; resolve: (dict: Dictionary) => void; reject: (err: Error) => void }[] = [];
  const switcher = createLocaleSwitcher(initial,
    (locale) => new Promise((resolve, reject) => requests.push({ locale, resolve, reject })),
    (next) => { active = next; },
  );
  return { ...switcher, requests, active: () => active };
}

test('initial dictionary is already usable; a failed switch leaves it intact and can be retried', async () => {
  const f = fixture();
  assert.equal(await f.select('en'), 'applied');
  assert.equal(f.requests.length, 0);
  const failed = f.select('ja');
  assert.equal(f.active(), initial);
  f.requests[0].reject(new Error('offline'));
  assert.equal(await failed, 'unavailable');
  assert.equal(f.active(), initial);

  const retry = f.select('ja');
  f.requests[1].resolve(ja);
  assert.equal(await retry, 'applied');
  assert.deepEqual(f.active(), { locale: 'ja', dictionary: ja });
  assert.equal(await f.select('en'), 'applied');
  assert.equal(await f.select('ja'), 'applied');
  assert.equal(f.requests.length, 2, 'a loaded dictionary can be reused offline');
});

test('only the latest intent can commit, even when selecting the currently visible locale', async () => {
  const f = fixture();
  const first = f.select('ja');
  const second = f.select('zh-CN');
  f.requests[1].resolve(zh);
  assert.equal(await second, 'applied');
  f.requests[0].resolve(ja);
  assert.equal(await first, 'superseded');
  assert.deepEqual(f.active(), { locale: 'zh-CN', dictionary: zh });

  const reload = f.select('zh-TW');
  assert.equal(await f.select('zh-CN'), 'applied');
  f.requests[2].reject(new Error('offline'));
  assert.equal(await reload, 'superseded');
  assert.equal(f.active().locale, 'zh-CN');
});

test('a discarded provider cannot commit a pending locale', async () => {
  const f = fixture();
  const pending = f.select('ja');
  f.cancel();
  f.requests[0].resolve(ja);
  assert.equal(await pending, 'superseded');
  assert.equal(f.active(), initial);
});

test('a cached document can restore the preferred SSR dictionary from another document while offline', async () => {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
  const first = createLocaleDictionaryCache('revision-1', () => storage);
  first.remember(initial.locale, initial.dictionary);

  const second = createLocaleDictionaryCache('revision-1', () => storage);
  const commits: Locale[] = [];
  let downloads = 0;
  const load = (locale: Locale) => second.load(locale, async () => { downloads++; throw new Error('offline'); });
  const switcher = createLocaleSwitcher({ locale: 'ja', dictionary: ja }, load, (next) => commits.push(next.locale));
  assert.equal(await switcher.select('en'), 'applied');
  assert.deepEqual(commits, ['en']);
  assert.equal(downloads, 0);
  assert.equal(createLocaleDictionaryCache('revision-2', () => storage).read('en'), null);
  data.set([...data.keys()][0], '{broken');
  assert.equal(second.read('en'), null);
  assert.equal(createLocaleDictionaryCache('revision-1', () => { throw new Error('blocked'); }).read('en'), null);
});

test('standalone error copy matches the full dictionaries without bundling them', () => {
  for (const locale of LOCALES) {
    const { common } = JSON.parse(readFileSync(new URL(`../i18n/${locale}.json`, import.meta.url), 'utf8'));
    for (const key of ['errorTitle', 'errorBody', 'reload', 'backHome'] as const) {
      assert.equal(ERROR_COPY[locale][key], common[key]);
    }
  }
  for (const path of ['../app/global-error.tsx', 'i18n.tsx', 'i18n-dictionaries.ts']) {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\bfrom\s*['"][^'"]*\/i18n\/[^'"]*\.json/);
  }
});
