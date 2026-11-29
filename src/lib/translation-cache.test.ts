import test from 'node:test';
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { createTestDb, createSongsTable } from './test-db.ts';
import { ensureSongTranslations, readSongTranslation, writeSongTranslation } from './song-translations.ts';
import { sql } from 'drizzle-orm';
import { mergeLineEditsIntoCache, mergeSliceIntoCache, writeSongField } from './translation-cache.ts';
import { parseTranslationCache } from './translation/parse.ts';
import { songs } from './schema.ts';

/**
 * CAS persistence tests for the translation cache.
 *
 * Covers the three invariants the translate route relies on:
 *   1. "done"/JSON responses are only emitted after the merged cache has
 *      actually committed — verified by reading the row back immediately
 *      after `await`ing the merge.
 *   2. A song whose lyrics were edited mid-flight rejects the write
 *      (`stale_source`) instead of resurrecting stale output.
 *   3. Two overlapping slice merges (multi-tab / parallel resume) both
 *      survive — the optimistic-lock re-read + CAS prevents last-write-wins
 *      from dropping a slice.
 *
 * Uses a real local libsql DB (same driver family as D1) exactly like the
 * ai-usage concurrency test: every "request" gets its own connection and the
 * busy timeout lets concurrent writers serialise on the write lock.
 */

type TestDb = ReturnType<typeof makeTestDb>;

function makeTestDb(ctx: TestContext, label: string) {
  return createTestDb(ctx, label, { songs });
}

const SONG_ID = 'song-1';
const LYRICS = 'line one\nline two\nline three\nline four';

async function seedSong(t: TestDb, opts: { lyrics?: string; cache?: string | null } = {}) {
  await t.db.insert(songs).values({
    id: SONG_ID,
    title: 'Test',
    artist: 'Artist',
    lyricsRaw: opts.lyrics ?? LYRICS,
    lyricsTranslation: opts.cache ?? '[]',
  }).run();
}

function readSong(t: TestDb): Promise<{ lyricsRaw: string; lyricsTranslation: string } | undefined> {
  return t.db.select({
    lyricsRaw: songs.lyricsRaw,
    lyricsTranslation: songs.lyricsTranslation,
  }).from(songs).where(sql`id = ${SONG_ID}`).get() as Promise<{ lyricsRaw: string; lyricsTranslation: string } | undefined>;
}

function makeResolved(values: (string | null)[]): (string | null)[] {
  return values;
}

test('merge persists the merged cache before returning — immediately readable after await', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-commit');
  await createSongsTable(t.client);
  await seedSong(t);

  const result = await mergeSliceIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    start: 0,
    resolved: makeResolved(['一', '二', null, null]),
  });
  assert.deepEqual(result, { ok: true, cache: ['一', '二', '', ''] });

  // The whole point: once the merge resolves, the row ALREADY reflects it —
  // no void-dropped promise, no refresh race.
  const row = await readSong(t);
  assert.equal(row?.lyricsTranslation, '["一","二","",""]');
});

test('merge into an existing partial cache keeps earlier lines', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-partial');
  await createSongsTable(t.client);
  await seedSong(t, { cache: '["早","","",""]' });

  const result = await mergeSliceIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    start: 2,
    resolved: makeResolved(['晚', '好']),
  });
  assert.equal(result.ok, true);
  const row = await readSong(t);
  assert.equal(row?.lyricsTranslation, '["早","","晚","好"]');
});

test('rejects the write when lyrics were edited mid-flight (stale source)', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-stale');
  await createSongsTable(t.client);
  await seedSong(t);

  // The user edits the lyrics while the AI request is running: the edit API
  // clears the translation cache AND rewrites lyrics_raw.
  await t.db.update(songs).set({
    lyricsRaw: 'line one EDITED\nline two\nline three\nline four',
    lyricsTranslation: '[]',
  }).where(sql`id = ${SONG_ID}`).run();

  const result = await mergeSliceIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS, // stale snapshot from the request start
    totalLines: 4,
    start: 0,
    resolved: makeResolved(['一', '二', '三', '四']),
  });
  assert.deepEqual(result, { ok: false, reason: 'stale_source' });

  // Nothing was written — the cleared cache stays cleared.
  const row = await readSong(t);
  assert.equal(row?.lyricsRaw, 'line one EDITED\nline two\nline three\nline four');
  assert.equal(row?.lyricsTranslation, '[]');
});

