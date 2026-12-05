/**
 * The per-song terminology table (`songs.lyrics_glossary`) — parsing, state
 * classification and write validation.
 *
 * The column stores a JSON object keyed by target language:
 * `{ "zh-CN": [...], "zh-TW": [...] }`. Extraction and injection are enabled
 * for a fixed set of target languages (issue #605); a request in another
 * language never pays for an extraction or sees another language's terms. A
 * legacy flat array (the pre-#558 shape) is read as the `zh-CN` table and is
 * upgraded to the keyed shape on the next write — old simplified-Chinese terms
 * are never copied into a new language or silently discarded.
 *
 * Before this module the column had four states the UI could not tell apart
 * (NULL, 'null', '[]', a damaged blob), while the extraction pipeline treats
 * them very differently: an array is reused as a hard constraint on every later
 * translation, 'null' means "last extraction failed, retry next time", and a
 * damaged value silently degrades to "no terminology" (issue #341). The four
 * states now apply to the effective language's table; a keyed value with no
 * entry for that language is `absent` (its siblings are preserved on writes).
 * Failure markers are per language too: a keyed `null` marks a failed
 * extraction for that language without hiding its siblings.
 *
 * Zero server imports on purpose: the client renders the exact same states.
 */

/**
 * Default glossary language — the language a pre-#558 flat array was written
 * for, and the fallback for clients that have not sent a language yet.
 */
export const GLOSSARY_LANG = 'zh-CN';

/**
 * Target languages with an independent glossary (issue #605). Two Chinese
 * variants are deliberately separate: 简体 and 繁体 need different renderings
 * of the same Japanese term, and neither is copied from the other. An
 * unlisted language gets no extraction, no billing and no injected terms.
 */
export const GLOSSARY_LANGS = ['zh-CN', 'zh-TW', 'zh-HK', 'en-US'] as const;
export type GlossaryLang = (typeof GLOSSARY_LANGS)[number];

/** Normalize a target language into a glossary-enabled language, or null. */
export function glossaryLangOf(lang: string | null | undefined): GlossaryLang | null {
  const trimmed = lang?.trim();
  return GLOSSARY_LANGS.find((candidate) => candidate === trimmed) ?? null;
}

/** Is this target language enabled for independent glossary extraction? */
export function isGlossaryLang(lang: string | null | undefined): lang is GlossaryLang {
  return glossaryLangOf(lang) !== null;
}

export interface GlossaryEntry {
  original: string;
  translation: string;
  /**
   * True when a user pinned this term by hand (issue #341). A lyrics edit
   * invalidates the AUTO-extracted table (it was derived from the old text),
   * but hand-written terms are the user's own correction and must survive —
   * they are kept, auto entries are dropped.
   */
  manual?: boolean;
}

/**
 * On-disk shape: one table per target language. Unknown keys stay intact when
 * a language-specific write happens, so a future non-Chinese glossary would
 * not be destroyed just because the Chinese one was edited.
 */
export interface StoredGlossaries {
  [lang: string]: GlossaryEntry[];
}

/** Hard cap shared with `GLOSSARY_PROMPT` ("Max 20 entries"). */
export const GLOSSARY_MAX_ENTRIES = 20;
/** Per-field cap (characters, after trimming) for hand-written entries. */
export const GLOSSARY_MAX_LENGTH = 200;

/** Marker stored in the column when an extraction FAILED (retry on next run). */
export const GLOSSARY_FAILED_MARKER = 'null';

/**
 * - `absent`  — no table for the effective language: never extracted, cleared,
 *   or a keyed value holding only other languages.
 * - `failed`  — the last extraction failed; the next translation retries.
 * - `ok`      — a successful extraction, possibly with zero entries.
 * - `damaged` — unparseable / not an array or keyed object: the next
 *   translation re-extracts (and repairs the column) instead of running
 *   unconstrained forever.
 */
export type GlossaryState = 'absent' | 'failed' | 'ok' | 'damaged';

export interface ParsedGlossary {
  state: GlossaryState;
  entries: GlossaryEntry[];
}

const PARSED_ABSENT: ParsedGlossary = { state: 'absent', entries: [] };
const PARSED_FAILED: ParsedGlossary = { state: 'failed', entries: [] };
const PARSED_DAMAGED: ParsedGlossary = { state: 'damaged', entries: [] };

function isEntry(value: unknown): value is GlossaryEntry {
  return typeof value === 'object' && value !== null
    && typeof (value as GlossaryEntry).original === 'string'
    && typeof (value as GlossaryEntry).translation === 'string';
}

