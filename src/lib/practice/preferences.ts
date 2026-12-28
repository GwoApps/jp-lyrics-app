import { repeats, rests, speeds, type PracticeTrack, type Selection } from './model.ts';

export interface PracticeSettings {
  speed: number;
  repeats: number;
  rest: number;
  alternate: boolean;
  octaveDown: boolean;
}

export function initialSettings(raw: string | null): PracticeSettings {
  let value: Partial<PracticeSettings> = {};
  try { value = JSON.parse(raw || '{}') ?? {}; } catch { /* Reset damaged local preferences. */ }
  return {
    speed: speeds.find(n => n === value.speed) ?? 1,
    repeats: repeats.find(n => n === value.repeats) ?? 3,
    rest: rests.find(n => n === value.rest) ?? 2,
    alternate: value.alternate === true,
    octaveDown: value.octaveDown === true,
  };
}

export function initialSelection(raw: string | null, track: PracticeTrack, revision: string): Selection {
  try {
    const saved = JSON.parse(raw || '{}');
    const range = saved.selection;
    if (!range) return null;
    // Lyric rows follow the song across tracks. A/B points belong to a file.
    if (saved.version === track.version && Number.isInteger(range.start) && Number.isInteger(range.end)) return { start: range.start, end: range.end };
    if (saved.revision === revision && Number.isInteger(range.first) && Number.isInteger(range.last)) {
      return { first: range.first, last: range.last };
    }
  } catch { /* Ignore obsolete settings. */ }
  return null;
}