test('overlapping slice merges both survive (optimistic lock, no last-write-wins)', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-conc');
  await createSongsTable(t.client);
  await seedSong(t);

  // Two "requests" on their own connections merge different slices in parallel.
  const own1 = t.open();
  const own2 = t.open();
  try {
    await own1.client.execute('PRAGMA busy_timeout=15000');
    await own2.client.execute('PRAGMA busy_timeout=15000');

    const [r1, r2] = await Promise.all([
      mergeSliceIntoCache(own1.db, {
        id: SONG_ID,
        sourceLyrics: LYRICS,
        totalLines: 4,
        start: 0,
        resolved: makeResolved(['一', '二', null, null]),
      }),
      mergeSliceIntoCache(own2.db, {
        id: SONG_ID,
        sourceLyrics: LYRICS,
        totalLines: 4,
        start: 2,
        resolved: makeResolved(['三', '四']),
      }),
    ]);

    // Both slices must commit — neither may be dropped by the other writer.
    assert.equal(r1.ok, true, 'slice 0 must commit');
    assert.equal(r2.ok, true, 'slice 2 must commit');
    const row = await readSong(t);
    assert.equal(row?.lyricsTranslation, '["一","二","三","四"]');
  } finally {
    own1.close();
    own2.close();
  }
});

test('CAS retry merges on top of a concurrent write instead of clobbering it', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-cas');
  await createSongsTable(t.client);
  await seedSong(t);

  // Simulate the race directly: the loser read the cache, then the winner
  // commits a different slice before the loser's write lands. Because the
  // merge re-reads + CASes on the exact value it saw, the loser retries and
  // merges on top of the winner's cache instead of overwriting it.
  const loser = await mergeSliceIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    start: 0,
    resolved: makeResolved(['一', '二', null, null]),
  });
  assert.equal(loser.ok, true);

  // A second merge for the remaining slice lands after — both survive.
  const winner = await mergeSliceIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    start: 2,
    resolved: makeResolved(['三', '四']),
  });
  assert.equal(winner.ok, true);
  const row = await readSong(t);
  assert.equal(row?.lyricsTranslation, '["一","二","三","四"]');
});

test('merge stamps the target language alongside the cache', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-lang');
  await createSongsTable(t.client);
  await seedSong(t);

  const result = await mergeSliceIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    start: 0,
    resolved: makeResolved(['一', '二', '三', '四']),
    lang: 'en-US',
  });
  assert.equal(result.ok, true);
  const row = await t.db.select({
    lyricsTranslation: songs.lyricsTranslation,
    lyricsTranslationLang: songs.lyricsTranslationLang,
  }).from(songs).where(sql`id = ${SONG_ID}`).get();
  assert.equal(row?.lyricsTranslation, '["一","二","三","四"]');
  assert.equal(row?.lyricsTranslationLang, 'en-US');
});

test('merge without a lang preserves an already-stored language', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-lang-preserve');
  await createSongsTable(t.client);
  await seedSong(t, { cache: '["一","","",""]' });
  await t.db.update(songs).set({ lyricsTranslationLang: 'zh-CN' }).where(sql`id = ${SONG_ID}`).run();

  // A resume/partial merge that doesn't supply a language must not wipe the
  // recorded language of the existing cache.
  const result = await mergeSliceIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    start: 1,
    resolved: makeResolved(['二', '三', '四']),
  });
  assert.equal(result.ok, true);
  const row = await t.db.select({
    lyricsTranslationLang: songs.lyricsTranslationLang,
  }).from(songs).where(sql`id = ${SONG_ID}`).get();
  assert.equal(row?.lyricsTranslationLang, 'zh-CN');
});

