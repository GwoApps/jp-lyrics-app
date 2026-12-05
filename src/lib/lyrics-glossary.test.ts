/**
 * Terminology table states and write validation (issue #341).
 *
 * The column is injected into the system prompt of every later translation as
 * a hard constraint, so its states must be distinguishable ("never extracted",
 * "extraction failed", "no terms", "damaged") and its writes bounded.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GLOSSARY_LANG,
  GLOSSARY_LANGS,
  GLOSSARY_MAX_ENTRIES,
  GLOSSARY_MAX_LENGTH,
  applyManualPins,
  glossaryLangOf,
  hasAutoGlossaryEntries,
  hasGlossaryEntries,
  manualGlossaryEntries,
  manualStoredGlossaries,
  mergeGlossaryEntries,
  needsGlossaryExtraction,
  parseLyricsGlossary,
  parseStoredGlossaries,
  serializeLyricsGlossary,
  validateGlossaryInput,
  writeGlossaryFailure,
} from './lyrics-glossary.ts';
import { buildSongUpdateSet } from './song-update.ts';
import { hasDerivedLyricsCaches } from './lyrics-content.ts';

test('NULL, "null", "[]" and entries are four different states', () => {
  assert.equal(parseLyricsGlossary(null).state, 'absent');
  assert.equal(parseLyricsGlossary(undefined).state, 'absent');
  assert.equal(parseLyricsGlossary('').state, 'absent');
  assert.equal(parseLyricsGlossary('null').state, 'failed');

  const empty = parseLyricsGlossary('[]');
  assert.equal(empty.state, 'ok');
  assert.deepEqual(empty.entries, []);

  const full = parseLyricsGlossary(JSON.stringify([{ original: '花火', translation: '烟花' }]));
  assert.equal(full.state, 'ok');
  assert.deepEqual(full.entries, [{ original: '花火', translation: '烟花' }]);
});

test('damaged and non-array values are reported instead of silently reading as empty', () => {
  for (const raw of ['not json', '{"a":1}', '"string"', '42']) {
    assert.equal(parseLyricsGlossary(raw).state, 'damaged', raw);
  }
  // Malformed members are dropped, not fatal.
  const mixed = parseLyricsGlossary(JSON.stringify([{ original: 'A', translation: 'B' }, { original: 1 }, null]));
  assert.equal(mixed.state, 'ok');
  assert.deepEqual(mixed.entries, [{ original: 'A', translation: 'B' }]);
});

test('the failed-extraction marker does not count as data worth warning about', () => {
  assert.equal(hasGlossaryEntries(null), false);
  assert.equal(hasGlossaryEntries('[]'), false);
  assert.equal(hasGlossaryEntries('null'), false);
  assert.equal(hasGlossaryEntries(JSON.stringify([{ original: 'A', translation: 'B' }])), true);
  // Damaged data is still stored content — a lyrics change does destroy it.
  assert.equal(hasGlossaryEntries('{oops'), true);
});

test('submitted glossaries are trimmed, bounded and duplicate-checked', () => {
  // Validation trims but never sets `manual`: pinning is resolved against the
  // stored table (see applyManualPins), not trusted from the client.
  assert.deepEqual(validateGlossaryInput([{ original: '  花火 ', translation: ' 烟花 ' }]), {
    ok: true,
    entries: [{ original: '花火', translation: '烟花' }],
  });

  assert.deepEqual(validateGlossaryInput('nope'), { ok: false, error: 'invalid_glossary' });
  assert.deepEqual(
    validateGlossaryInput(Array.from({ length: GLOSSARY_MAX_ENTRIES + 1 }, (_, i) => ({ original: `t${i}`, translation: `x${i}` }))),
    { ok: false, error: 'glossary_too_long' },
  );
  assert.deepEqual(validateGlossaryInput([{ original: ' ', translation: 'x' }]), { ok: false, error: 'glossary_entry_invalid' });
  assert.deepEqual(
    validateGlossaryInput([{ original: 'a'.repeat(GLOSSARY_MAX_LENGTH + 1), translation: 'x' }]),
    { ok: false, error: 'glossary_entry_too_long' },
  );
  assert.deepEqual(
    validateGlossaryInput([{ original: '花火', translation: '烟花' }, { original: '花火', translation: '焰火' }]),
    { ok: false, error: 'glossary_duplicate' },
  );
});

test('only new or corrected terms are pinned; passing a term through is not a correction', () => {
  const stored = JSON.stringify([
    { original: '花火', translation: '烟花' },
    { original: '君', translation: '你' },
  ]);
  const pinned = applyManualPins(
    [
      { original: '花火', translation: '烟花' }, // unchanged → stays auto
      { original: '君', translation: '妳' },     // corrected → pinned
      { original: '夜', translation: '夜' },     // new → pinned
    ],
    stored,
  );
  assert.deepEqual(pinned, [
    { original: '花火', translation: '烟花' },
    { original: '君', translation: '妳', manual: true },
    { original: '夜', translation: '夜', manual: true },
  ]);

  // A client-supplied `manual` flag is not trusted.
  const forged = applyManualPins([{ original: '花火', translation: '烟花', manual: true }], stored);
  assert.deepEqual(forged, [{ original: '花火', translation: '烟花' }]);

  // An already-pinned entry stays pinned even when submitted unchanged.
  const alreadyPinned = applyManualPins(
    [{ original: '君', translation: '你' }],
    JSON.stringify([{ original: '君', translation: '你', manual: true }]),
  );
  assert.deepEqual(alreadyPinned, [{ original: '君', translation: '你', manual: true }]);
});

test('a hand-edited glossary survives a same-request lyrics edit', () => {
  const set = buildSongUpdateSet(
    { lyrics_raw: 'old', lyrics_synced: '' },
    { lyrics_raw: 'new', lyrics_glossary: [{ original: '花火', translation: '烟花', manual: true }] },
  );
  assert.equal(set.lyricsGlossary, JSON.stringify({ [GLOSSARY_LANG]: [{ original: '花火', translation: '烟花', manual: true }] }));
});

test('a lyrics edit drops auto-extracted terms but keeps hand-written ones', () => {
  const stored = JSON.stringify([
    { original: '花火', translation: '烟花' },
    { original: '君', translation: '你', manual: true },
  ]);
  const set = buildSongUpdateSet({ lyrics_raw: 'old', lyrics_synced: '', lyrics_glossary: stored }, { lyrics_raw: 'new' });
  const value = set.lyricsGlossary as { queryChunks?: unknown[] };
  assert.ok(value, 'glossary column participates in the update');
  const serialized = JSON.stringify(value.queryChunks ?? value);
  assert.match(serialized, /君/);
  assert.doesNotMatch(serialized, /花火/);
});

test('manualGlossaryEntries isolates what survives a lyrics change', () => {
  const stored = JSON.stringify([
    { original: '花火', translation: '烟花' },
    { original: '君', translation: '你', manual: true },
  ]);
  assert.deepEqual(manualGlossaryEntries(stored), [{ original: '君', translation: '你', manual: true }]);
  assert.deepEqual(manualGlossaryEntries('null'), []);
  assert.deepEqual(manualGlossaryEntries(null), []);
});

test('without a submitted glossary a lyrics edit still invalidates the derived table', () => {
  const set = buildSongUpdateSet({ lyrics_raw: 'old', lyrics_synced: '' }, { lyrics_raw: 'new' });
  assert.notEqual(typeof set.lyricsGlossary, 'string');
});

test('an explicit null glossary clears the column', () => {
  const set = buildSongUpdateSet({ lyrics_raw: 'old', lyrics_synced: '' }, { lyrics_glossary: null });
  assert.equal(set.lyricsGlossary, null);
});

test('hand-pinned terms win over a fresh extraction and the cap still holds', () => {
  const manual = [{ original: '花火', translation: '烟花', manual: true as const }];
  const merged = mergeGlossaryEntries(manual, [
    // The same term with the WRONG rendering: the pin must not be overwritten.
    { original: '花火', translation: '焰火' },
    { original: '君', translation: '你' },
  ]);
  assert.deepEqual(merged, [
    { original: '花火', translation: '烟花', manual: true },
    { original: '君', translation: '你' },
  ]);

  const many = Array.from({ length: GLOSSARY_MAX_ENTRIES + 5 }, (_, i) => ({ original: `t${i}`, translation: `x${i}` }));
  assert.equal(mergeGlossaryEntries(many.slice(0, 2), many).length, GLOSSARY_MAX_ENTRIES);
});

test('only states that genuinely need an extraction run trigger one', () => {
  const manualOnly = { state: 'ok' as const, entries: [{ original: '花火', translation: '烟花', manual: true }] };
  assert.equal(needsGlossaryExtraction({ state: 'absent', entries: [] }), true);
  assert.equal(needsGlossaryExtraction({ state: 'failed', entries: [] }), true);
  // A lyrics edit leaves exactly this state behind → the new text deserves its
  // own extraction.
  assert.equal(needsGlossaryExtraction(manualOnly), true);
  // "Extracted, no terms" is a real answer and must not re-run forever.
  assert.equal(needsGlossaryExtraction({ state: 'ok', entries: [] }), false);
  assert.equal(needsGlossaryExtraction({ state: 'ok', entries: [{ original: 'A', translation: 'B' }] }), false);
  // An unreadable value must not pin the song to "no terminology" forever.
  assert.equal(needsGlossaryExtraction({ state: 'damaged', entries: [] }), true);
});

test('a lyrics change only counts as "losing caches" when auto terms actually die', () => {
  const pinned = JSON.stringify([{ original: '花火', translation: '烟花', manual: true }]);
  const auto = JSON.stringify([{ original: '花火', translation: '烟花' }]);
  assert.equal(hasAutoGlossaryEntries(pinned), false);
  assert.equal(hasAutoGlossaryEntries(auto), true);
  assert.equal(hasAutoGlossaryEntries('[]'), false);
  assert.equal(hasAutoGlossaryEntries('null'), false);
  // Unreadable data still counts — a lyrics change does destroy it.
  assert.equal(hasAutoGlossaryEntries('{oops'), true);

  assert.equal(hasDerivedLyricsCaches({ glossary: pinned }), false);
  assert.equal(hasDerivedLyricsCaches({ glossary: auto }), true);
});

// ── Round-tripping a table back for reuse (issue #405) ──────────────
import { parseReusedGlossary, reusableGlossary } from './lyrics-glossary.ts';

const SESSION_TERMS = [
  { original: '花火', translation: '烟花' },
  { original: '東京', translation: '东京' },
];

test('a client-supplied glossary is validated with the stored-table rules', () => {
  assert.deepEqual(parseReusedGlossary(SESSION_TERMS), SESSION_TERMS);
  // Trimming and the entry cap come from the same validator.
  assert.deepEqual(
    parseReusedGlossary([{ original: '  花火 ', translation: ' 烟花  ' }]),
    [{ original: '花火', translation: '烟花' }],
  );
});

test('an invalid client-supplied glossary is treated as not provided', () => {
  // Not an error: the caller must fall back to extraction, never fail the run.
  for (const bad of [
    null,
    undefined,
    'not-an-array',
    {},
    [null],
    [{ original: '花火' }],
    [{ original: '', translation: '烟花' }],
    [{ original: '花火', translation: '' }],
    [{ original: '花火', translation: '烟花' }, { original: '花火', translation: '焰火' }],
    Array.from({ length: GLOSSARY_MAX_ENTRIES + 1 }, (_, i) => ({ original: `t${i}`, translation: `v${i}` })),
    [{ original: 'x'.repeat(GLOSSARY_MAX_LENGTH + 1), translation: 'y' }],
  ]) {
    assert.equal(parseReusedGlossary(bad), null, `should reject ${JSON.stringify(bad)}`);
  }
});

test('only a non-empty, valid table is reported back for reuse', () => {
  assert.deepEqual(reusableGlossary(SESSION_TERMS), SESSION_TERMS);
  // Nothing to reuse → null, so the next request carries no field at all.
  assert.equal(reusableGlossary(null), null);
  assert.equal(reusableGlossary([]), null);
  // Hand-pinned flags never leave the server: the reported shape is the same
  // one a client is allowed to send back.
  assert.deepEqual(
    reusableGlossary([{ original: '花火', translation: '烟花', manual: true }]),
    [{ original: '花火', translation: '烟花' }],
  );
});


// ── Language dimension (issue #558) ─────────────────────────────────

const ZH_TERMS = [{ original: '花火', translation: '烟花' }];
const EN_TERMS = [{ original: '花火', translation: 'fireworks' }];

test('a flat legacy array is read as the default Chinese table', () => {
  const raw = JSON.stringify(ZH_TERMS);
  assert.deepEqual(parseLyricsGlossary(raw).entries, ZH_TERMS);
  assert.deepEqual(parseStoredGlossaries(raw), { [GLOSSARY_LANG]: ZH_TERMS });
  // A legacy array is always the zh-CN table. Another language sees no table
  // (and extracts its own) instead of inheriting 简中 terms (issue #605).
  assert.equal(parseLyricsGlossary(raw, 'en-US').state, 'absent');
  assert.equal(parseLyricsGlossary(raw, 'zh-TW').state, 'absent');
  // A keyed value, by contrast, never leaks its entries to another language.
});

test('a language-keyed glossary only injects its own language', () => {
  const raw = JSON.stringify({ [GLOSSARY_LANG]: ZH_TERMS, 'en-US': EN_TERMS });
  assert.deepEqual(parseLyricsGlossary(raw).entries, ZH_TERMS);
  assert.deepEqual(parseLyricsGlossary(raw, 'en-US').entries, EN_TERMS);
  assert.equal(parseLyricsGlossary(raw, 'ja').state, 'absent');
  assert.equal(parseLyricsGlossary(JSON.stringify({ 'en-US': EN_TERMS })).state, 'absent');
});

test('writing one language preserves the others and upgrades legacy arrays', () => {
  assert.equal(
    serializeLyricsGlossary(ZH_TERMS),
    JSON.stringify({ [GLOSSARY_LANG]: ZH_TERMS }),
  );
  const raw = JSON.stringify({ [GLOSSARY_LANG]: ZH_TERMS, 'en-US': EN_TERMS });
  assert.deepEqual(
    JSON.parse(serializeLyricsGlossary([{ original: '東京', translation: '东京' }], raw)!),
    { [GLOSSARY_LANG]: [{ original: '東京', translation: '东京' }], 'en-US': EN_TERMS },
  );
  // Excluding a language keeps its siblings; the failed language becomes a
  // per-language `null` marker (and the legacy marker when no sibling remains).
  assert.deepEqual(JSON.parse(writeGlossaryFailure(raw)!), { 'zh-CN': null, 'en-US': EN_TERMS });
  assert.equal(writeGlossaryFailure(JSON.stringify({ [GLOSSARY_LANG]: ZH_TERMS })), 'null');
});

test('a keyed value with a damaged table is damaged only for that language', () => {
  assert.equal(parseLyricsGlossary(JSON.stringify({ [GLOSSARY_LANG]: 'null' })).state, 'damaged');
  assert.equal(parseLyricsGlossary(JSON.stringify({ [GLOSSARY_LANG]: 42 })).state, 'damaged');
  assert.equal(parseLyricsGlossary(JSON.stringify({ 'en-US': 'nope' })).state, 'damaged');
  assert.equal(parseLyricsGlossary(JSON.stringify({ '夜': 'night' })).state, 'damaged');
  assert.deepEqual(parseStoredGlossaries(JSON.stringify({ 'en-US': 'nope' })), {});
});


// ── Independent tables per target language (issue #605) ─────────────

test('the four target languages each own a glossary', () => {
  assert.deepEqual(GLOSSARY_LANGS, ['zh-CN', 'zh-TW', 'zh-HK', 'en-US']);
  for (const lang of GLOSSARY_LANGS) assert.equal(glossaryLangOf(lang), lang);
  assert.equal(glossaryLangOf(' zh-TW '), 'zh-TW');
  assert.equal(glossaryLangOf('ja'), null);
  assert.equal(glossaryLangOf(null), null);
});

test('the same source term can hold a different translation per language', () => {
  const cn = [{ original: '花火', translation: '烟花' }];
  const tw = [{ original: '花火', translation: '煙火' }];
  const hk = [{ original: '花火', translation: '煙花' }];
  const en = [{ original: '花火', translation: 'fireworks' }];
  const raw = JSON.stringify({ 'zh-CN': cn, 'zh-TW': tw, 'zh-HK': hk, 'en-US': en });
  assert.deepEqual(parseLyricsGlossary(raw, 'zh-CN').entries, cn);
  assert.deepEqual(parseLyricsGlossary(raw, 'zh-TW').entries, tw);
  assert.deepEqual(parseLyricsGlossary(raw, 'zh-HK').entries, hk);
  assert.deepEqual(parseLyricsGlossary(raw, 'en-US').entries, en);
  for (const lang of GLOSSARY_LANGS) {
    assert.equal(parseLyricsGlossary(raw, lang).state, 'ok');
  }
  // Editing one language never changes another.
  const written = JSON.parse(serializeLyricsGlossary(
    [{ original: '東京', translation: '东京' }], raw, 'zh-CN',
  )!);
  assert.deepEqual(written['zh-TW'], tw);
  assert.deepEqual(written['en-US'], en);
  assert.deepEqual(written['zh-CN'], [{ original: '東京', translation: '东京' }]);
});

test('a legacy flat array stays the zh-CN table and is not copied to another language', () => {
  const legacy = JSON.stringify([{ original: '花火', translation: '烟花' }]);
  assert.deepEqual(parseStoredGlossaries(legacy), { [GLOSSARY_LANG]: ZH_TERMS });
  // Reading zh-TW from a legacy column sees no table; it does NOT see the
  // simplified-Chinese entries, so a language switch cannot borrow them.
  assert.equal(parseLyricsGlossary(legacy, 'zh-TW').state, 'absent');
  const afterWrite = JSON.parse(serializeLyricsGlossary(EN_TERMS, legacy, 'en-US')!);
  assert.deepEqual(afterWrite, { [GLOSSARY_LANG]: ZH_TERMS, 'en-US': EN_TERMS });
});

test('failure markers and explicit clears are per language', () => {
  const raw = JSON.stringify({
    'zh-CN': [{ original: '花火', translation: '烟花' }],
    'zh-TW': [{ original: '花火', translation: '煙火' }],
    'en-US': [{ original: '花火', translation: 'fireworks' }],
  });
  const failed = writeGlossaryFailure(raw, 'zh-TW');
  assert.equal(parseLyricsGlossary(failed, 'zh-TW').state, 'failed');
  assert.equal(parseLyricsGlossary(failed, 'zh-CN').state, 'ok');
  assert.equal(parseLyricsGlossary(failed, 'en-US').state, 'ok');
  const cleared = serializeLyricsGlossary(null, failed, 'en-US');
  assert.equal(parseLyricsGlossary(cleared, 'en-US').state, 'absent');
  assert.equal(parseLyricsGlossary(cleared, 'zh-CN').state, 'ok');
  // Clearing the last table collapses to NULL.
  assert.equal(serializeLyricsGlossary(null, JSON.stringify({ 'zh-CN': ZH_TERMS }), 'zh-CN'), null);
});

test('a lyrics edit keeps hand-pinned entries of every language', () => {
  const raw = JSON.stringify({
    'zh-CN': [{ original: '花火', translation: '烟花' }, { original: '君', translation: '你', manual: true }],
    'zh-TW': [{ original: '花火', translation: '煙火', manual: true }],
    'en-US': [{ original: '君', translation: 'you', manual: true }],
  });
  assert.deepEqual(manualStoredGlossaries(raw), {
    'zh-CN': [{ original: '君', translation: '你', manual: true }],
    'zh-TW': [{ original: '花火', translation: '煙火', manual: true }],
    'en-US': [{ original: '君', translation: 'you', manual: true }],
  });
  assert.equal(hasAutoGlossaryEntries(raw), true);
  assert.equal(hasAutoGlossaryEntries(JSON.stringify({
    'zh-CN': [{ original: '君', translation: '你', manual: true }],
    'en-US': [{ original: '花火', translation: 'fireworks', manual: true }],
  })), false);
  assert.equal(hasGlossaryEntries(raw), true);
  assert.equal(hasGlossaryEntries(JSON.stringify({ 'zh-TW': null })), false);
});

test('a lyrics edit keeps manual entries in every language table', () => {
  const stored = JSON.stringify({
    'zh-CN': [{ original: '花火', translation: '烟花' }, { original: '君', translation: '你', manual: true }],
    'zh-TW': [{ original: '花火', translation: '煙火', manual: true }],
    'en-US': [{ original: '君', translation: 'you', manual: true }],
  });
  const set = buildSongUpdateSet(
    { lyrics_raw: 'old', lyrics_synced: '', lyrics_glossary: stored },
    { lyrics_raw: 'new', glossary_lang: 'zh-TW' },
  );
  const value = set.lyricsGlossary as { queryChunks?: unknown[] };
  const serialized = JSON.stringify(value.queryChunks ?? value);
  // Every language's hand-written terms survive; no auto entry does.
  assert.match(serialized, /君/);
  assert.match(serialized, /煙火/);
  assert.doesNotMatch(serialized, /花火[^\\]*烟花/); // the zh-CN auto entry
});

test('a hand edit writes only the selected language and keeps the others', () => {
  const stored = JSON.stringify({
    'zh-CN': [{ original: '花火', translation: '烟花', manual: true }],
    'zh-TW': [{ original: '花火', translation: '煙火' }],
    'en-US': [{ original: '花火', translation: 'fireworks' }],
  });
  const set = buildSongUpdateSet(
    { lyrics_raw: 'old', lyrics_synced: '', lyrics_glossary: stored },
    { glossary_lang: 'zh-TW', lyrics_glossary: [{ original: '花火', translation: '焰火' }] },
  );
  const written = JSON.parse(String(set.lyricsGlossary));
  assert.deepEqual(written['zh-CN'], [{ original: '花火', translation: '烟花', manual: true }]);
  assert.deepEqual(written['en-US'], [{ original: '花火', translation: 'fireworks' }]);
  assert.deepEqual(written['zh-TW'], [{ original: '花火', translation: '焰火' }]);
});
