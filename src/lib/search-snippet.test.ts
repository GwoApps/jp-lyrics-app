import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSearchSnippet } from './search-snippet.ts';

const text = (snippet: { prefix: string; keyword: string; suffix: string }) =>
  snippet.prefix + '[' + snippet.keyword + ']' + snippet.suffix;

test('ISSUE #547: no lyric match means no snippet', () => {
  assert.equal(buildSearchSnippet(null, ['懒散']), null);
  assert.equal(buildSearchSnippet('在这样懒散的生活里', []), null);
  assert.equal(buildSearchSnippet('在这样懒散的生活里', ['不存在']), null);
});

test('ISSUE #547: short matching line is shown whole with the keyword highlighted', () => {
  assert.deepEqual(buildSearchSnippet('在这样懒散的生活里', ['懒散']), {
    prefix: '在这样', keyword: '懒散', suffix: '的生活里',
  });
});

test('ISSUE #547: keyword near the start gets a trailing ellipsis', () => {
  const line = '懒散' + '生活'.repeat(25);
  const snippet = buildSearchSnippet(line, ['懒散'])!;
  assert.equal(snippet.keyword, '懒散');
  assert.equal(snippet.prefix, '');
  assert.ok(snippet.suffix.endsWith('…'), 'late text must be cropped with a trailing ellipsis');
  assert.ok(!snippet.suffix.startsWith('…'));
  assert.ok(text(snippet).length <= 40);
});

test('ISSUE #547: keyword near the end gets a leading ellipsis', () => {
  const line = '生活'.repeat(25) + '懒散';
  const snippet = buildSearchSnippet(line, ['懒散'])!;
  assert.equal(snippet.keyword, '懒散');
  assert.equal(snippet.suffix, '');
  assert.ok(snippet.prefix.startsWith('…'), 'early text must be cropped with a leading ellipsis');
  assert.ok(!snippet.prefix.endsWith('…'));
  assert.ok(text(snippet).length <= 40);
});

test('ISSUE #547: keyword in the middle keeps context on both sides with both ellipses', () => {
  const line = '忙碌的工作'.repeat(10) + '懒散' + '的生活'.repeat(10);
  const snippet = buildSearchSnippet(line, ['懒散'])!;
  assert.equal(snippet.keyword, '懒散');
  assert.ok(snippet.prefix.startsWith('…') && snippet.suffix.endsWith('…'));
  assert.ok(text(snippet).length <= 40);
});

test('ISSUE #547: the first matching line wins, and romaji queries fold for comparison', () => {
  const searchText = 'fallingblossoms 八月の風が吹く頃 hachigatsu-no-kaze';
  assert.deepEqual(buildSearchSnippet(searchText, ['hachigatsu']), {
    prefix: '', keyword: 'hachigatsu', suffix: '-no-kaze',
  });
  // A kana/kanji line is searchable by its romanized token.
  const searchText2 = 'サヨナラ-keyword sayonara-のキス';
  assert.deepEqual(buildSearchSnippet(searchText2, ['sayonara']), {
    prefix: '', keyword: 'sayonara', suffix: '-のキス',
  });
});