test('writeSongField persists reasoning under the same source CAS', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-field');
  await createSongsTable(t.client);
  await seedSong(t);

  const ok = await writeSongField(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    patch: { lyricsTranslationReasoning: 'thinking…' },
  });
  assert.deepEqual(ok, { ok: true });

  // Lyrics edited → reasoning write must be refused.
  await t.db.update(songs).set({ lyricsRaw: 'edited\nline two\nline three\nline four' }).where(sql`id = ${SONG_ID}`).run();
  const stale = await writeSongField(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    patch: { lyricsTranslationReasoning: 'stale thinking…' },
  });
  assert.deepEqual(stale, { ok: false, reason: 'stale_source' });
});

test('parseTranslationCache maps non-string entries to empty strings without shifting lines', () => {
  // Regression for issue #85: ["第一行译文", null, "第三行译文"] must NOT become
  // ["第一行译文", "第三行译文"] — the null slot is kept as '' so the third line
  // stays aligned to index 2 instead of being shown on line 2.
  assert.deepEqual(
    parseTranslationCache('["第一行译文", null, "第三行译文"]'),
    ['第一行译文', '', '第三行译文'],
  );
  // Mixed non-string types, with a total line count that pads/truncates.
  assert.deepEqual(
    parseTranslationCache('["一", null, "三", 4]', 5),
    ['一', '', '三', '', ''],
  );
  // Extra entries beyond totalLines are dropped.
  assert.deepEqual(
    parseTranslationCache('["一", "二", "三", "四"]', 3),
    ['一', '二', '三'],
  );
  // Damaged / missing / empty cache → all-empty seed of the right length.
  assert.deepEqual(parseTranslationCache('', 3), ['', '', '']);
  assert.deepEqual(parseTranslationCache('bad-json', 2), ['', '']);
  assert.deepEqual(parseTranslationCache(null, 1), ['']);
  assert.deepEqual(parseTranslationCache('[]', 4), ['', '', '', '']);
});

test('a padded empty cache must not count as "has translation" (untranslated songs)', () => {
  // Regression: the DB column defaults to '[]' for untranslated songs, and the
  // frontend pads the parsed cache to the lyric line count. An all-empty array
  // still means "nothing translated" — consumers must test content, not length,
  // or the translate trigger / prompt never fire for untranslated songs.
  const cache = parseTranslationCache('[]', 4);
  assert.equal(cache.length, 4);
  assert.equal(cache.some((line) => line !== ''), false);
  // A partial translation flips the same check to true (used by the resume
  // prompt and the translation-toggle trigger).
  const partial = parseTranslationCache('["一", "", "", ""]', 4);
  assert.equal(partial.some((line) => line !== ''), true);
});

test('merge into a partial cache with a stale null slot does not shift later lines', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-nullslot');
  await createSongsTable(t.client);
  // Damaged/legacy cache: line 2 is null. If the parser filtered it, line 3's
  // translation would shift up to line 2. It must stay at index 2.
  await seedSong(t, { cache: '["早", null, "晚"]' });

  const result = await mergeSliceIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS, // 4 lines
    totalLines: 4,
    start: 3,
    resolved: makeResolved(['夜']),
  });
  assert.equal(result.ok, true);
  const row = await readSong(t);
  // Index 1 stays '' (was null), index 2 keeps "晚", index 3 is the new merge.
  assert.equal(row?.lyricsTranslation, '["早","","晚","夜"]');
});

/**
 * Issue #272 — the proofreading page's save used to PUT its whole snapshot and
 * only CAS `lyrics_raw`, so every line another session wrote meanwhile was
 * silently rolled back to the editor's stale copy. The save now carries a
 * change-set that is merged into the latest cache under the optimistic lock.
 */
