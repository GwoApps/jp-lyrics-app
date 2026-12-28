'use client';

import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode, type RefObject, type TouchEvent } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { noteName } from '@/lib/practice/pitch';
import { pitchSpan, pitchTimeline } from '@/lib/practice/pitch-timeline';
import { direction, pitchAt } from '@/lib/practice/scoring';
import type { PitchPoint } from '@/lib/practice/model';
import type { Plan, PlayerState, PracticePlayer } from '@/lib/practice/player';
import { createPitchChart } from './drawPitchChart';

interface Props {
  player: RefObject<PracticePlayer | null>;
  plan: Plan;
  state: PlayerState;
  position: number;
  duration: number;
  children: ReactNode;
}

const empty: PitchPoint[] = [];

function fingerDistance(event: TouchEvent<HTMLCanvasElement>) {
  if (event.targetTouches.length !== 2) return 0;
  const a = event.targetTouches[0], b = event.targetTouches[1];
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

export default function PitchChart({ player, plan, state, position, duration, children }: Props) {
  const { t } = useI18n();
  const canvas = useRef<HTMLCanvasElement>(null);
  const render = useRef<ReturnType<typeof createPitchChart>>(undefined);
  const pinch = useRef<{ distance: number; span: number } | null>(null);
  const [requested, setRequested] = useState<number | null>(null);
  const song = useMemo(() => pitchTimeline(plan.reference, duration, plan.delta, plan.octaveDown),
    [plan.reference, duration, plan.delta, plan.octaveDown]);
  const span = pitchSpan(duration, plan.speed, requested);
  const full = span === duration;
  const label = !duration ? '—' : full ? t('practice.fullChart') : t('practice.chartSeconds', { n: Math.round(span / 10) / 100 });
  const reset = t('practice.resetZoom', { span: label });
  const running = state.state === 'playing';
  const stationaryTime = running ? null : position;

  function startPinch(event: TouchEvent<HTMLCanvasElement>) {
    const distance = fingerDistance(event);
    pinch.current = distance ? { distance, span } : null;
  }

  function zoom(event: TouchEvent<HTMLCanvasElement>) {
    const initial = pinch.current;
    const distance = fingerDistance(event);
    if (initial && distance) setRequested(pitchSpan(duration, plan.speed, initial.span * initial.distance / distance));
  }

  const paint = useEffectEvent(() => {
    const engine = player.current;
    const time = running && engine ? engine.audio.currentTime * 1000 : position;
    render.current?.(Math.min(duration, Math.max(0, time)), engine?.trace ?? empty, span);
  });

  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      render.current = createPitchChart(node, song, plan, full);
      paint();
    });
    observer.observe(node);
    return () => { render.current = undefined; observer.disconnect(); };
  }, [song, plan, full]);

  useEffect(() => {
    let frame = 0;
    function tick() {
      paint();
      if (running) frame = requestAnimationFrame(tick);
    }
    tick();
    return () => cancelAnimationFrame(frame);
  }, [running, stationaryTime, state.state, span]);

  const cursor = position - (state.actual == null ? 0 : plan.latencyMs * plan.speed);
  const target = state.state === 'checking' || cursor < 0 || cursor >= duration ? null : pitchAt(song.points, cursor);
  const cents = state.actual == null || target == null ? null : (state.actual - target) * 100;
  const side = cents == null ? null : direction(cents);
  const hint = side === 'high' ? t('practice.high') : side === 'low' ? t('practice.low') : t('practice.close');
  return (
    <div className="pt-chart">
      <div className="pt-legend">
        <span>{t('practice.target')} <b>{target == null ? '—' : noteName(target)}</b></span>
        <span>{t('practice.sung')} <b>{state.actual == null ? '—' : noteName(state.actual)}</b></span>
        {cents != null && <strong data-side={side}>{hint} {Math.round(cents) > 0 ? '+' : ''}{Math.round(cents)} ¢</strong>}
      </div>
      <canvas ref={canvas} role="img" aria-label={t('practice.chart') + ' · ' + label}
        onTouchStart={startPinch} onTouchMove={zoom} onTouchEnd={startPinch} onTouchCancel={() => { pinch.current = null; }} />
      <div className="pt-chart-tools">
        {children}
        <div className="pt-zoom">
          <button type="button" disabled={full} aria-label={t('practice.zoomOut')} title={t('practice.zoomOut')}
            onClick={() => setRequested(span * 2)}><Minus /></button>
          <button type="button" disabled={!duration} aria-label={reset} title={reset}
            onClick={() => setRequested(null)}>{label}</button>
          <button type="button" disabled={span <= 1000} aria-label={t('practice.zoomIn')} title={t('practice.zoomIn')}
            onClick={() => setRequested(span / 2)}><Plus /></button>
        </div>
      </div>
    </div>
  );
}
