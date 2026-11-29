import assert from 'node:assert/strict';
import { test } from 'node:test';
import { songFontTags } from './song-font-tags.ts';

test('songFontTags derives source and translation languages from the loaded song', () => {
  assert.deepEqual(songFontTags({ reading_scheme: 'ja-kana', lyrics_translation_lang: 'zh-CN' }), ['ja', 'zh-CN']);
  assert.deepEqual(songFontTags({ reading_scheme: 'yue-jyutping', lyrics_translation_lang: 'en' }), ['yue-Hant', 'en']);
  assert.deepEqual(songFontTags({}), ['ja', 'zh-CN']);
});

test('songFontTags never leaks malformed values into font selection', () => {
  assert.deepEqual(songFontTags({ reading_scheme: 'invalid', lyrics_translation_lang: null }), ['ja', 'zh-CN']);
  assert.deepEqual(songFontTags({ reading_scheme: 'ja-kana', lyrics_translation_lang: '  ' }), ['ja', 'zh-CN']);
});
