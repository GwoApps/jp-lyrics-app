import test from 'node:test';
import assert from 'node:assert/strict';
import { furiganaLineEditorBase, furiganaLinesMatchSource, validateFuriganaPayload } from './furigana-validation.ts';

const valid = [
  { segments: [{ text: '香', reading: 'hoeng1' }, { text: '港', reading: 'gong2' }] },
  { segments: [] },
  { segments: [{ text: '好', reading: 'hou2' }, { text: '呀', reading: 'aa3' }] },
];

test('accepts annotations that exactly reconstruct the source lyrics', () => {
  const result = validateFuriganaPayload(valid, '香港\n\n好呀');
  assert.equal(result.ok, true);
  if (result.ok) assert.deepEqual(result.lines, valid);
});

test('rejects malformed annotation shapes', () => {
  assert.deepEqual(validateFuriganaPayload([null], 'x'), { ok: false, error: 'invalid_furigana' });
  assert.deepEqual(validateFuriganaPayload([{ segments: [{ text: 1, reading: '' }] }], '1'), { ok: false, error: 'invalid_furigana' });
  assert.deepEqual(validateFuriganaPayload('[]', ''), { ok: false, error: 'invalid_furigana' });
});

test('rejects annotations that do not reconstruct current source lyrics', () => {
  assert.deepEqual(validateFuriganaPayload(valid, '香港\n\n再見'), { ok: false, error: 'furigana_source_mismatch' });
  assert.deepEqual(validateFuriganaPayload(valid.slice(0, 2), '香港\n\n好呀'), { ok: false, error: 'furigana_source_mismatch' });
});

test('recognizes stored annotations that still match the current lyrics', () => {
  assert.equal(furiganaLinesMatchSource(valid, '香港\n\n好呀'), true);
  assert.equal(furiganaLinesMatchSource(valid, '香港\n\n再見'), false);
  assert.equal(furiganaLinesMatchSource([{ segments: [{ text: '香港', reading: 1 }] }], '香港'), false);
});

test('preserves the optional tokenizer part of speech and keeps legacy payloads unchanged', () => {
  const withPos = [{ segments: [
    { text: 'これ', reading: '' },
    { text: 'は', reading: '', pos: '助詞' },
  ] }];
  const result = validateFuriganaPayload(withPos, 'これは');
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.lines, withPos);
    // Legacy segments must not gain a `pos` key on the way through validation.
    assert.deepEqual(Object.keys(result.lines[0].segments[0]), ['text', 'reading']);
  }

  assert.deepEqual(
    validateFuriganaPayload([{ segments: [{ text: 'は', reading: '', pos: 1 }] }], 'は'),
    { ok: false, error: 'invalid_furigana' },
  );
  assert.deepEqual(
    validateFuriganaPayload([{ segments: [{ text: 'は', reading: '', pos: 'a'.repeat(65) }] }], 'は'),
    { ok: false, error: 'invalid_furigana' },
  );
});

test('single-line editing accepts an uncached rendered draft and preserves whitespace-only rows', () => {
  const source = '香港\n 　\n好呀';
  const draft = furiganaLineEditorBase('[]', source, valid);
  assert.equal(validateFuriganaPayload(draft, source).ok, true);
  assert.deepEqual(draft?.[0], valid[0]);
  assert.deepEqual(draft?.[1], { segments: [{ text: ' 　', reading: '' }] });
  assert.equal(furiganaLineEditorBase('[]', '香港\n\n再見', valid), null);
  assert.equal(furiganaLineEditorBase(JSON.stringify(valid.slice(0, 2)), '香港\n\n好呀', valid), null);
  assert.deepEqual(furiganaLineEditorBase(JSON.stringify(valid), '香港\n\n好呀', []), valid);
});

test('rejects oversized readings', () => {
  const payload = [{ segments: [{ text: '香', reading: 'a'.repeat(257) }] }];
  assert.deepEqual(validateFuriganaPayload(payload, '香'), { ok: false, error: 'invalid_furigana' });
});
