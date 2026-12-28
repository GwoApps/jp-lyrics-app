'use client';

import { useEffect, useEffectEvent, useRef, useState, type PointerEvent } from 'react';
import { useI18n } from '@/lib/i18n';
import { fmtMs, fmtTime } from '@/lib/lrc';

interface Props {
  position: number;
  duration: number;
  marker: number | null;
  disabled: boolean;
  onBegin: () => void;
  onPreview: (ms: number) => void;
  onFinish: (ms: number | null) => void;
}

interface Drag {
  pointer: number;
  left: number;
  width: number;
  x: number;
  y: number;
  start: number;
  ms: number;
  tap: number | null;
}

export default function PracticeSeekBar({ position, duration, marker, disabled, onBegin, onPreview, onFinish }: Props) {
  const { t } = useI18n();
  const drag = useRef<Drag | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<'idle' | 'drag' | 'fine'>('idle');
  const active = mode !== 'idle';
  const value = Math.max(0, Math.min(Math.round(position), duration));

  function finish(commit: boolean) {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    setMode('idle');
    const ms = Math.round(current.tap ?? current.ms);
    onFinish(commit && ms !== current.start ? ms : null);
  }

  const cancel = useEffectEvent(() => finish(false));
  useEffect(() => {
    // Keep the native range for keyboard and accessibility. Suppress its own
    // touch drag, which would otherwise commit a second, rounded seek on lift.
    const control = input.current;
    const preventNativeDrag = (event: TouchEvent) => { if (event.cancelable) event.preventDefault(); };
    control?.addEventListener('touchstart', preventNativeDrag, { passive: false });
    const hide = () => { if (document.hidden) cancel(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', cancel);
    return () => {
      control?.removeEventListener('touchstart', preventNativeDrag);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', cancel);
    };
  }, []);

  function begin(event: PointerEvent<HTMLInputElement>) {
    event.preventDefault();
    if (disabled || drag.current || !event.isPrimary || event.button !== 0) return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const x = event.clientX;
    const offset = Math.max(0, Math.min(width, x - left));
    // A touch close to the playhead can either grab it for precise dragging
    // or tap a nearby time. Defer the jump until we know which it is.
    const distance = Math.abs(offset - width * value / duration);
    const near = event.pointerType === 'touch' && distance < 14 && offset > 0 && offset < width;
    const target = duration * offset / width;
    const ms = near ? value : target;
    if (event.pointerType === 'mouse') event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointer: event.pointerId, left, width, x, y: event.clientY, start: value, ms,
      tap: near && distance >= 1 ? target : null,
    };
    setMode('drag');
    onBegin();
    onPreview(Math.round(ms));
  }

  function move(event: PointerEvent<HTMLInputElement>) {
    const current = drag.current;
    if (current?.pointer !== event.pointerId) return;
    // Integrate horizontal deltas so changing precision never moves the playhead.
    const fine = current.y - event.clientY >= 44;
    if (current.x !== event.clientX || Math.abs(current.y - event.clientY) > 4) current.tap = null;
    const span = fine ? Math.min(15_000, duration / 4) : duration;
    const ms = current.ms + (event.clientX - current.x) * span / current.width;
    current.x = event.clientX;
    current.ms = !fine && current.x <= current.left ? 0
      : !fine && current.x >= current.left + current.width ? duration
      : Math.max(0, Math.min(duration, ms));
    setMode(fine ? 'fine' : 'drag');
    onPreview(Math.round(current.ms));
  }

  function abort(event: PointerEvent<HTMLInputElement>) {
    if (event.pointerId === drag.current?.pointer) finish(false);
  }

  const format = (ms: number) => active ? fmtMs(ms).slice(0, -1) : fmtTime(ms);
  return (
    <div className="pt-seek" data-active={active}>
      <div className="pt-slider">
        <div className="pt-rail">
          <div style={{ transform: 'scaleX(' + (duration ? value / duration : 0) + ')' }} />
          {marker != null && duration > 0 && <i style={{ left: marker / duration * 100 + '%' }} />}
        </div>
        <input ref={input} type="range" min={0} max={duration || 1} step={100} value={value} disabled={disabled}
          aria-label={t('player.seek')} aria-valuetext={fmtMs(value).slice(0, -2) + ' / ' + fmtTime(duration)}
          onPointerDown={begin} onPointerMove={move} onPointerCancel={abort} onLostPointerCapture={abort}
          onPointerUp={event => {
            if (event.pointerId !== drag.current?.pointer) return;
            move(event);
            finish(true);
          }}
          onKeyDown={event => { if (event.key === 'Escape') finish(false); }}
          onChange={event => {
            if (drag.current || disabled) return;
            onBegin();
            onFinish(event.currentTarget.valueAsNumber);
          }} />
      </div>
      <div className="pt-seek-times">
        <time>{format(value)}</time>
        {active && <span>{t(mode === 'fine' ? 'practice.fineSeek' : 'practice.fineSeekHint')}</span>}
        <time>−{format(active ? duration - value : Math.ceil((duration - value) / 1000) * 1000)}</time>
      </div>
    </div>
  );
}