function isValidLang(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isGlossaryTable(value: unknown): value is GlossaryEntry[] {
  return Array.isArray(value) && value.every((item) => !item || typeof item === 'object');
}

/** Filter a stored table down to well-formed entries (legacy blobs included). */
function validEntries(value: unknown): GlossaryEntry[] {
  return Array.isArray(value) ? value.filter(isEntry) : [];
}

type RawGlossaries = Record<string, GlossaryEntry[] | null>;

/** Parse the stored value, KEEPING per-language `null` failure markers. */
function parseRawGlossaries(
  raw: string | null | undefined,
): RawGlossaries {
  if (raw === null || raw === undefined || raw.trim() === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object') return {};
  if (Array.isArray(parsed)) {
    // A legacy flat array is the only table that existed before the language
    // dimension; it was the (simplified) Chinese table.
    return isGlossaryTable(parsed) ? { [GLOSSARY_LANG]: validEntries(parsed) } : {};
  }
  const result: RawGlossaries = {};
  for (const [key, value] of Object.entries(parsed)) {
    const name = key.trim();
    if (!isValidLang(key) || !name) continue;
    if (value === null) result[name] = null;
    else if (isGlossaryTable(value)) result[name] = validEntries(value);
  }
  return result;
}

/** Parse the whole stored value into its language map (legacy array → default language). */
export function parseStoredGlossaries(raw: string | null | undefined): StoredGlossaries {
  const stored = parseRawGlossaries(raw);
  const result: StoredGlossaries = {};
  for (const [key, value] of Object.entries(stored)) {
    if (value !== null) result[key] = value;
  }
  return result;
}

/** Classify the effective (Chinese) table into one of the four states. */
export function parseLyricsGlossary(
  raw: string | null | undefined,
  lang: string = GLOSSARY_LANG,
): ParsedGlossary {
  if (raw === null || raw === undefined || raw.trim() === '') return PARSED_ABSENT;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return PARSED_DAMAGED;
  }
  if (parsed === null) return PARSED_FAILED;
  // Legacy flat array: the only table that existed before the language
  // dimension, and it was ALWAYS the simplified-Chinese table. Read it as
  // zh-CN only — never lend those terms to another language (issue #605), so a
  // zh-TW / en-US request extracts its own table instead of inheriting 简中
  // terms. The legacy table stays intact until a write upgrades it.
  if (Array.isArray(parsed)) {
    if (!isGlossaryTable(parsed)) return PARSED_DAMAGED;
    return lang === GLOSSARY_LANG ? { state: 'ok', entries: validEntries(parsed) } : PARSED_ABSENT;
  }
  if (!parsed || typeof parsed !== 'object') return PARSED_DAMAGED;
  const stored = parseRawGlossaries(raw);
  if (lang in stored) {
    const value = stored[lang];
    if (value === null) return PARSED_FAILED;
    return { state: 'ok', entries: value };
  }
  // A language-keyed object with at least one valid table (or failure marker)
  // is a real map: no entry for this language means `absent`. Anything else
  // (e.g. the legacy `{"夜":"night"}` blob) is unreadable and stays damaged.
  return Object.keys(stored).length > 0 ? PARSED_ABSENT : PARSED_DAMAGED;
}

/**
 * Whether the stored value holds anything a user would miss: real entries, or
 * an unreadable blob. The 'null' retry marker and '[]' do not count.
 */
export function hasGlossaryEntries(raw: string | null | undefined): boolean {
  if (!raw || raw.trim() === '' || raw.trim() === GLOSSARY_FAILED_MARKER) return false;
  const stored = parseRawGlossaries(raw);
  for (const value of Object.values(stored)) {
    if (value === null) continue; // a failure marker is not user data
    if (value.length > 0) return true;
  }
  // Damaged blobs are still the user's stored data — do not claim nothing
  // would be lost when a lyrics change wipes them.
  return parseLyricsGlossary(raw).state === 'damaged';
}

/**
 * Whether a lyrics change would actually DESTROY part of the stored value.
 *
 * Hand-pinned entries survive such a write (see `manualGlossaryEntries`), so a
 * table holding only pins loses nothing — it must not trigger the "derived
 * caches were reset" notice.
 */
export function hasAutoGlossaryEntries(raw: string | null | undefined): boolean {
  if (!raw || raw.trim() === '') return false;
  const stored = parseRawGlossaries(raw);
  if (Object.keys(stored).length === 0 && parseLyricsGlossary(raw).state === 'damaged') return true;
  return Object.values(stored).some(
    (entries) => entries !== null && entries.some((entry) => entry.manual !== true),
  );
}

/**
 * Manual entries of EVERY language, keyed by language. A lyrics edit drops the
 * auto half of each table but keeps the user's own corrections in all of them
 * (issue #605): the edit invalidates the source text, not the user's choices.
 */
export function manualStoredGlossaries(raw: string | null | undefined): StoredGlossaries {
  const stored = parseRawGlossaries(raw);
  const result: StoredGlossaries = {};
  for (const [lang, entries] of Object.entries(stored)) {
    if (!entries) continue;
    const manual = entries.filter((entry) => entry.manual === true);
    if (manual.length > 0) result[lang] = manual;
  }
  return result;
}

/** Serialize a whole language map, preserving sibling failure markers. */
export function serializeStoredGlossaries(stored: StoredGlossaries): string | null {
  const keys = Object.keys(stored);
  return keys.length === 0 ? null : JSON.stringify(stored);
}

/** Only the hand-written entries (what survives a lyrics change). */
export function manualGlossaryEntries(
  raw: string | null | undefined,
  lang: string = GLOSSARY_LANG,
): GlossaryEntry[] {
  return parseLyricsGlossary(raw, lang).entries.filter((entry) => entry.manual === true);
}

/**
 * Merge freshly extracted terms into the user's hand-pinned ones.
 *
 * Manual entries come first and always win: the model must learn the user's
 * correction, not overwrite it. Duplicates (same `original`) are dropped from
 * the extracted side, and the shared 20-entry cap applies to the result.
 */
export function mergeGlossaryEntries(
  manual: GlossaryEntry[],
  extracted: GlossaryEntry[],
): GlossaryEntry[] {
  const seen = new Set(manual.map((entry) => entry.original));
  const merged = [...manual];
  for (const entry of extracted) {
    if (merged.length >= GLOSSARY_MAX_ENTRIES) break;
    if (seen.has(entry.original)) continue;
    seen.add(entry.original);
    merged.push({ original: entry.original, translation: entry.translation });
  }
  return merged;
}

/**
 * Whether the stored table still needs an extraction run.
 *
 * 'absent' / 'failed' obviously do. So does a table made ONLY of hand-written
 * terms: that is the state a lyrics edit leaves behind (the auto entries were
 * invalidated, the pins were kept), and the new text deserves its own
 * extraction. A table with at least one auto entry — including the empty
 * `[]` "extracted, no terms" result — is reused as-is, which is what stops a
 * pending empty extraction from re-running on every translation.
 *
 * Cost note: a song with hand-pinned terms where the extractor genuinely finds
 * nothing stays in this state, so each later translation re-runs the (cheap,
 * bounded) extraction call once. That is preferred over the alternative — a
 * stored flag that would silently skip extraction after the lyrics changed and
 * leave the auto half of the table permanently stale.
 */
export function needsGlossaryExtraction(parsed: ParsedGlossary): boolean {
  // 'damaged' is included on purpose: an unreadable value must not pin the song
  // to "no terminology" forever, and a successful run repairs the column.
  if (parsed.state !== 'ok') return true;
  return parsed.entries.length > 0 && parsed.entries.every((entry) => entry.manual === true);
}

/**
 * Serialize one language's entries into the language-keyed column, preserving
 * the other languages that were already stored. '[]' is a real value:
 * "extracted, no terms". `null` clears ONLY this language (issue #605); a null
 * map means the column is empty. Use `writeGlossaryFailure` for the retry marker.
 */
export function serializeLyricsGlossary(
  entries: GlossaryEntry[] | null,
  raw: string | null | undefined = null,
  lang: string = GLOSSARY_LANG,
): string | null {
  const stored = parseRawGlossaries(raw);
  if (entries === null) delete stored[lang];
  else stored[lang] = entries;
  return serializeStoredGlossaries(stored as StoredGlossaries);
}

/** Persist the extraction-FAILED marker without discarding other languages. */
export function writeGlossaryFailure(
  raw: string | null | undefined,
  lang: string = GLOSSARY_LANG,
): string {
  const stored = parseRawGlossaries(raw);
  stored[lang] = null;
  const siblings = Object.entries(stored).filter(([key, value]) => key !== lang && value !== null);
  if (siblings.length === 0) {
    // No other table to keep: use the legacy marker verbatim so older readers
    // still recognize a failed extraction.
    return GLOSSARY_FAILED_MARKER;
  }
  const serialized: Record<string, GlossaryEntry[] | null> = { [lang]: null };
  for (const [key, value] of siblings) serialized[key] = value;
  return JSON.stringify(serialized);
}

/**
 * Mark which submitted entries the user actually vouched for.
 *
 * An entry is pinned (survives a later lyrics edit) when it is NEW, or when its
 * translation differs from what was stored — i.e. the user typed a correction.
 * Terms the user merely passed through unchanged keep their extracted status,
 * so a lyrics edit still invalidates them: they were derived from text that no
 * longer exists. Client-supplied `manual` flags are ignored entirely.
 */
export function applyManualPins(
  submitted: GlossaryEntry[],
  storedRaw: string | null | undefined,
  lang: string = GLOSSARY_LANG,
): GlossaryEntry[] {
  const stored = new Map(parseLyricsGlossary(storedRaw, lang).entries.map((entry) => [entry.original, entry]));
  return submitted.map((entry) => {
    const previous = stored.get(entry.original);
    const pinned = !previous || previous.manual === true || previous.translation !== entry.translation;
    return { original: entry.original, translation: entry.translation, ...(pinned ? { manual: true } : {}) };
  });
}

export type GlossaryValidation =
  | { ok: true; entries: GlossaryEntry[] }
  | { ok: false; error: 'invalid_glossary' | 'glossary_too_long' | 'glossary_entry_invalid' | 'glossary_entry_too_long' | 'glossary_duplicate' };

/**
 * Validate a client-submitted glossary (PUT /api/songs/[id]).
 *
 * Shape, entry count and per-field length are all bounded here so the column
 * can never be used to smuggle unbounded text into every future prompt.
 * Duplicate `original` values are rejected rather than silently deduped: two
 * conflicting translations for one term is exactly the state that makes the
 * injected constraint meaningless.
 */
export function validateGlossaryInput(value: unknown): GlossaryValidation {
  if (!Array.isArray(value)) return { ok: false, error: 'invalid_glossary' };
  if (value.length > GLOSSARY_MAX_ENTRIES) return { ok: false, error: 'glossary_too_long' };
  const entries: GlossaryEntry[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isEntry(item)) return { ok: false, error: 'glossary_entry_invalid' };
    const original = item.original.trim();
    const translation = item.translation.trim();
    if (!original || !translation) return { ok: false, error: 'glossary_entry_invalid' };
    if (original.length > GLOSSARY_MAX_LENGTH || translation.length > GLOSSARY_MAX_LENGTH) {
      return { ok: false, error: 'glossary_entry_too_long' };
    }
    if (seen.has(original)) return { ok: false, error: 'glossary_duplicate' };
    seen.add(original);
    // No `manual` flag here on purpose: whether an entry counts as pinned
    // depends on what is already stored (see `applyManualPins`), and a client
    // must not be able to declare its own terms immune to invalidation.
    entries.push({ original, translation });
  }
  return { ok: true, entries };
}

