import { parseSharedSourceLine } from './shared-line';

export type LyricRange = { start: number; end: number };

export function lyricRange(anchor: number, edge: number): LyricRange {
  return { start: Math.min(anchor, edge), end: Math.max(anchor, edge) };
}

export function toggleLyricRow(previous: ReadonlySet<number>, index: number): Set<number> {
  const next = new Set(previous);
  if (!next.delete(index)) next.add(index);
  return next;
}

export function includeLyricRange(previous: ReadonlySet<number>, source: readonly string[], { start, end }: LyricRange): Set<number> {
  const next = new Set(previous);
  for (let i = start; i <= end; i++) if (source[i]?.trim()) next.add(i);
  return next;
}

function orderedRows(rows: ReadonlySet<number>): number[] {
  return [...rows].sort((a, b) => a - b);
}

export function lyricSelectionQuery(rows: ReadonlySet<number>): string {
  const indices = orderedRows(rows);
  if (!indices.length) return '';
  return `line=${indices[0]}${indices.length > 1 ? `&lines=${indices.join(',')}` : ''}`;
}

/** Preserve stanza breaks between selected neighbors, never copy a skipped lyric or its translation. */
export function copySelectedLyrics(lines: readonly string[], source: readonly string[], rows: ReadonlySet<number>): string {
  const text: string[] = [];
  let previous: number | undefined;
  for (const index of orderedRows(rows)) {
    if (previous !== undefined && index > previous + 1) {
      const gap = source.slice(previous + 1, index);
      if (gap.every(line => !line.trim())) text.push(...gap.map(() => ''));
    }
    text.push(lines[index] ?? '');
    previous = index;
  }
  return text.some(line => line.trim()) ? text.join('\n') : '';
}

/** Map the URL's source indices to the share editor's non-blank card rows. */
export function resolveShareSelection(
  lines: readonly { index: number }[],
  startParam: string | null,
  endParam: string | null,
  sourceRowCount: number,
  linesParam: string | null = null,
): number[] {
  if (linesParam !== null) {
    const requested = new Set(linesParam.split(',').map(parseSharedSourceLine));
    return lines.flatMap(({ index }, row) => index < sourceRowCount && requested.has(index) ? [row] : []);
  }
  const start = parseSharedSourceLine(startParam);
  if (start === null || start >= sourceRowCount) return [];
  const end = parseSharedSourceLine(endParam);
  const upper = end !== null && end > start && end < sourceRowCount ? end : start;
  return lines.flatMap(({ index }, row) => index >= start && index <= upper ? [row] : []);
}
