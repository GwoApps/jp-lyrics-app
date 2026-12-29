'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { readStoredString, writeStoredString } from '@/lib/browser-storage';
import { mapTimelineTimestamps } from '@/lib/lrc';
import { parseSharedSourceLine } from '@/lib/shared-line';
import { StemMixer, type Levels } from '@/lib/practice/mixer';
import { useSearchParams } from 'next/navigation';
import type { SongData } from '@/lib/types';
import {
  activeRow, isAligned, lineRange, practiceLines, referenceDelta, scoreSegments,
  type Interval, type PitchPoint, type PracticeLibrary, type PracticeTrack, type Selection,
} from '@/lib/practice/model';
import { initialSettings, initialSelection, type PracticeSettings } from '@/lib/practice/preferences';
import { initialPlayer, PracticePlayer, type Plan } from '@/lib/practice/player';
import type { LineResult } from '@/lib/practice/scoring';

const empty: PitchPoint[] = [];

export function useTraining(song: SongData, library: PracticeLibrary, track: PracticeTrack) {
  const query = useSearchParams();
  const id = song.id;
  const key = 'practice:' + id;
  const [settings, setSettings] = useState(() => initialSettings(readStoredString(key)));
  const [latencyMs, setLatency] = useState(() => Math.min(500, Math.max(0, Number(readStoredString('practice:latency')) || 0)));
  const [selection, setSelection] = useState<Selection>(() => {
    const first = parseSharedSourceLine(query.get('from'));
    if (first != null) return { first, last: parseSharedSourceLine(query.get('to')) ?? first };
    return initialSelection(readStoredString(key + ':section'), track, song.updated_at);
  });
  const [duration, setDuration] = useState(0);
  const [seek, setSeek] = useState<number | null>(null);
  const [draft, setDraft] = useState<number | null>(null);
  const [state, setState] = useState(initialPlayer);
  const audio = useRef<HTMLAudioElement>(null);
  const mixer = useRef<StemMixer | null>(null);
  const [levels, setLevels] = useState<Levels | null>(null);
  const [mixError, setMixError] = useState(false);
  const engine = useRef<PracticePlayer | null>(null);
  useEffect(() => {
    const player = new PracticePlayer(audio.current!, setState, readStoredString('practice:micChecked') !== '1');
    engine.current = player;
    const element = audio.current!;
    const resume = () => {
      void mixer.current?.resume().catch(() => { player.pause(); setMixError(true); });
    };
    element.addEventListener('play', resume);
    return () => {
      element.removeEventListener('play', resume);
      mixer.current?.destroy();
      mixer.current = null;
      player.destroy();
      engine.current = null;
    };
  }, []);

  const lines = useMemo(() => {
    const raw = song.lyrics_raw;
    return practiceLines(raw, mapTimelineTimestamps(raw.split('\n'), raw, song.lyrics_synced), track.offsetMs);
  }, [song.lyrics_raw, song.lyrics_synced, track.offsetMs]);
  const interval = useMemo(() => {
    if (!selection) return null;
    if ('first' in selection) return lineRange(lines, selection.first, selection.last, duration);
    return selection.start >= 0 && selection.end > selection.start && selection.end <= duration ? selection : null;
  }, [duration, lines, selection]);
  const range = useMemo(() => interval ?? { start: 0, end: duration }, [interval, duration]);
  const unaligned = track.kind === 'backing' && !!library.original && !isAligned(library);
  const delta = referenceDelta(track, library.original);
  const reference = unaligned ? empty : library.original?.melody ?? empty;
  useEffect(() => { engine.current?.setReference(reference); }, [reference]);
  const plan: Plan = useMemo(() => ({
    ...range, ...settings, segments: scoreSegments(lines, range, duration),
    reference, delta, latencyMs,
    conditions: [track.version, library.original?.version, delta, settings.speed, settings.octaveDown, settings.alternate, latencyMs].join('/'),
  }), [range, settings, lines, duration, reference, delta, latencyMs, track.version, library.original?.version]);

  useEffect(() => {
    if (!duration) return;
    writeStoredString(key, JSON.stringify(settings));
    writeStoredString(key + ':section', JSON.stringify({ revision: song.updated_at, version: track.version, selection }));
    writeStoredString('practice:latency', String(latencyMs));
    // A link from the song specifies the initial selection only. A refresh
    // or track switch should resume the most recent choice, including retries.
    const url = new URL(window.location.href);
    if (url.searchParams.has('from')) {
      url.searchParams.delete('from');
      url.searchParams.delete('to');
      window.history.replaceState(null, '', url);
    }
  }, [duration, key, track.kind, track.version, selection, song.updated_at, settings, latencyMs]);

  const position = draft ?? (state.state === 'idle' ? seek ?? range.start : state.position);
  const onBoundary = draft == null && (state.state === 'ended' || state.state === 'rest' || (state.state === 'paused' && position === range.end));
  const active = activeRow(lines, onBoundary ? position - 1 : position);
  const current = lines.findIndex(line => line.index === active);
  const running = ['playing', 'scrubbing', 'checking', 'starting', 'rest'].includes(state.state);

  function mix(next: Levels | null) {
    if (!audio.current) return;
    try {
      const bus = mixer.current ??= new StemMixer(audio.current);
      setMixError(false);
      void bus.resume().catch(() => { engine.current?.pause(); setMixError(true); });
      if (!!levels !== !!next) {
        // Switching files requires a fresh metadata event. Keep the user's
        // position and selection, and never play the packed channels directly.
        engine.current?.stop();
        setSeek(position);
        setDuration(0);
        bus.route(next);
      } else if (next) bus.setLevels(next);
      setLevels(next);
    } catch {
      setMixError(true);
    }
  }
  function choose(next: Selection) {
    engine.current?.stop();
    setSelection(next);
    setSeek(null);
  }
  function configure(next: Partial<PracticeSettings>, startTake = false) {
    const changed = { ...settings, ...next };
    setSettings(changed);
    if (startTake || (running && state.phase !== 'preview')) {
      const nextPlan = { ...plan, ...changed };
      nextPlan.conditions = [track.version, library.original?.version, delta, changed.speed, changed.octaveDown, changed.alternate, latencyMs].join('/');
      engine.current?.start(nextPlan, startTake || state.measuring ? 'measure' : 'play', startTake ? 1 : state.round);
    } else engine.current?.stop();
  }
  function start(mode: 'play' | 'measure') {
    engine.current?.start(plan, mode, 1, seek ?? range.start);
    setSeek(null);
  }
  function preview(clip?: Interval) {
    const from = clip?.start ?? (state.state === 'ended' || position >= duration ? range.start : position);
    const bounds = clip ?? (from >= range.start && from < range.end ? range : { start: 0, end: duration });
    engine.current?.start({ ...plan, ...bounds, alternate: false }, 'preview', 1, from);
    setSeek(null);
  }
  function finishScrub(ms: number | null) {
    setDraft(null);
    const player = engine.current;
    if (!player) return;
    player.finishScrub(ms, duration);
    if (ms != null) setSeek(player.state.state === 'idle' ? ms : null);
  }
  const next = lines[current + 1];
  const nextRange = next && lineRange(lines, next.index, next.index, duration);
  function skip() {
    if (!nextRange) return;
    choose({ first: next.index, last: next.index });
    if (running) {
      const mode = state.phase === 'preview' ? 'preview' : state.measuring ? 'measure' : 'play';
      engine.current?.start({ ...plan, ...nextRange, segments: [{ ...nextRange, line: next.index }] }, mode);
    }
  }
  function retry(row: LineResult) {
    const single = row.line == null ? null : lineRange(lines, row.line, row.line, duration);
    const exact = single && single.start === row.start && single.end === row.end;
    const clip = { start: row.start, end: row.end };
    choose(exact && row.line != null ? { first: row.line, last: row.line } : clip);
    engine.current?.start({ ...plan, ...clip, segments: [{ ...clip, line: row.line }] }, 'measure');
  }
  return {
    levels, mix, mixError, state, engine, audio, position, range, selection, lines, active, current, plan, settings, duration, running, unaligned,
    invalidRange: duration > 0 && !!selection && !interval,
    choose, configure, start, preview, retry, setDuration, setDraft, finishScrub, skip: nextRange ? skip : null,
    confirmMic() {
      writeStoredString('practice:micChecked', '1');
      engine.current?.confirmMic();
    },
    setDelay(ms: number) { engine.current?.stop(); setLatency(ms); },
  };
}