/**
 * Which terminology table a translate response actually used (issue #405).
 *
 * - `stored`    — the table was already in the column and reused verbatim.
 * - `extracted` — this request extracted it from the lyrics.
 * - `reused`    — a DRAFT-only request (`persist: false`) supplied the table it
 *   had cached from an earlier response in the same editing session, so no
 *   extraction ran (the column is untouched: #251 boundary).
 * - `none`      — no terminology constraint was applied (no terms, or the
 *   extraction failed — see `glossary_failed`).
 */
export type GlossarySource = 'stored' | 'extracted' | 'reused' | 'none';

/**
 * Validate a glossary a CLIENT sends back to be reused for one draft request
 * (issue #405). Same shape/count/length/duplicate rules as
 * `validateGlossaryInput`, so a round-tripped table can never carry anything
 * the stored column would reject.
 *
 * Invalid input is NOT an error: the caller falls back to extracting, exactly
 * as if the field had been omitted — a stale or hand-edited reply must never
 * break a translation run.
 */
export function parseReusedGlossary(value: unknown): GlossaryEntry[] | null {
  const validation = validateGlossaryInput(value);
  return validation.ok ? validation.entries : null;
}

/**
 * The slice of a glossary worth sending back to a client for reuse: shape
 * validation applies (nothing unvalidatable leaves the server) and a table
 * with no entries is reported as `null` — nothing to reuse, so the next request
 * has nothing to carry.
 */
export function reusableGlossary(entries: GlossaryEntry[] | null | undefined): GlossaryEntry[] | null {
  if (!entries || entries.length === 0) return null;
  const validation = validateGlossaryInput(
    entries.map((entry) => ({ original: entry.original, translation: entry.translation })),
  );
  return validation.ok ? validation.entries : null;
}
