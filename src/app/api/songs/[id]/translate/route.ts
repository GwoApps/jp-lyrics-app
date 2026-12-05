import { NextRequest, NextResponse } from 'next/server';
import { getDB, schema } from '@/lib/db';
import { eq } from 'drizzle-orm';
import { getAuthUser } from '@/lib/auth';
import { readSongTranslation, writeSongTranslation, ensureSongTranslations } from '@/lib/song-translations';
import { extractLyricsGlossary, getTranslationConfig, streamTranslateLyricLines, translateLyricLines, TranslationError, type GlossaryEntry } from '@/lib/translation';
import { getStoredTranslationConfig, resolveTranslationConfig } from '@/lib/translation-settings';
import { getUserSettings, applyUserTargetLang } from '@/lib/user-settings';
import { computeCoverage, extractCompletedArrayItems } from '@/lib/translation-progress';
import { mergeSliceIntoCache, writeSongField } from '@/lib/translation-cache';
import { parseTranslationCache } from '@/lib/translation/parse';
import { sourceLangOf } from '@/lib/lyrics-reading';
import {
  GLOSSARY_LANG,
  glossaryLangOf,
  manualGlossaryEntries,
  mergeGlossaryEntries,
  needsGlossaryExtraction,
  parseLyricsGlossary,
  parseReusedGlossary,
  reusableGlossary,
  serializeLyricsGlossary,
  writeGlossaryFailure,
  type GlossarySource,
} from '@/lib/lyrics-glossary';

