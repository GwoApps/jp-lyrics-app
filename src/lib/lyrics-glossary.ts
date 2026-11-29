/**
 * The per-song terminology table (`songs.lyrics_glossary`) — parsing, state
 * classification and write validation.
 *
 * The column stores a JSON object keyed by target language:
 * `{ "zh-CN": [{ original, translation }] }`. Only Chinese output is supported
 * (issue #558): extraction and glossary injection run for `zh-CN` only, so a
 * glossary for another language is never injected into a prompt. A legacy flat
 * array (the pre-#558 shape) is read as the default Chinese table and is
 * upgraded to the keyed shape on the next write.
 *
 * Before this module the column had four states the UI could not tell apart
 * (NULL, 'null', '[]', a damaged blob), while the extraction pipeline treats
 * them very differently: an array is reused as a hard constraint on every later
 * translation, 'null' means "last extraction failed, retry next time", and a
 * damaged value silently degrades to "no terminology" (issue #341). The four
 * states now apply to the effective Chinese table; a keyed value with no
 * `zh-CN` entry is `absent` (its other languages are preserved on writes).
 *
 * Zero server imports on purpose: the client renders the exact same states.
 */

/** The only target language glossary extraction/injection supports (issue #558). */
export const GLOSSARY_LANG = 'zh-CN';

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

/** Parse the whole stored value into its language map (legacy array → default language). */
export function parseStoredGlossaries(
  raw: string | null | undefined,
  lang: string = GLOSSARY_LANG,
): StoredGlossaries {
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
    // dimension; it was used for whatever target language was configured.
    // Assign it to the requested language so a read on that language sees it.
    return isGlossaryTable(parsed) ? { [lang]: parsed } : {};
  }
  const result: StoredGlossaries = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (isValidLang(key) && isGlossaryTable(value)) result[key.trim()] = validEntries(value);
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
  // dimension. It is read as the requested language's table so old rows keep
  // working (see `parseStoredGlossaries` for the same rule).
  if (Array.isArray(parsed)) {
    return isGlossaryTable(parsed) ? { state: 'ok', entries: validEntries(parsed) } : PARSED_DAMAGED;
  }
  if (!parsed || typeof parsed !== 'object') return PARSED_DAMAGED;
  const record = parsed as Record<string, unknown>;
  const value = record[lang];
  if (value !== undefined) {
    return isGlossaryTable(value) ? { state: 'ok', entries: validEntries(value) } : PARSED_DAMAGED;
  }
  // A language-keyed object with at least one valid table is a real map: no
  // entry for this language means `absent`. Anything else (e.g. the legacy
  // `{"夜":"night"}` blob) is unreadable and stays `damaged`.
  const anyTable = Object.values(record).some((v) => isGlossaryTable(v));
  return anyTable ? PARSED_ABSENT : PARSED_DAMAGED;
}

/**
 * Whether the stored value holds anything a user would miss: real entries, or
 * an unreadable blob. The 'null' retry marker and '[]' do not count.
 */
export function hasGlossaryEntries(raw: string | null | undefined): boolean {
  if (!raw || raw.trim() === '' || raw.trim() === GLOSSARY_FAILED_MARKER) return false;
  const parsed = parseLyricsGlossary(raw);
  if (parsed.state === 'ok') return parsed.entries.length > 0;
  // Damaged values are still the user's stored data — do not claim nothing
  // would be lost when a lyrics change wipes them.
  return parsed.state === 'damaged';
}

/**
 * Whether a lyrics change would actually DESTROY part of the stored value.
 *
 * Hand-pinned entries survive such a write (see `manualGlossaryEntries`), so a
 * table holding only pins loses nothing — it must not trigger the "derived
 * caches were reset" notice.
 */
export function hasAutoGlossaryEntries(raw: string | null | undefined): boolean {
  const parsed = parseLyricsGlossary(raw);
  if (parsed.state === 'damaged') return true;
  return parsed.entries.some((entry) => entry.manual !== true);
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
 * "extracted, no terms". A `null` map clears the whole column (explicit clear).
 * `null` tables are dropped; use `writeGlossaryFailure` for the retry marker.
 */
export function serializeLyricsGlossary(
  entries: GlossaryEntry[] | null,
  raw: string | null | undefined = null,
  lang: string = GLOSSARY_LANG,
): string | null {
  if (entries === null) return null;
  const stored = parseStoredGlossaries(raw, lang);
  stored[lang] = entries;
  return JSON.stringify(stored);
}

/** Persist the extraction-FAILED marker without discarding other languages. */
export function writeGlossaryFailure(
  raw: string | null | undefined,
  lang: string = GLOSSARY_LANG,
): string {
  const stored = parseStoredGlossaries(raw, lang);
  delete stored[lang];
  const serialized = JSON.stringify(stored);
  // With no other language to keep, use the legacy marker verbatim: it is the
  // documented "failed" shape older readers already understand.
  return serialized === '{}' ? GLOSSARY_FAILED_MARKER : serialized;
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