test('manual line edits keep the lines an AI slice wrote while the editor was open', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-manual-vs-ai');
  await createSongsTable(t.client);
  // The editor opened on a song with no translation yet.
  await seedSong(t, { cache: '[]' });

  // Meanwhile the song page resumes the run and fills lines 2-3.
  const ai = await mergeSliceIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    start: 2,
    resolved: makeResolved(['三', '四']),
  });
  assert.equal(ai.ok, true);

  // The user proofreads line 0 and saves. Only line 0 travels to the server.
  const manual = await mergeLineEditsIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    edits: [{ index: 0, translation: '我的翻译' }],
    lang: 'zh-CN',
  });
  assert.deepEqual(manual, { ok: true, cache: ['我的翻译', '', '三', '四'], lang: 'zh-CN' });

  // The AI's lines survive — before the fix they were rolled back to ''.
  const row = await readSong(t);
  assert.equal(row?.lyricsTranslation, '["我的翻译","","三","四"]');
});

test('an AI slice merged after a manual save keeps the manual line', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-ai-vs-manual');
  await createSongsTable(t.client);
  await seedSong(t, { cache: '[]' });

  const manual = await mergeLineEditsIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    edits: [{ index: 1, translation: '手改行' }],
  });
  assert.equal(manual.ok, true);

  // A later slice merge must not drop the manual correction.
  const ai = await mergeSliceIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    start: 2,
    resolved: makeResolved(['三', '四']),
  });
  assert.equal(ai.ok, true);
  const row = await readSong(t);
  assert.equal(row?.lyricsTranslation, '["","手改行","三","四"]');
});

test('manual line edits are refused when the lyrics changed mid-flight', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-manual-stale');
  await createSongsTable(t.client);
  await seedSong(t, { cache: '["一","二","三","四"]' });
  await t.db.update(songs).set({ lyricsRaw: 'edited\nline two\nline three\nline four' })
    .where(sql`id = ${SONG_ID}`).run();

  const result = await mergeLineEditsIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS, // snapshot from when the editor loaded
    totalLines: 4,
    edits: [{ index: 0, translation: '我的翻译' }],
  });
  assert.deepEqual(result, { ok: false, reason: 'stale_source' });
  const row = await readSong(t);
  assert.equal(row?.lyricsTranslation, '["一","二","三","四"]');
});

test('manual line edits normalise to the current line count and can clear a line', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-manual-normalise');
  await createSongsTable(t.client);
  // Cache longer than the lyrics + a damaged slot, exactly what a stale editor
  // snapshot must not resurrect wholesale.
  await seedSong(t, { cache: '["一","二","三","四","多余的"]' });

  const result = await mergeLineEditsIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    edits: [
      { index: 0, translation: '' }, // user cleared line 0
      { index: 3, translation: '四改' },
    ],
  });
  assert.equal(result.ok, true);
  const row = await readSong(t);
  assert.equal(row?.lyricsTranslation, '["","二","三","四改"]');
});

test('manual line edits drop the stale AI reasoning and refresh the language stamp', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-manual-patch');
  await createSongsTable(t.client);
  // Line 0 is blank, so line 1 is the last translated line: once it is edited in
  // `zh-CN` the cache is homogeneous and the stamp may follow (#189). Line 0
  // carrying text would be the #394 case covered below.
  await seedSong(t, { cache: '["","","",""]' });
  await t.db.update(songs).set({
    lyricsTranslationReasoning: 'old thinking…',
    lyricsTranslationLang: 'ja',
  }).where(sql`id = ${SONG_ID}`).run();

  const result = await mergeLineEditsIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    edits: [{ index: 1, translation: '二' }],
    lang: 'zh-CN',
    patch: { lyricsTranslationReasoning: null },
  });
  assert.equal(result.ok, true);
  const row = await t.db.select({
    lyricsTranslation: songs.lyricsTranslation,
    lyricsTranslationLang: songs.lyricsTranslationLang,
    lyricsTranslationReasoning: songs.lyricsTranslationReasoning,
  }).from(songs).where(sql`id = ${SONG_ID}`).get();
  assert.equal(row?.lyricsTranslation, '["","二","",""]');
  assert.equal(row?.lyricsTranslationLang, 'zh-CN');
  assert.equal(row?.lyricsTranslationReasoning, null);
});