const SSE_HEADERS = {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
};
// POST /api/songs/[id]/translate — translate lyrics via the configured LLM provider and cache the result.
// Body: { force?: boolean, start?: number, count?: number, stream?: boolean, persist?: boolean,
//         glossary?: { original, translation }[] }
//   - Without `start`: translate the whole song (cache hit short-circuits unless `force`).
//   - With `start`: translate only lines [start, start + count); the result is MERGED into the
//     stored cache so partial translations survive failures (resume/continue support).
//     Combined with `force`, cache reuse inside the slice is disabled so the requested lines
//     are re-translated even when a previous translation is stored (targeted re-translate).
//   - With `stream: true`: responds text/event-stream (SSE) — `stage` and `progress`
//     report preparation and line coverage; optional `reasoning` deltas are
//     forwarded live, then `done` carries the aligned translations array. The
//     provider's translation chunks are NOT sent as `translation` events.
//     Errors arrive as `error` events.
//   - With `persist: false`: returns the translated slice WITHOUT merging it into the stored
//     cache (and without persisting glossary/reasoning). Used by the editor's AI fill /
//     single-line re-translate so results stay inside the「草稿 + 保存/放弃」boundary — the
//     user persists the whole draft via PUT /translation on save. Defaults to `true`.
//   - `glossary`: a terminology table the client is handing back for REUSE (issue #405). It
//     is validated with the same rules as a stored one; a valid table short-circuits glossary
//     extraction for this request, an invalid one is ignored (falls back to extraction) —
//     the request never fails on it. Comes from the `glossary` field of an earlier response.
// Response (stream `done` and non-stream JSON alike): { start, count, translations, lang,
//   glossary, glossary_source, glossary_failed } — `glossary` is the table this run used
//   (null when there was none) so the client can hand it back on the next request, and
//   `glossary_source` says where it came from ('stored' | 'extracted' | 'reused' | 'none').
//
// Optimization: repeated lines (choruses) are translated once per distinct
// content — copies reuse the first occurrence's translation from the cache
// or from within the same batch. A terminology glossary extracted from the
// full song is attached to the prompt for consistent proper-noun rendering.
//
// Persistence consistency (see lib/translation-cache.ts):
//   - Every `done`/JSON response is emitted ONLY after the merged cache has
//     been awaited and committed — no void-dropped write promise.
//   - Every write is compare-and-set on `lyrics_raw` from the request start,
//     so a song edited mid-flight is never overwritten with stale output
//     (`stale_annotation_source` instead).
//   - Concurrent slice merges re-read + CAS under an optimistic lock, so two
//     overlapping requests never last-write-wins each other's lines.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const db = getDB();
  const { id } = await params;

  const user = await getAuthUser(request);
  if (!user) {
    return NextResponse.json({ error: 'login_required' }, { status: 401 });
  }

  let body: {
    force?: boolean; start?: number; count?: number; stream?: boolean; persist?: boolean;
    glossary?: unknown;
  } = {};
  try {
    body = await request.json();
  } catch { /* empty body is fine */ }

  const existing = await db.select({
    id: schema.songs.id,
    createdBy: schema.songs.createdBy,
    title: schema.songs.title,
    artist: schema.songs.artist,
    lyricsRaw: schema.songs.lyricsRaw,
    lyricsTranslation: schema.songs.lyricsTranslation,
    lyricsTranslationLang: schema.songs.lyricsTranslationLang,
    lyricsTranslationReasoning: schema.songs.lyricsTranslationReasoning,
    lyricsGlossary: schema.songs.lyricsGlossary,
    readingScheme: schema.songs.readingScheme,
  }).from(schema.songs).where(eq(schema.songs.id, id)).get();
  if (!existing) {
    return NextResponse.json({ error: 'song_not_found' }, { status: 404 });
  }
  if (!user.isAdmin && existing.createdBy !== user.id) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }

  // Effective config: admin-stored DB settings override environment variables.
  const stored = await getStoredTranslationConfig(db);
  const config = resolveTranslationConfig(stored, getTranslationConfig());
  if (!config) {
    return NextResponse.json({ error: 'translation_not_configured' }, { status: 503 });
  }

  // Per-user target-language override wins over the admin/global config.
  const userSettings = await getUserSettings(user.id);
  config.targetLang = applyUserTargetLang(config, userSettings);

  const lines: string[] = existing.lyricsRaw.split('\n');
  if (!lines.some((line) => line.trim())) {
    return NextResponse.json({ error: 'empty_lyrics' }, { status: 400 });
  }

  // ISSUE #485: every language owns a cache row. Switching the target language
  // now reads the cache that belongs to THAT language instead of discarding the
  // whole-song translation. The legacy columns stay as the compatibility view
  // for the current effective language; readSongTranslation() falls back to
  // them for rows written before the new table existed.
  await ensureSongTranslations(db);
  const perLang = await readSongTranslation(db, id, config.targetLang, {
    lyrics_translation: existing.lyricsTranslation,
    lyrics_translation_lang: existing.lyricsTranslationLang,
    lyrics_translation_reasoning: existing.lyricsTranslationReasoning,
  });
  const effectiveCache = perLang?.lines ?? (existing.lyricsTranslationLang === config.targetLang ? existing.lyricsTranslation : null);
  // The cache was generated in the target language iff its row is keyed by that
  // language (or the legacy stamp matches). Unknown/NULL legacy data stays
  // incompatible so the first request re-translates and stamps the row.
  const cacheLangMatches = !!perLang || (existing.lyricsTranslationLang === config.targetLang && !!existing.lyricsTranslation);

  // An empty array (the default '[]' placeholder) is NOT a valid cache — it means
  // the song was never translated, so fall through to real translation.
  // A cache only short-circuits when it is COMPLETE (line count aligned, every
  // non-empty source line has a translation) AND its language matches the
  // current target language. Partial or wrong-language caches fall through so
  // the whole-song request re-translates — one request, full-lyrics context.
  const start = Math.max(0, body.start ?? 0);
  const isSlice = body.start !== undefined;
  const force = body.force === true;
  // When `persist: false` the translated slice is returned WITHOUT being merged
  // into the stored cache (and without persisting glossary/reasoning), so the
  // editor's AI fill / single-line re-translate stays inside the draft
  // 「保存/放弃」boundary — the user persists the whole draft on save (#251).
  const persist = body.persist !== false;
  if (!isSlice && !force && cacheLangMatches && effectiveCache) {
    try {
      const cached = JSON.parse(effectiveCache!);
      if (Array.isArray(cached) && cached.length === lines.length
        && cached.every((item, i) => typeof item === 'string' && (lines[i].trim() ? item !== '' : true))) {
        if (body.stream === true) {
          const encoder = new TextEncoder();
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify({ start: 0, count: cached.length, translations: cached, cached: true, lang: config.targetLang })}\n\n`));
              controller.close();
            },
          });
          return new Response(stream, { headers: SSE_HEADERS });
        }
        return NextResponse.json({ start: 0, count: cached.length, translations: cached, cached: true, lang: config.targetLang });
      }
    } catch (error) {
      // Damaged translation cache — re-translate instead.
      console.warn(`[translate] stored translation cache unparseable for "${existing.title}" — ${error instanceof Error ? error.message : String(error)}`);
      /* fall through to re-translate */
    }
  }

  const end = body.count !== undefined && body.count > 0 ? start + body.count : undefined;
  const slice = lines.slice(start, end);
  if (slice.length === 0) {
    return NextResponse.json({ error: 'empty_lyrics' }, { status: 400 });
  }

  // Existing cache (may be partial). Parsed with index-alignment so a stale
  // null/number slot degrades to an empty string instead of shifting lines.
  // When the recorded language doesn't match the current target language, the
  // old translations are unusable (wrong language) — treat the cache as empty
  // so the whole song is re-translated into the new language (issue #93).
  const cache: string[] = cacheLangMatches && effectiveCache
    ? parseTranslationCache(effectiveCache, lines.length)
    : Array(lines.length).fill('');

  // Dedup: map each distinct non-empty line to its first occurrence (whole song),
  // so repeated lines reuse one translation instead of burning tokens per copy.
  const firstOccurrence = new Map<string, number>();
  lines.forEach((line, i) => {
    const key = line.trim();
    if (key && !firstOccurrence.has(key)) firstOccurrence.set(key, i);
  });

  const needTranslation: number[] = []; // slice-relative indices of lines to send to the model
  const resolved: (string | null)[] = Array(slice.length).fill(null);
  slice.forEach((line, i) => {
    const key = line.trim();
    if (!key) {
      resolved[i] = ''; // empty source → empty translation
      return;
    }
    const first = firstOccurrence.get(key)!;
    // `force` (whole-song or slice) disables cache reuse: the requested lines
    // are re-translated even when a previous translation is stored. The editor
    // uses slice+force for targeted re-translates of specific lines.
    const cachedTr = !force && first < cache.length ? cache[first] : '';
    if (cachedTr) {
      resolved[i] = cachedTr; // already translated (this line or its duplicate)
      return;
    }
    if (first === start + i) {
      needTranslation.push(i); // first occurrence within this batch → translate
    } else if (first >= start && first < start + slice.length) {
      // Duplicate of a line earlier in this same batch → copied after translation.
    } else if (first < start && !force && first < cache.length && cache[first] !== '') {
      resolved[i] = cache[first]; // duplicate of an earlier cached line
    } else {
      // First occurrence is outside this batch and untranslated (or force
      // disabled the cache) — translate this copy as the representative.
      needTranslation.push(i);
    }
  });

  // Only the distinct lines actually hit the model.
  const uniqueLines = needTranslation.map((i) => slice[i]);

  // Terminology: reuse a stored glossary, or extract one from the full song.
  // Extraction runs for BOTH whole-song and slice requests — a song that was
  // never fully translated (or whose glossary was cleared after an edit) must
  // still get consistent proper-noun constraints when lines are filled/re-
  // translated piecemeal (issue #146).
  //
  // Each enabled target language owns an independent glossary (issue #605).
  // A request in another language never reads, extracts, bills for or injects
  // any language's table: its prompt stays unconstrained. When the user edits
  // the settings-language glossary (unauthenticated/default zh-CN), that is
  // the one the edit page serves.
  const glossaryLang = glossaryLangOf(config.targetLang) ?? GLOSSARY_LANG;
  //
  // Stored states (issue #341, see lib/lyrics-glossary): 'ok' is reused
  // verbatim, 'absent' / 'failed' / 'damaged' fall through to extraction below,
  // and a table holding ONLY hand-pinned terms is re-extracted too — a lyrics
  // edit drops the auto entries and keeps the pins, so the new text deserves
  // its own extraction.
  const glossaryEnabled = config.targetLang.trim() === glossaryLang;
  const storedGlossary = parseLyricsGlossary(existing.lyricsGlossary, glossaryLang);
  const preservedManual = manualGlossaryEntries(existing.lyricsGlossary, glossaryLang);
  let glossary: GlossaryEntry[] | null = null;
  // Where the table this run uses came from — reported to the client (#405).
  let glossarySource: GlossarySource = 'none';
  // A table the client cached from an earlier response and handed back (#405).
  // Validated with the stored-table rules; an invalid/stale reply is treated
  // as "not provided" and falls through to extraction — it never fails the
  // request. Only consulted when the stored column has nothing usable, so the
  // database stays authoritative for a non-draft flow.
  const reusedGlossary = glossaryEnabled ? parseReusedGlossary(body.glossary) : null;
  if (!needsGlossaryExtraction(storedGlossary)) {
    glossary = storedGlossary.entries;
    glossarySource = 'stored';
  } else if (reusedGlossary !== null) {
    // Draft-only flows (#251) must not write the column, so the table they
    // extract would otherwise be thrown away and re-extracted per request.
    // The client hands it back instead — no extraction, same terms.
    // Hand-pinned terms still win, exactly like after an extraction.
    glossary = mergeGlossaryEntries(preservedManual, reusedGlossary);
    glossarySource = 'reused';
  } else if (storedGlossary.state === 'failed') {
    console.warn(`[translate] retrying glossary extraction for "${existing.title}" (previous attempt failed)`);
  } else if (storedGlossary.state === 'damaged') {
    // Unreadable value: do not spend it on the prompt, but re-extract (the run
    // below repairs the column) instead of translating unconstrained forever.
    console.warn(`[translate] stored glossary unparseable for "${existing.title}" — re-extracting`);
  }
  // Extract (or reuse) the terminology glossary from the full song.
  // Streaming mode calls this INSIDE the SSE stream — right after emitting a
  // `stage` event — so a first translation of a long song gets immediate
  // feedback instead of a silent 0-byte stall while the glossary LLM call
  // runs (issue #172). Non-streaming mode calls it directly.
  // Returns [ok, errorCode, status]. `ok === false` means a fatal error the
  // caller must abort on: `errorCode` is the API error key and `status` the
  // HTTP status for non-streaming responses (stale source / deleted song).
  //
  // `signal` is the request's cancel signal. The SSE path passes it so a
  // cancel / page close during the preparation stage really does abort the
  // in-flight glossary call (and releases that provider quota) instead of
  // letting it run to completion for a client that is already gone — the same
  // behaviour the translation stream got in #15. The non-streaming path has no
  // request signal to forward and relies on the call's own timeout budget
  // (issue #359).
  // Whether THIS request ran without a terminology constraint because
  // extraction failed (distinct from "the song genuinely has no terms").
  // Reported to the client so the result can be read as "not terminology-
  // checked" instead of silently inheriting the same untraceable mistranslation
  // (issue #341).
  let glossaryExtractionFailed = false;
  // The table this run actually used, validated for reuse, so a client can cache
  // and hand it back (issue #405). Read AFTER the glossary is resolved (inside
  // the SSE stream for streaming requests), hence a function not a constant.
  const glossaryReport = () => ({
    glossary: reusableGlossary(glossary),
    glossary_source: glossarySource,
    glossary_lang: glossaryEnabled ? glossaryLang : null,
  });
  const ensureGlossary = async (signal?: AbortSignal): Promise<[boolean, string | null, number | null]> => {
    if (glossary !== null || !glossaryEnabled) return [true, null, null];
    const extracted = await extractLyricsGlossary(existing.title, existing.artist, lines, config, { signal });
    if (extracted !== null) {
      // Only persist a SUCCESSFUL extraction. A failure returns null and is
      // left unwritten, so the next whole-song translation retries it instead
      // of permanently pinning this song to an empty glossary.
      // CAS on the request-start lyrics so a mid-flight lyrics edit can never
      // be pinned to a glossary derived from the OLD text.
      // Hand-pinned terms always win over the freshly extracted ones: the
      // model must learn the user's correction, never overwrite it (#341).
      glossary = mergeGlossaryEntries(preservedManual, extracted);
      glossarySource = 'extracted';
      // With `persist: false` we use the freshly-extracted glossary for THIS
      // request's prompt but do NOT write it back — the caller is a draft-only
      // editor flow and must not mutate the stored glossary either (#251).
      if (persist) {
        const glossaryWrite = await writeSongField(db, {
          id,
          sourceLyrics: existing.lyricsRaw,
          patch: { lyricsGlossary: serializeLyricsGlossary(glossary, existing.lyricsGlossary, glossaryLang) },
        });
        if (!glossaryWrite.ok) {
          // Lyrics were edited while we extracted the glossary — the source the
          // user is now looking at no longer matches this request. Persisting
          // the translation would resurrect stale output; abort instead.
          const stale = glossaryWrite.reason === 'stale_source';
          return [false, stale ? 'stale_annotation_source' : 'song_not_found', stale ? 409 : 404];
        }
      }
    } else {
      // Degrade for THIS run only; extraction is retried on the next request.
      // Still observable in the logs for triage.
      console.warn(`[translate] glossary extraction failed for "${existing.title}" — retrying next time`);
      // The flag is about THIS run, so it is reported for draft-only flows too.
      glossaryExtractionFailed = true;
      if (preservedManual.length > 0) {
        // Hand-pinned terms are still valid — never throw them away because the
        // model call failed. Their presence alone keeps that state retryable
        // (`needsGlossaryExtraction`), so no failure marker is needed.
        glossary = preservedManual;
      } else if (persist) {
        // Record the failure in the column ('null' marker) so the client can
        // tell "extraction failed, this run had no terminology constraint"
        // apart from "this song genuinely has no terms" (issue #341). The same
        // lyrics CAS as a successful write applies: never stamp a failure onto
        // new lyrics. Draft-only flows (`persist: false`) leave the column be.
        const markerWrite = await writeSongField(db, {
          id,
          sourceLyrics: existing.lyricsRaw,
          patch: { lyricsGlossary: writeGlossaryFailure(existing.lyricsGlossary, glossaryLang) },
        });
        if (!markerWrite.ok) {
          console.warn('[translate] glossary failure marker not persisted (source lyrics changed mid-flight)');
        }
      }
    }
    return [true, null, null];
  };

  // Build the per-request prompt context once the glossary is resolved
  // (glossary may be filled in by ensureGlossary inside the SSE stream).
  const buildCtx = () => ({
    title: existing.title,
    artist: existing.artist,
    glossary: glossary ?? undefined,
    // Source language drives the few-shot direction and the Cantonese reading
    // rule (issue #316). It is derived from the song's reading scheme via the
    // shared scheme→source table in lib/lyrics-reading (the same signal the UI
    // uses for source-lyric lang/readings), so a NEW reading scheme only needs
    // its entry added there — this call site keeps working unchanged. Unknown /
    // NULL schemes normalize to Japanese, so those songs are unaffected.
    sourceLang: sourceLangOf(existing.readingScheme),
    // Slice requests (missing-line fill / single-line re-translate) get the
    // full song as REFERENCE CONTEXT so the model resolves Japanese omitted
    // subjects, pronouns and proper nouns from the surrounding lyrics instead
    // of guessing from an isolated line (issue #146). The model still outputs
    // exactly the requested lines (alignment preserved).
    ...(isSlice ? { fullLyrics: lines, targetIndices: needTranslation.map((i) => start + i) } : {}),
  });

  /**
   * Expand duplicates from their first occurrence's result and PERSIST the
   * merged cache (compare-and-set on the source lyrics + optimistic-lock
   * re-merge). Resolves only after the write has actually committed, so the
   * caller can safely emit `done` immediately after `await`ing it.
   */
  const expandAndMerge = async (translations: string[]): Promise<{
    finalSlice: string[];
    result: Awaited<ReturnType<typeof mergeSliceIntoCache>>;
    /** Full-song coverage (non-empty source lines with a non-empty translation) after the merge. */
    coverage: { covered: number; coverable: number };
  }> => {
    const bySliceIndex = new Map<number, string>();
    needTranslation.forEach((sliceIndex, j) => { bySliceIndex.set(sliceIndex, translations[j] ?? ''); });
    slice.forEach((line, i) => {
      if (resolved[i] !== null) return;
      const key = line.trim();
      if (!key) { resolved[i] = ''; return; }
      const first = firstOccurrence.get(key)!;
      // Prefer the batch's translation for the line's first occurrence; for a
      // line translated as a representative (its first occurrence lies outside
      // this batch — e.g. a forced re-translate) fall back to this slice
      // index's own entry before consulting the stale cache.
      const fromBatch = bySliceIndex.get(first - start) ?? bySliceIndex.get(i);
      resolved[i] = fromBatch ?? (first < cache.length ? cache[first] : '');
    });
    const finalSlice = resolved.map((v) => v ?? '');

    // With `persist: false` return the expanded slice WITHOUT touching the
    // stored cache. The editor (AI fill / single-line re-translate) keeps the
    // result in its draft and writes it via PUT /translation on save (#251).
    // Coverage is computed from the in-memory merged array (cache + slice).
    if (!persist) {
      const merged = cache.slice(0, lines.length);
      resolved.forEach((tr, i) => { if (tr !== null && start + i < merged.length) merged[start + i] = tr; });
      while (merged.length < lines.length) merged.push('');
      return {
        finalSlice,
        result: { ok: true, cache: merged },
        coverage: computeCoverage(lines, merged),
      };
    }

    const result = await mergeSliceIntoCache(db, {
      id,
      sourceLyrics: existing.lyricsRaw,
      totalLines: lines.length,
      start,
      resolved,
      // Record the target language alongside the cache so a later request can
      // tell whether the stored translations still match (issue #93).
      lang: config.targetLang,
    });
    // When the merge committed, the returned cache is the full index-aligned
    // array — derive the authoritative full-song coverage from it. On failure
    // fall back to the pre-merge estimate so callers still get a sane pair.
    const coverage = result.ok
      ? computeCoverage(lines, result.cache)
      : computeCoverage(lines, resolved.length === lines.length ? resolved.map((v) => v ?? '') : cache);
    return { finalSlice, result, coverage };
  };

  // Streaming mode: forward the provider's reasoning/translation deltas live,
  // emit live `progress` events carrying BOTH request progress (requestDone /
  // requestTotal over distinct lines) and full-song coverage (covered /
  // coverable), so the client can show a
  // per-line counter, then a final `done` event with the aligned translations
  // array. On failure, whatever complete lines arrived before the error are
  // merged into the stored cache (resume support) and reported in the `error`
  // event so the client can offer a "continue" button with real numbers.
  if (body.stream === true) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const send = (event: string, data: unknown) => {
          try {
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          } catch {
            // Client disconnected mid-stream (page closed) — stop sending.
          }
        };
        // Request progress counts DISTINCT lines the model still needs to
        // process (repeated choruses are deduped) — the live per-request metric.
        const requestTotal = uniqueLines.length;
        // Reasoning text streamed so far — persisted on success AND on failure
        // so the user can review what the model thought before it finished
        // (or before it errored) from the song page later.
        let reasoningBuffer = '';
        // Slice-relative indices that still need the model; entries are filled
        // in as complete lines stream in (used for partial-cache persistence).
        const pending: number[] = [...needTranslation];
        let partial: string[] = [];
        // Build the unified progress payload: request progress (requestDone /
        // requestTotal) PLUS the reliable full-song coverage (covered /
        // coverable, duplicates expanded, blank lines skipped). The client is
        // told to never guess a denominator — it consumes exactly these numbers.
        const progressPayload = (requestDone: number, coverage: { covered: number; coverable: number }) => ({
          requestDone,
          requestTotal,
          covered: coverage.covered,
          coverable: coverage.coverable,
        });
        const emitProgress = (translationText: string) => {
          // Index-aligned extraction (issue #278): the SAME array is used both
          // for the live count and for the partial lines persisted on
          // cancel/failure, so a non-string item (null / number / nested array)
          // in the streamed response can never shift the lines after it. This
          // matches parseTranslationCache's policy for stored caches — the
          // default (compressing) extraction stays the counting contract.
          const completed = extractCompletedArrayItems(translationText, { indexAligned: true });
          partial = completed.slice(0, requestTotal);
          const requestDone = partial.length;
          if (requestDone > 0) {
            // Live estimate: seed the whole-song cache with the slice-relative
            // resolved lines we know about so far, then compute coverage.
            const estimate = Array(lines.length).fill('');
            lines.forEach((ln, i) => { estimate[i] = cache[i] ?? ''; });
            pending.forEach((sliceIndex, j) => {
              if (j < partial.length && sliceIndex < estimate.length) estimate[sliceIndex] = partial[j];
            });
            send('progress', progressPayload(requestDone, computeCoverage(lines, estimate)));
          }
        };
        try {
          // Emit the preparation stage BEFORE the potentially slow glossary
          // extraction so the client gets immediate feedback instead of a
          // silent 0-byte stall. The stage is surfaced to the user as a
          // generic "preparing" notice — the glossary internals stay opaque
          // (issue #172).
          send('stage', { stage: 'glossary_extraction' });
          const [glossaryOk, glossaryCode] = await ensureGlossary(request.signal);
          if (!glossaryOk) {
            // Stale source / deleted song detected during extraction — the
            // write could not be committed, so abort the stream with the real
            // error code so the client can surface the right notice.
            send('error', { error: glossaryCode ?? 'translation_failed' });
            return;
          }
          const ctx = buildCtx();
          const translations = requestTotal > 0
            ? await streamTranslateLyricLines(uniqueLines, config, (chunk) => {
              if (chunk.type === 'translation') emitProgress(chunk.text);
              else {
                reasoningBuffer += chunk.text;
                send(chunk.type, { text: chunk.text });
              }
            }, { ctx, signal: request.signal })
            : [];
          const { finalSlice, result, coverage } = await expandAndMerge(translations);
          const requestDone = Math.min(translations.length, requestTotal);
          if (!result.ok) {
            if (result.reason === 'stale_source') {
              // Lyrics were edited while the model was running — never write
              // stale output back. Report it so the client can reload/retry.
              send('error', { error: 'stale_annotation_source', ...progressPayload(requestDone, coverage) });
            } else if (result.reason === 'contention') {
              // The optimistic-lock merge never got a clean commit (extreme
              // concurrent load). Don't claim success — surface a retryable
              // failure so the client can retry the merge.
              console.warn('[translate] cache merge lost to contention — reporting retryable failure');
              send('error', { error: 'translation_failed', ...progressPayload(requestDone, coverage) });
            } else {
              // Song deleted mid-flight.
              send('error', { error: 'song_not_found', ...progressPayload(requestDone, coverage) });
            }
            return;
          }
          // Persist the model's reasoning together with the completed
          // translation so it survives a page reload / can be re-opened later.
          // Guarded by the same source-lyrics CAS: a lyrics edit mid-flight
          // clears reasoning + translation, and this must not resurrect them.
          // With `persist: false` the draft-only editor flow does not store
          // reasoning either (#251).
          if (persist && reasoningBuffer.trim()) {
            const reasoningWrite = await writeSongField(db, {
              id,
              sourceLyrics: existing.lyricsRaw,
              patch: { lyricsTranslationReasoning: reasoningBuffer },
            });
            if (!reasoningWrite.ok) {
              // The translation cache itself is already committed (CAS-merged);
              // the reasoning write raced a lyrics edit. Report the conflict —
              // the translation is safe but stale relative to the current
              // lyrics, so the client should reload before trusting it.
              send('error', { error: 'stale_annotation_source', ...progressPayload(requestDone, coverage) });
              return;
            }
            await writeSongTranslation(db, {
              songId: id, lang: config.targetLang,
              lines: JSON.stringify(result.cache), reasoning: reasoningBuffer,
            }).catch(() => {});
          }
          send('done', { start, count: finalSlice.length, translations: finalSlice, cached: false, lang: config.targetLang, glossary_failed: glossaryExtractionFailed, ...glossaryReport(), ...progressPayload(requestDone, coverage) });
        } catch (error) {
          // Client cancelled (cancel button or closed the page): the upstream
          // fetch was aborted via request.signal, so no AI quota is wasted.
          // Everything below reuses the failure path — persist streamed
          // reasoning + completed lines, then report a consistent
          // progress/coverage payload so the
          // client can offer the resume entry with real numbers.
          const cancelled = request.signal.aborted;
          let code = cancelled ? 'translation_cancelled' : 'translation_failed';
          if (error instanceof TranslationError && !cancelled) {
            code = error.code;
            console.error(`[translate] stream failed: ${error.code} — ${error.message}`);
          } else {
            if (cancelled) console.warn('[translate] stream cancelled by client');
            else console.error('[translate] stream error:', error);
          }
          // Persist the reasoning streamed before the failure so the user can
          // see how far the model got (quota / network / output diagnostics).
          // Source-CAS guarded so a mid-flight lyrics edit can't be pinned
          // with reasoning derived from the old text.
          // With `persist: false` skip persisting reasoning (draft-only flow).
          if (persist && reasoningBuffer.trim()) {
            const reasoningWrite = await writeSongField(db, {
              id,
              sourceLyrics: existing.lyricsRaw,
              patch: { lyricsTranslationReasoning: reasoningBuffer },
            });
            if (!reasoningWrite.ok) {
              console.warn('[translate] reasoning not persisted (source lyrics changed mid-flight)');
            } else {
              await writeSongTranslation(db, {
                songId: id, lang: config.targetLang,
                lines: JSON.stringify(cache), reasoning: reasoningBuffer,
              }).catch(() => {});
            }
          }
          // Persist whatever complete lines streamed in before the failure so
          // a retry/continue skips them (partial-translation resume support).
          let partialDone = 0;
          // Full-song coverage derived from the persisted result after the
          // partial merge (fall back to the pre-merge cache when nothing was
          // persisted). This is the number the client shows — request progress
          // and coverage stay on consistent, separately-labelled scales.
          let coverage = computeCoverage(lines, cache);
          if (partial.length > 0) {
            // Map partial line translations to their slice indices (in memory).
            pending.forEach((sliceIndex, j) => {
              if (j < partial.length) resolved[sliceIndex] = partial[j];
            });
            // Duplicate copies reuse their first occurrence's translation
            // (or an earlier cached value) exactly like expandAndMerge.
            slice.forEach((line, i) => {
              if (resolved[i] !== null) return;
              const key = line.trim();
              if (!key) { resolved[i] = ''; return; }
              const first = firstOccurrence.get(key)!;
              // Same representative fallback as expandAndMerge: a line
              // translated for this batch whose first occurrence lies
              // outside it must read its own pending entry, not the cache.
              const fromPartial = pending.indexOf(first - start);
              const ownPartial = pending.indexOf(i);
              resolved[i] = fromPartial >= 0
                ? (partial[fromPartial] ?? '')
                : ownPartial >= 0
                  ? (partial[ownPartial] ?? '')
                  : (first < cache.length ? cache[first] : '');
            });
            // With `persist: false` report the partial progress/coverage from
            // the in-memory merge without writing anything to the DB (#251).
            if (!persist) {
              const merged = cache.slice(0, lines.length);
              resolved.forEach((tr, i) => { if (tr !== null && start + i < merged.length) merged[start + i] = tr; });
              while (merged.length < lines.length) merged.push('');
              partialDone = partial.length;
              coverage = computeCoverage(lines, merged);
            } else {
              try {
                const result = await mergeSliceIntoCache(db, {
                  id,
                  sourceLyrics: existing.lyricsRaw,
                  totalLines: lines.length,
                  start,
                  resolved,
                  lang: config.targetLang,
                });
                if (result.ok) {
                  partialDone = partial.length;
                  coverage = computeCoverage(lines, result.cache);
                } else if (result.reason === 'stale_source') {
                  // Lyrics were edited mid-flight — the partial lines were
                  // generated from the OLD text and must not be written.
                  console.warn('[translate] partial translation not persisted (source lyrics changed mid-flight)');
                }
              } catch (mergeError) {
                console.warn('[translate] failed to persist partial translation:', mergeError);
              }
            }
          }
          send('error', { error: code, glossary_failed: glossaryExtractionFailed, ...glossaryReport(), ...progressPayload(partialDone, coverage) });
        } finally {
          // After a client disconnect (or a normal close) the stream may
          // already be closed — closing again throws, so swallow it.
          try { controller.close(); } catch { /* already closed */ }
        }
      },
    });
    return new Response(stream, { headers: SSE_HEADERS });
  }

  // Non-streaming path. The glossary is resolved here directly (no SSE stage
  // feedback for the non-streaming caller).
  const [glossaryOk, glossaryCode, glossaryStatus] = await ensureGlossary();
  if (!glossaryOk && glossaryCode) {
    return NextResponse.json({ error: glossaryCode }, { status: glossaryStatus ?? 500 });
  }
  const ctx = buildCtx();
  let translations: string[];
  try {
    translations = uniqueLines.length > 0
      ? await translateLyricLines(uniqueLines, config, { ctx })
      : [];
  } catch (error) {
    if (error instanceof TranslationError) {
      if (error.code === 'ai_quota_exceeded') {
        // Expected daily-cap behaviour, but still observable in logs.
        console.warn(`[translate] daily AI quota exceeded — ${error.message}`);
      } else {
        console.error(`[translate] failed: ${error.code} — ${error.message}`);
      }
      return NextResponse.json(
        { error: error.code },
        { status: error.code === 'ai_quota_exceeded' ? 429 : 502 },
      );
    }
    console.error('[translate] unexpected error:', error);
    return NextResponse.json({ error: 'translation_failed' }, { status: 502 });
  }

  const { finalSlice, result } = await expandAndMerge(translations);
  if (!result.ok) {
    if (result.reason === 'stale_source') {
      // Lyrics were edited while the model ran — never return (or persist) a
      // translation derived from the old source. The client refreshes and the
      // fresh lyrics will be translated on the next request.
      return NextResponse.json({ error: 'stale_annotation_source' }, { status: 409 });
    }
    if (result.reason === 'contention') {
      // Optimistic-lock merge never got a clean commit — retryable.
      console.warn('[translate] cache merge lost to contention — reporting retryable failure');
      return NextResponse.json({ error: 'translation_failed' }, { status: 502 });
    }
    return NextResponse.json({ error: 'song_not_found' }, { status: 404 });
  }
  return NextResponse.json({
    start,
    count: finalSlice.length,
    translations: finalSlice,
    cached: false,
    lang: config.targetLang,
    glossary_failed: glossaryExtractionFailed,
    ...glossaryReport(),
  });
}
