import { parseSharedSourceLine } from './shared-line';

export type LyricRange = { start: number; end: number };

export function lyricRange(anchor: number, edge: number): LyricRange {
  return { start: Math.min(anchor, edge), end: Math.max(anchor, edge) };
}

export function lyricRangeQuery({ start, end }: LyricRange): string {
  return start === end ? `line=${start}` : `line=${start}&lineEnd=${end}`;
}

/** Use source-line offsets even where a translation or an entire row is blank. */
export function copyLyricRangeText(lines: readonly string[], { start, end }: LyricRange): string {
  const slice = lines.slice(start, end + 1);
  return slice.some(line => line.trim()) ? slice.join('\n') : '';
}

/** Map the URL's source indices to the share editor's non-blank card rows. */
export function resolveShareSelection(
  lines: readonly { index: number }[],
  startParam: string | null,
  endParam: string | null,
  sourceRowCount: number,
): number[] {
  const start = parseSharedSourceLine(startParam);
  if (start === null || start >= sourceRowCount) return [];
  const end = parseSharedSourceLine(endParam);
  const upper = end !== null && end > start && end < sourceRowCount ? end : start;
  return lines.flatMap(({ index }, row) => index >= start && index <= upper ? [row] : []);
}