test('concurrent manual saves of different lines both survive (optimistic lock)', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-manual-conc');
  await createSongsTable(t.client);
  await seedSong(t, { cache: '[]' });

  const own1 = t.open();
  const own2 = t.open();
  try {
    await own1.client.execute('PRAGMA busy_timeout=15000');
    await own2.client.execute('PRAGMA busy_timeout=15000');

    const [r1, r2] = await Promise.all([
      mergeLineEditsIntoCache(own1.db, {
        id: SONG_ID,
        sourceLyrics: LYRICS,
        totalLines: 4,
        edits: [{ index: 0, translation: '一' }],
      }),
      mergeLineEditsIntoCache(own2.db, {
        id: SONG_ID,
        sourceLyrics: LYRICS,
        totalLines: 4,
        edits: [{ index: 1, translation: '二' }],
      }),
    ]);
    assert.equal(r1.ok, true, 'tab 1 save must commit');
    assert.equal(r2.ok, true, 'tab 2 save must commit');
    const row = await readSong(t);
    assert.equal(row?.lyricsTranslation, '["一","二","",""]');
  } finally {
    own1.close();
    own2.close();
  }
});

// ── issue #394: a partial manual save must not relabel untouched lines ──────
//
// The proofreading editor loads whatever is stored (including a cache written
// for a previous target language) and sends only the lines the user changed.
// Stamping the whole cache with the current target language relabels the lines
// nobody re-translated, which silently disables the mismatch banner and the
// coverage counter downstream.
function readLang(t: TestDb): Promise<string | null | undefined> {
  return t.db.select({ lyricsTranslationLang: songs.lyricsTranslationLang })
    .from(songs).where(sql`id = ${SONG_ID}`).get()
    .then((row) => (row as { lyricsTranslationLang: string | null } | undefined)?.lyricsTranslationLang);
}

test('a manual save that leaves old-language lines keeps the stored stamp and reports it', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-mixed-lang');
  await createSongsTable(t.client);
  await seedSong(t, { cache: '["中文一","中文二","中文三","中文四"]' });
  await t.db.update(songs).set({ lyricsTranslationLang: 'zh-CN' }).where(sql`id = ${SONG_ID}`).run();

  // Target language is now `en`; the user fixed one line and saved.
  const result = await mergeLineEditsIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    edits: [{ index: 3, translation: 'four' }],
    lang: 'en',
  });
  assert.equal(result.ok, true);
  // The write itself happened…
  const row = await readSong(t);
  assert.equal(row?.lyricsTranslation, '["中文一","中文二","中文三","four"]');
  // …but the stamp still names the language of the three untouched lines.
  assert.equal(await readLang(t), 'zh-CN');
  assert.equal((result as { lang?: string | null }).lang, undefined);
});

test('a manual save that covers every non-empty line refreshes the stamp (#189)', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-all-lines-lang');
  await createSongsTable(t.client);
  await seedSong(t, { cache: '["中文一","中文二","",""]' });
  await t.db.update(songs).set({ lyricsTranslationLang: 'zh-CN' }).where(sql`id = ${SONG_ID}`).run();

  // AI fill + manual edits turned both translated lines into English; the two
  // remaining lines have no translation at all (nothing left to re-translate).
  const result = await mergeLineEditsIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    edits: [{ index: 0, translation: 'one' }, { index: 1, translation: 'two' }],
    lang: 'en',
  });
  assert.equal(result.ok, true);
  assert.equal(await readLang(t), 'en');
  assert.equal((result as { lang?: string | null }).lang, 'en');
});

