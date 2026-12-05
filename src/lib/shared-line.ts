/**
 * Helpers for the line-level song deep link (`/songs/[id]?line=N`).
 *
 * `?line=` counts source lines in `lyrics_raw` (the same index the share card
 * stores on each lyric block). Blank source rows still occupy a rendered row.
 */

/** Parse a source-line index from a query value; invalid values are ignored. */
export function parseSharedSourceLine(raw: string | null | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw.trim())) return null;
  const line = Number(raw.trim());
  return Number.isSafeInteger(line) ? line : null;
}

/** Build the song URL used by both the share card's QR code and copy-link. */
export function buildSharedSongUrl(origin: string, songId: string, rawLine: string | null | undefined): string {
  const base = `${origin}/songs/${songId}`;
  const line = parseSharedSourceLine(rawLine);
  return line === null ? base : `${base}?line=${line}`;
}

/**
 * Map a shared source-line index to its rendered lyric-row index.
 * Returns null for invalid, out-of-range or blank source lines.
 */
export function resolveSharedLyricLine(raw: string | null | undefined, lyricsRaw: string | null | undefined): number | null {
  const sourceLine = parseSharedSourceLine(raw);
  if (sourceLine === null) return null;
  const sourceLines = (lyricsRaw ?? '').split('\n');
  if (sourceLine >= sourceLines.length || !sourceLines[sourceLine].trim()) return null;
  return sourceLine;
}

/**
 * Resolve a human-facing 1-based visible line number to the source-line index
 * used by `?line=`. Blank source rows stay in the rendered list but do not get
 * a number, so a song with paragraph separators still maps "line 2" to the
 * second non-empty lyric row.
 */
export type VisibleLineResolution =
  | { ok: true; sourceLine: number; visibleNumber: number }
  | { ok: false; reason: 'invalid' | 'noLyrics' | 'outOfRange' };

/**
 * 1-based visible number for every source row; blank separators get `null`.
 * Single source of truth for the gutter labels, jump-to-line and copy-line-number.
 */
export function visibleLineNumbersForSource(lyricsRaw: string | null | undefined): (number | null)[] {
  let visible = 0;
  return (lyricsRaw ?? '').split('\n').map((line) => {
    if (!line.trim()) return null;
    visible += 1;
    return visible;
  });
}

export function resolveVisibleLineToSource(
  raw: string | null | undefined,
  lyricsRaw: string | null | undefined,
): VisibleLineResolution {
  const text = (raw ?? '').trim();
  if (!text || !/^\d+$/.test(text)) return { ok: false, reason: 'invalid' };
  const visible = Number(text);
  if (!Number.isSafeInteger(visible) || visible < 1) return { ok: false, reason: 'invalid' };
  const numbers = visibleLineNumbersForSource(lyricsRaw);
  const sourceLine = numbers.indexOf(visible);
  if (sourceLine >= 0) return { ok: true, sourceLine, visibleNumber: visible };
  if (numbers.every((number) => number === null)) return { ok: false, reason: 'noLyrics' };
  return { ok: false, reason: 'outOfRange' };
}

/** Inverse of `resolveVisibleLineToSource`, used to label a copied line. */
export function sourceLineVisibleNumber(
  lyricsRaw: string | null | undefined,
  sourceLine: number,
): number | null {
  if (!Number.isInteger(sourceLine) || sourceLine < 0) return null;
  return visibleLineNumbersForSource(lyricsRaw)[sourceLine] ?? null;
}
