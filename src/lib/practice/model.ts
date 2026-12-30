export type AnalysisMode = 'auto' | 'direct' | 'paired';
export type TrackKind = 'original' | 'backing';
export type PitchPoint = [timeMs: number, midi: number];
export interface PracticeTrack {
  kind: TrackKind;
  version: string;
  name: string;
  offsetMs: number;
  alignedWith: string | null;
  status: 'idle' | 'analyzing' | 'ready' | 'failed';
  progress: number;
  melody: PitchPoint[];
  stems?: boolean;
  mode?: AnalysisMode;
  attempt?: number;
  mismatch?: boolean;
}
export interface PracticeLibrary {
  canAnalyze?: boolean;
  original?: PracticeTrack;
  backing?: PracticeTrack;
  canEdit: boolean;
}

export const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
export const speeds = [0.5, 0.75, 0.8, 0.9, 1, 1.25];
export const repeats = [1, 3, 5, 10, 0]; // 0 = unlimited
export const rests = [0, 1, 2, 3, 5];

export function trackUrl(songId: string, track: Pick<PracticeTrack, 'kind' | 'version'>) {
  return '/api/songs/' + encodeURIComponent(songId) + '/practice?kind=' + track.kind + '&version=' + track.version;
}

/** Changing either offset or file must invalidate the previous alignment. */
export function alignmentKey(original: PracticeTrack, backing: PracticeTrack) {
  return [original.version, original.offsetMs, backing.version, backing.offsetMs].join(':');
}

export function isAligned(library: PracticeLibrary) {
  return !!(library.original && library.backing
    && library.backing.alignedWith === alignmentKey(library.original, library.backing));
}

export function referenceDelta(track: PracticeTrack, original?: PracticeTrack) {
  return (original?.offsetMs ?? 0) - track.offsetMs;
}

export interface Interval { start: number; end: number }
export type Selection = { first: number; last: number } | Interval | null;
export interface Segment extends Interval { line: number | null }
export interface PracticeLine {
  index: number; // source row including blank separators
  number: number; // human-facing visible row
  text: string;
  start: number | null;
}

export function practiceLines(raw: string, timestamps: (number | null)[], offset: number): PracticeLine[] {
  let number = 0;
  return raw.split('\n').flatMap((text, index) => {
    const ms = timestamps[index];
    return text.trim() ? [{ index, number: ++number, text, start: ms == null ? null : ms + offset }] : [];
  });
}

export function lineRange(lines: PracticeLine[], first: number, last: number, duration: number): Interval | null {
  const from = lines.findIndex(line => line.index === first);
  const to = lines.findIndex(line => line.index === last);
  if (from < 0 || to < from) return null;
  const start = lines[from].start;
  const end = to === lines.length - 1 ? duration : lines[to + 1].start;
  if (start == null || end == null || start < 0 || end <= start || end > duration) return null;
  return { start, end };
}

/** No invented row times for plain or partially marked lyrics. Score the whole
 * selection when we cannot unambiguously assign the audio to complete rows. */
export function scoreSegments(lines: PracticeLine[], range: Interval, duration: number): Segment[] {
  const fallback = [{ ...range, line: null }];
  const segments: Segment[] = [];
  const firstMarked = lines.find(line => line.start != null);
  if (lines[0]?.start == null && (firstMarked?.start == null || range.start < firstMarked.start)) return fallback;
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i];
    if (row.start == null) continue;
    const end = i === lines.length - 1 ? duration : lines[i + 1].start;
    if (row.start >= range.end || (end != null && end <= range.start)) continue;
    if (end == null) {
      const next = lines.slice(i + 2).find(line => line.start != null);
      if (next?.start != null && next.start <= range.start) continue;
      return fallback;
    }
    if (end <= row.start) return fallback;
    segments.push({ line: row.index, start: Math.max(row.start, range.start), end: Math.min(end, range.end) });
  }
  return segments.length ? segments : fallback;
}

export function activeRow(lines: PracticeLine[], ms: number) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const { start } = lines[i];
    if (start != null && start <= ms) return lines[i].index;
  }
  return -1;
}
