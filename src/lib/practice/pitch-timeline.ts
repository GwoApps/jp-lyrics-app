import type { Interval, PitchPoint } from './model.ts';
import { lowerBound } from './scoring.ts';

export interface PitchTimeline extends Interval {
  points: PitchPoint[];
  low: number;
  high: number;
}

/** Project the reference onto the playing file's clock, including silence
 * before and after the vocals. A practice selection never crops this clock. */
export function pitchTimeline(reference: PitchPoint[], duration: number, delta: number, octaveDown: boolean): PitchTimeline {
  const points: PitchPoint[] = [];
  let bottom = Infinity, top = -Infinity;
  for (let i = lowerBound(reference, delta); i < reference.length; i++) {
    const [sourceTime, midi] = reference[i];
    const time = sourceTime - delta;
    if (time >= duration) break;
    const note = midi - (octaveDown ? 12 : 0);
    points.push([time, note]);
    bottom = Math.min(bottom, note);
    top = Math.max(top, note);
  }
  if (!points.length) return { start: 0, end: duration, points, low: 36, high: 84 };
  const pad = Math.max(3, (16 - (top - bottom)) / 2);
  return {
    start: 0, end: duration, points,
    low: Math.floor(bottom - pad), high: Math.ceil(top + pad),
  };
}

/** Default to five seconds of listening time. An explicit zoom is expressed
 * in file time, just like the ticks and the A/B markers. */
export function pitchSpan(duration: number, speed: number, requested: number | null = null) {
  return Math.min(duration, Math.max(1000, Math.round(requested ?? 5000 * speed)));
}

/** Zoom around the playhead. Only the ends of the file constrain the window,
 * including while looping a single line. */
export function followWindow(duration: number, time: number, speed: number, requested?: number): Interval {
  const span = pitchSpan(duration, speed, requested);
  const start = Math.max(0, Math.min(time - span * 0.58, duration - span));
  return { start, end: start + span };
}
