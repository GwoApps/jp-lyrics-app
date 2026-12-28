import { fmtTime } from '@/lib/lrc';
import type { Interval, PitchPoint } from '@/lib/practice/model';
import { noteName } from '@/lib/practice/pitch';
import { followWindow, type PitchTimeline } from '@/lib/practice/pitch-timeline';
import { lowerBound, pitchAt, REFERENCE_RADIUS } from '@/lib/practice/scoring';
import type { Plan } from '@/lib/practice/player';

const TARGET = '#60e5c1';
const SUNG = '#ffd489';

function axes(width: number, height: number, song: PitchTimeline, view: Interval) {
  const left = 32, right = width - 6, bottom = height - 20;
  const { start, end } = view;
  const scale = (bottom - 10) / (song.high - song.low);
  const x = (ms: number) => left + (ms - start) / (end - start) * (right - left);
  const y = (midi: number) => 5 + (song.high - midi) * scale;
  return { left, right, bottom, scale, x, y, start, end };
}

type Axes = ReturnType<typeof axes>;
type Context = CanvasRenderingContext2D;

function curve(ctx: Context, a: Axes, points: PitchPoint[], target: boolean, first: number, until: number) {
  if (first >= points.length) return;
  const gap = target ? 2 * REFERENCE_RADIUS : 56;
  const dense = (a.end - a.start) / (a.right - a.left) > 50;
  ctx.save();
  ctx.beginPath();
  ctx.rect(a.left, 0, a.right - a.left, a.bottom);
  ctx.clip();
  ctx.beginPath();
  let previous = -Infinity;
  for (let i = first; i < points.length; i++) {
    const [ms, note] = points[i];
    if (ms > until) break;
    // A lyric boundary is not a rest. Only gaps in detected voice break the path.
    if (ms - previous > gap) ctx.moveTo(a.x(ms), a.y(note));
    ctx.lineTo(a.x(ms), a.y(note));
    previous = ms;
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (target && !dense) {
    ctx.lineWidth = Math.max(6, a.scale);
    ctx.strokeStyle = '#60e5c12a';
    ctx.stroke();
  }
  if (!target) {
    ctx.setLineDash(dense ? [1, 2] : [2, 5]);
    ctx.lineDashOffset = a.x(points[first][0]);
  }
  ctx.lineWidth = dense ? 1.6 : target ? 2.7 : 3.5;
  ctx.strokeStyle = target ? TARGET : SUNG;
  ctx.stroke();
  ctx.restore();
}

function background(ctx: Context, a: Axes, song: PitchTimeline, section: Interval) {
  const { left, right, bottom, scale, x, y, start, end } = a;
  ctx.clearRect(0, 0, right + 6, bottom + 20);
  ctx.font = '10px ui-monospace, monospace';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const step = scale < 2.2 ? 12 : scale < 5 ? 6 : 3;
  for (let n = Math.ceil(song.low / step) * step; n <= song.high; n += step) {
    ctx.fillStyle = '#a8b5c4';
    ctx.fillText(noteName(n), 2, y(n));
    ctx.fillStyle = n % 12 ? '#ffffff12' : '#ffffff26';
    ctx.fillRect(left, y(n), right - left, 1);
  }

  // Keep the labels apart across pinch scales, including sub-second ticks.
  const minStep = (end - start) * 48 / (right - left);
  const tick = [200, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000]
    .find(value => value >= minStep) ?? Math.ceil(minStep / 60000) * 60000;
  ctx.textAlign = 'center';
  const labelWidth = ctx.measureText(fmtTime(end) + (tick < 1000 ? '.0' : '')).width;
  let lastLabel = -Infinity;
  for (let ms = Math.ceil(start / tick) * tick; ms <= end; ms += tick) {
    ctx.fillStyle = '#ffffff12';
    ctx.fillRect(x(ms), 0, 1, bottom);
    const center = Math.min(x(ms), right - labelWidth / 2);
    if (center - lastLabel < labelWidth + 6) continue;
    lastLabel = center;
    const label = fmtTime(ms) + (tick < 1000 ? '.' + (ms % 1000) / 100 : '');
    ctx.fillStyle = '#a8b5c4';
    ctx.fillText(label, center, bottom + 12);
  }
  // The selection is a highlight on top of the same timeline, never a crop.
  if ((section.start > 0 || section.end < song.end) && section.end > start && section.start < end) {
    const from = x(Math.max(section.start, start)), to = x(Math.min(section.end, end));
    ctx.fillStyle = '#abb3ff22';
    ctx.fillRect(from, 0, Math.max(1, to - from), bottom);
    ctx.fillStyle = '#b8bdff99';
    if (section.start >= start) ctx.fillRect(from, 0, 1, bottom);
    if (section.end <= end) ctx.fillRect(to - 1, 0, 1, bottom);
  }
  curve(ctx, a, song.points, true, Math.max(0, lowerBound(song.points, start) - 1), end + 2 * REFERENCE_RADIUS);
}

function cursor(ctx: Context, a: Axes, time: number, target: PitchPoint[], trace: PitchPoint[], delay: number) {
  ctx.fillStyle = '#e4ecffcc';
  ctx.fillRect(a.x(time) - 0.75, 0, 1.5, a.bottom);
  const dot = (ms: number, note: number | null, color: string, r: number) => {
    if (note == null || ms < a.start || ms >= a.end || a.y(note) < 0 || a.y(note) > a.bottom) return;
    ctx.beginPath();
    ctx.arc(a.x(ms), a.y(note), r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  };
  dot(time, pitchAt(target, time), TARGET, 4);
  dot(time - delay, pitchAt(trace, time - delay, 45), SUNG, 4.5);
}

export function createPitchChart(canvas: HTMLCanvasElement, song: PitchTimeline, plan: Plan, full: boolean) {
  const { clientWidth: width, clientHeight: height } = canvas;
  const ctx = canvas.getContext('2d');
  if (!ctx || width < 60 || !height || !song.end) return;
  const dpr = Math.min(devicePixelRatio, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const delay = plan.latencyMs * plan.speed;
  if (!full) {
    return (time: number, trace: PitchPoint[], span: number) => {
      const a = axes(width, height, song, followWindow(song.end, time, plan.speed, span));
      background(ctx, a, song, plan);
      curve(ctx, a, trace, false, Math.max(0, lowerBound(trace, a.start) - 1), time);
      cursor(ctx, a, time, song.points, trace, delay);
    };
  }

  // Only allocate static layers when the user zooms out to the entire file.
  const a = axes(width, height, song, song);
  function layer() {
    const buffer = document.createElement('canvas');
    buffer.width = canvas.width;
    buffer.height = canvas.height;
    const context = buffer.getContext('2d')!;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    return context;
  }
  const base = layer(), sung = layer();
  background(base, a, song, plan);
  let take: PitchPoint[] | undefined, drawn = 0;
  return (time: number, trace: PitchPoint[]) => {
    // Scrubbing and starting a new take both replace the microphone array.
    // Neither action invalidates the reference, even after a long take.
    if (take !== trace || drawn > trace.length) {
      if (drawn) sung.clearRect(0, 0, width, height);
      take = trace;
      drawn = 0;
    }
    if (trace.length > drawn) {
      curve(sung, a, trace, false, Math.max(0, drawn - 1), Infinity);
      drawn = trace.length;
    }
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(base.canvas, 0, 0, width, height);
    if (drawn) {
      // During a backward scrub, retain the rest of the take for cancellation.
      ctx.save();
      if (time < trace[drawn - 1][0]) {
        ctx.beginPath();
        ctx.rect(0, 0, a.x(time), height);
        ctx.clip();
      }
      ctx.drawImage(sung.canvas, 0, 0, width, height);
      ctx.restore();
    }
    cursor(ctx, a, time, song.points, trace, delay);
  };
}
