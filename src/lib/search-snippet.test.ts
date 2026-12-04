import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSearchSnippet } from './search-snippet.ts';
import { normalizeSearchText, searchTerms, type LyricSearchLine } from './search-normalize.ts';

const line = (text: string): LyricSearchLine => ({ text, folded: normalizeSearchText(text) });
const lines = (...texts: string[]): LyricSearchLine[] => texts.map(line);
const text = (snippet: { prefix: string; keyword: string; suffix: string }) =>
  snippet.prefix + '[' + snippet.keyword + ']' + snippet.suffix;

test('ISSUE #547: no lyric match means no snippet', () => {
  assert.equal(buildSearchSnippet(null, ['懒散']), null);
  assert.equal(buildSearchSnippet(lines('在这样懒散的生活里'), []), null);
  assert.equal(buildSearchSnippet(lines('在这样懒散的生活里'), ['不存在']), null);
});

test('ISSUE #547: short matching line is shown whole with the keyword highlighted', () => {
  assert.deepEqual(buildSearchSnippet(lines('在这样懒散的生活里'), ['懒散']), {
    prefix: '在这样', keyword: '懒散', suffix: '的生活里',
  });
});

test('ISSUE #547: keyword near the start gets a trailing ellipsis', () => {
  const snippet = buildSearchSnippet(lines('懒散' + '生活'.repeat(25)), ['懒散'])!;
  assert.equal(snippet.keyword, '懒散');
  assert.equal(snippet.prefix, '');
  assert.ok(snippet.suffix.endsWith('…'));
  assert.ok(!snippet.suffix.startsWith('…'));
  assert.ok(text(snippet).length <= 40);
});

test('ISSUE #547: keyword near the end gets a leading ellipsis', () => {
  const snippet = buildSearchSnippet(lines('生活'.repeat(25) + '懒散'), ['懒散'])!;
  assert.equal(snippet.keyword, '懒散');
  assert.equal(snippet.suffix, '');
  assert.ok(snippet.prefix.startsWith('…'));
  assert.ok(!snippet.prefix.endsWith('…'));
  assert.ok(text(snippet).length <= 40);
});

test('ISSUE #547: keyword in the middle keeps context on both sides with both ellipses', () => {
  const snippet = buildSearchSnippet(lines('忙碌的工作'.repeat(10) + '懒散' + '的生活'.repeat(10)), ['懒散'])!;
  assert.equal(snippet.keyword, '懒散');
  assert.ok(snippet.prefix.startsWith('…') && snippet.suffix.endsWith('…'));
  assert.ok(text(snippet).length <= 40);
});

test('ISSUE #547: the first matching line wins', () => {
  const snippet = buildSearchSnippet(lines('无关的一行', 'falling blossoms', '八月の風が吹く頃'), ['falling'])!;
  assert.deepEqual(snippet, { prefix: '', keyword: 'falling', suffix: ' blossoms' });
});

test('ISSUE #610: uppercase/stored spelling survives a lowercase query', () => {
  const snippet = buildSearchSnippet(lines('Falling Blossoms'), searchTerms('falling'))!;
  assert.deepEqual(snippet, { prefix: '', keyword: 'Falling', suffix: ' Blossoms' });
});

test('ISSUE #610: full-width query matches the ascii original', () => {
  const snippet = buildSearchSnippet(lines('Dive iN'), searchTerms('ｄｉｖｅ'))!;
  assert.deepEqual(snippet, { prefix: '', keyword: 'Dive', suffix: ' iN' });
});

test('ISSUE #610: katakana query highlights the original katakana, not folded hiragana', () => {
  const snippet = buildSearchSnippet(lines('サヨナラのキス'), searchTerms('さよなら'))!;
  assert.deepEqual(snippet, { prefix: '', keyword: 'サヨナラ', suffix: 'のキス' });
  // The romaji form of a kana line is compared through its folded romanization.
  const romaji = { text: 'サヨナラ', folded: normalizeSearchText('sayonara') };
  assert.deepEqual(buildSearchSnippet([romaji], ['sayonara']), {
    prefix: '', keyword: 'サヨナラ', suffix: '',
  });
});

test('ISSUE #610: a whitespace query is split into terms; the first match is highlighted', () => {
  const snippet = buildSearchSnippet(lines('far   away'), searchTerms('far   away'))!;
  assert.deepEqual(snippet, { prefix: '', keyword: 'far', suffix: '   away' });
});

test('ISSUE #610: multi-language lines stay separate and the matching one is shown', () => {
  const snippet = buildSearchSnippet(lines('Falling blossoms', '落下する花'), ['落下'])!;
  assert.deepEqual(snippet, { prefix: '', keyword: '落下', suffix: 'する花' });
  assert.equal(text(snippet).includes('Falling'), false, 'adjacent translations must not be merged');
});

test('ISSUE #610: a title-only hit has no lyric line and therefore no snippet', () => {
  assert.equal(buildSearchSnippet([], ['seaglass']), null);
  assert.equal(buildSearchSnippet(null, ['seaglass']), null);
});

test('ISSUE #610: multi-term matches highlight one original line, never stitch two lines', () => {
  const snippet = buildSearchSnippet(lines('Falling blossoms', ' piano'), searchTerms('falling piano'))!;
  assert.equal(snippet.keyword, 'Falling');
  assert.equal(text(snippet).includes('piano'), false, 'the other matched line must not be spliced into this snippet');
});
