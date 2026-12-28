import type { PitchPoint, Segment } from './model.ts';

export type Direction = 'high' | 'low' | 'close';
export interface Deviation { direction: 'high' | 'low'; start: number; end: number }
export interface LineResult extends Segment {
  targetMs: number;
  coverage: number;
  hit: number | null;
  issue: Deviation | null;
  change?: number;
}

export function direction(cents: number): Direction {
  // Match the integer cents displayed by the live chart.
  const rounded = Math.round(cents);
  return rounded > 50 ? 'high' : rounded < -50 ? 'low' : 'close';
}

/** First sample on or after the cursor. */
export function lowerBound(points: PitchPoint[], time: number) {
  let left = 0, right = points.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (points[mid][0] < time) left = mid + 1;
    else right = mid;
  }
  return left;
}

// pitch-trainer's pYIN hop is ~23 ms. Do not carry the prior note over a rest.
export const REFERENCE_RADIUS = 16;
export function pitchAt(points: PitchPoint[], time: number, radius = REFERENCE_RADIUS): number | null {
  const i = lowerBound(points, time);
  const left = points[i - 1], right = points[i];
  const closest = !right || (left && time - left[0] < right[0] - time) ? left : right;
  return closest && Math.abs(closest[0] - time) <= radius ? closest[1] : null;
}

/**
 * Integrate in 10 ms source-time bins, independent of device frame rate.
 * The denominator includes reliable reference time even if the singer was
 * silent or the UI stalled. The microphone history only contains voiced data.
 */
export function scoreLine(
  segment: Segment, reference: PitchPoint[], sung: PitchPoint[], referenceOffset: number, octaveDown: boolean,
): LineResult {
  let targetMs = 0, coveredMs = 0, hitMs = 0;
  let run: Deviation | null = null;
  let longest: Deviation | null = null;
  for (let start = segment.start; start < segment.end; start += 10) {
    const end = Math.min(start + 10, segment.end);
    const time = (start + end) / 2;
    const target = pitchAt(reference, time + referenceOffset);
    if (target == null) { run = null; continue; }
    targetMs += end - start;
    const actual = pitchAt(sung, time, 28);
    if (actual == null) { run = null; continue; }
    coveredMs += end - start;
    const side = direction((actual - target + (octaveDown ? 12 : 0)) * 100);
    if (side === 'close') {
      hitMs += end - start;
      run = null;
    } else {
      if (run && run.direction === side) run.end = end;
      else run = { direction: side, start, end };
      if (end - run.start >= 300 && (!longest || end - run.start > longest.end - longest.start)) longest = run;
    }
  }
  const valid = coveredMs >= 1000 && coveredMs >= 0.6 * targetMs;
  return {
    ...segment, targetMs,
    coverage: targetMs ? Math.round(coveredMs / targetMs * 100) : 0,
    hit: valid ? Math.round(hitMs / coveredMs * 100) : null,
    issue: valid ? longest : null,
  };
}

export function recommendedLine(results: LineResult[]) {
  return results.filter(result => result.issue && result.hit != null)
    .sort((a, b) => a.hit! - b.hit!)[0] ?? null;
}

/** Only the last valid hit per comparable line is kept, never raw audio. */
export function compareTake(results: LineResult[], conditions: string, previous: Map<string, number>) {
  return results.map(result => {
    if (result.hit == null) return result;
    // Use the clipped row boundaries, not the parent loop's A/B or text:
    // a repeated chorus may have the same lyrics at another time.
    const key = [conditions, result.line, result.start, result.end].join(':');
    const last = previous.get(key);
    previous.set(key, result.hit);
    return last == null ? result : { ...result, change: result.hit - last };
  });
}