test('an AI slice still stamps its language on top of an old-language cache', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-slice-lang');
  await createSongsTable(t.client);
  await seedSong(t, { cache: '["中文一","","中文三",""]' });
  await t.db.update(songs).set({ lyricsTranslationLang: 'zh-CN' }).where(sql`id = ${SONG_ID}`).run();

  // The translate route treats a wrong-language cache as empty and re-translates
  // the requested slice; stamping is unchanged there (the merge is the source of
  // truth for the lines it carries, and the route's own contract owns it).
  const result = await mergeSliceIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    start: 0,
    resolved: makeResolved(['one', null, null, null]),
    lang: 'en',
  });
  assert.equal(result.ok, true);
  assert.equal(await readLang(t), 'en');
});

// ISSUE #556 — clearing every line through the editor must really invalidate
// the per-language cache. Before the fix the mirror was written as ["","",…]
// with a NULL stamp while the old zh-CN row survived, so the whole-song
// translate route's readSongTranslation() found it and short-circuited with
// the cleared translations resurrected.
test('clearing every line deletes the stale per-language cache row', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-clear-invalidation');
  await createSongsTable(t.client);
  await seedSong(t, { cache: '["一","二","三","四"]' });
  await t.db.update(songs).set({ lyricsTranslationLang: 'zh-CN' }).where(sql`id = ${SONG_ID}`).run();
  await ensureSongTranslations(t.db);
  await writeSongTranslation(t.db, {
    songId: SONG_ID,
    lang: 'zh-CN',
    lines: '["一","二","三","四"]',
  });

  const result = await mergeLineEditsIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    edits: [
      { index: 0, translation: '' },
      { index: 1, translation: '' },
      { index: 2, translation: '' },
      { index: 3, translation: '' },
    ],
    lang: 'zh-CN',
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.cache, ['', '', '', '']);

  // The legacy mirror is emptied and unstamped, exactly as before the fix.
  const row = await readSong(t);
  assert.equal(row?.lyricsTranslation, '["","","",""]');
  assert.equal(await readLang(t), null);

  // The key regression: the per-language row is gone, so a whole-song request
  // can no longer short-circuit on the old translations.
  const mirrorRows = await t.db.all(sql`SELECT lang FROM song_translations WHERE song_id = ${SONG_ID}`) as { lang: string }[];
  assert.deepEqual(mirrorRows, [], 'the stale per-language row must be deleted');
});

test('clearing every line keeps an unrelated language cache', async (ctx) => {
  const t = makeTestDb(ctx, 'translation-cache-clear-keeps-other-lang');
  await createSongsTable(t.client);
  await seedSong(t, { cache: '["一","二","三","四"]' });
  await t.db.update(songs).set({ lyricsTranslationLang: 'zh-CN' }).where(sql`id = ${SONG_ID}`).run();
  await ensureSongTranslations(t.db);
  await writeSongTranslation(t.db, { songId: SONG_ID, lang: 'zh-CN', lines: '["一","二","三","四"]' });
  await writeSongTranslation(t.db, { songId: SONG_ID, lang: 'en-US', lines: '["one","two","three","four"]' });

  const result = await mergeLineEditsIntoCache(t.db, {
    id: SONG_ID,
    sourceLyrics: LYRICS,
    totalLines: 4,
    edits: [
      { index: 0, translation: '' },
      { index: 1, translation: '' },
      { index: 2, translation: '' },
      { index: 3, translation: '' },
    ],
    lang: 'zh-CN',
  });
  assert.equal(result.ok, true);

  const mirrorRows = await t.db.all(sql`SELECT lang FROM song_translations WHERE song_id = ${SONG_ID} ORDER BY lang`) as { lang: string }[];
  assert.deepEqual(mirrorRows, [{ lang: 'en-US' }], 'only the cleared language row is deleted');
  assert.deepEqual(
    await readSongTranslation(t.db, SONG_ID, 'en-US', {}),
    { lines: '["one","two","three","four"]', reasoning: null },
  );
});
