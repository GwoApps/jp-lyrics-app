import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { canReuseFirstDetailLoad } from './song-detail-load.ts';

// ISSUE #649 — the first-language reproject must not re-download a response
// that already carries the effective target language.

test('an unprojected stamp matching the resolved target is reusable', () => {
  assert.equal(canReuseFirstDetailLoad({
    requestedLang: '', recordedLang: 'zh-CN', targetLang: 'zh-CN',
  }), true);
});

test('an already projected request needs no follow-up', () => {
  assert.equal(canReuseFirstDetailLoad({
    requestedLang: 'pt-BR', recordedLang: 'pt-BR', targetLang: 'pt-BR',
  }), true);
});

test('a different or unrecorded language keeps the reproject path', () => {
  assert.equal(canReuseFirstDetailLoad({
    requestedLang: '', recordedLang: 'en-US', targetLang: 'zh-CN',
  }), false);
  assert.equal(canReuseFirstDetailLoad({
    requestedLang: '', recordedLang: null, targetLang: 'zh-CN',
  }), false);
  assert.equal(canReuseFirstDetailLoad({
    requestedLang: '', recordedLang: '   ', targetLang: 'zh-CN',
  }), false);
});

test('a malformed stamp cannot prove the target language', () => {
  assert.equal(canReuseFirstDetailLoad({
    requestedLang: '', recordedLang: 'zh_CN', targetLang: 'zh_CN',
  }), false);
  assert.equal(canReuseFirstDetailLoad({
    requestedLang: '', recordedLang: 'not a lang', targetLang: 'not a lang',
  }), false);
});

test('an offline copy is never reused for the reproject decision', () => {
  assert.equal(canReuseFirstDetailLoad({
    requestedLang: '', recordedLang: 'zh-CN', targetLang: 'zh-CN', offlineCopy: true,
  }), false);
  assert.equal(canReuseFirstDetailLoad({
    requestedLang: 'zh-CN', recordedLang: 'zh-CN', targetLang: 'zh-CN', offlineCopy: true,
  }), false);
});

test('no effective target yet means the resolution still needs a reproject', () => {
  assert.equal(canReuseFirstDetailLoad({
    requestedLang: '', recordedLang: 'zh-CN', targetLang: null,
  }), false);
});

test('the reproject effect reads the mount response through the shared helper', () => {
  const source = readFileSync(new URL('../hooks/useSongData.ts', import.meta.url), 'utf8');
  assert.match(source, /from '@\/lib\/song-detail-load'/);
  assert.match(source, /canReuseFirstDetailLoad\(/);
  assert.doesNotMatch(
    source,
    /mountLangRef\.current === targetLang/,
    'the raw parameter equality check must not come back',
  );
});
