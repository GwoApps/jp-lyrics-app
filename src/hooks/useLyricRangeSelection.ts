'use client';

import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { lyricRange } from '@/lib/lyric-range';
import { cancelSmoothScroll } from '@/lib/scroll-ease';

const ROW = '[data-lyric-row]';
const HOLD_MS = 280;
const DRAG_SLOP = 6;
const SCROLL_EDGE = 40;

type Selection = { scope: string; anchor: number; edge: number };

function rowIndex(target: EventTarget | null, container: HTMLElement): number | null {
  const row = target instanceof Element ? target.closest<HTMLElement>(ROW) : null;
  return row && container.contains(row) ? Number(row.dataset.lyricRow) : null;
}

/** Once dragging, only vertical position matters, even over padding or an overlay. */
function rowAtY(container: HTMLElement, y: number): number | null {
  const rows = container.children;
  if (!rows.length) return null;
  let first = 0;
  let last = rows.length - 1;
  while (first < last) {
    const middle = (first + last) >>> 1;
    if (rows[middle].getBoundingClientRect().bottom <= y) first = middle + 1;
    else last = middle;
  }
  return rowIndex(rows[first], container);
}

export function useLyricRangeSelection(
  scrollRef: RefObject<HTMLDivElement | null>,
  scope: string,
  sourceLines: readonly string[],
  enabled: boolean,
) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const current = enabled && selection?.scope === scope ? selection : null;
  const range = current && lyricRange(current.anchor, current.edge);
  const disposeGesture = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  const blocksFollow = useRef(false);
  const shouldFollow = useCallback(() => !blocksFollow.current, []);
  const select = useCallback((anchor: number, edge = anchor) => {
    if (!enabled || !sourceLines[anchor]?.trim() || !sourceLines[edge]?.trim()) return;
    blocksFollow.current = true;
    if (scrollRef.current) cancelSmoothScroll(scrollRef.current);
    setSelection(previous => previous?.scope === scope && previous.anchor === anchor && previous.edge === edge
      ? previous : { scope, anchor, edge });
  }, [enabled, scope, scrollRef, sourceLines]);
  const clear = useCallback(() => {
    disposeGesture.current?.();
    blocksFollow.current = false;
    setSelection(null);
  }, []);

  useEffect(() => () => {
    disposeGesture.current?.();
    blocksFollow.current = false;
    suppressClick.current = false;
  }, [scope, enabled]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary) return;
    suppressClick.current = false;
    disposeGesture.current?.();
    if (!enabled || event.pointerType !== 'mouse' || event.button !== 0 || event.buttons !== 1
      || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.detail > 1) return;
    const container = event.currentTarget;
    const anchor = rowIndex(event.target, container);
    if (anchor === null || !sourceLines[anchor]?.trim()
      || (event.target instanceof Element && event.target.closest('a, button, input, [contenteditable]'))) return;

    const { pointerId, clientX: originX, clientY: originY } = event;
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    let y = originY;
    let active = false;
    let frame = 0;
    let lastFrame = 0;
    let edge = anchor;

    const dispose = () => {
      listeners.abort();
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      if (active) {
        delete container.dataset.rangeDragging;
        if (container.hasPointerCapture(pointerId)) container.releasePointerCapture(pointerId);
      }
      if (disposeGesture.current === dispose) disposeGesture.current = null;
    };

    const update = (now: number) => {
      frame = 0;
      const box = container.getBoundingClientRect();
      const top = Math.max(0, box.top);
      const bottom = Math.min(window.innerHeight, box.bottom);
      if (top >= bottom) return;
      const band = Math.min(SCROLL_EDGE, (bottom - top) / 3);
      const amount = y < top + band ? y - (top + band) : y > bottom - band ? y - (bottom - band) : 0;
      const speed = Math.max(-1, Math.min(1, amount / band)) * 820;
      const before = container.scrollTop;
      if (speed) container.scrollTop += speed * Math.min(32, now - (lastFrame || now - 16)) / 1000;
      lastFrame = now;
      let index = rowAtY(container, Math.max(top, Math.min(y, bottom - 1)));
      if (index !== null && sourceLines[index] !== undefined) {
        const towardAnchor = index > anchor ? -1 : 1;
        while (index !== anchor && !sourceLines[index]?.trim()) index += towardAnchor;
        if (index !== edge) {
          edge = index;
          select(anchor, edge);
        }
      }
      if (before !== container.scrollTop) frame = requestAnimationFrame(update);
    };
    const timer = window.setTimeout(() => {
      if (!container.isConnected) { dispose(); return; }
      active = true;
      suppressClick.current = true;
      container.dataset.rangeDragging = 'true';
      window.getSelection()?.removeAllRanges();
      container.focus({ preventScroll: true });
      try { container.setPointerCapture(pointerId); } catch { /* window listeners still see the pointer */ }
      select(anchor);
    }, HOLD_MS);
    disposeGesture.current = dispose;
    window.addEventListener('pointermove', (move) => {
      if (move.pointerId !== pointerId) return;
      if (!(move.buttons & 1)) { dispose(); return; }
      y = move.clientY;
      if (!active) {
        if (Math.hypot(move.clientX - originX, y - originY) > DRAG_SLOP) dispose();
        return;
      }
      if (!frame) frame = requestAnimationFrame(update);
    }, options);
    window.addEventListener('pointerup', (up) => {
      if (up.pointerId !== pointerId || up.button !== 0) return;
      if (active) {
        y = up.clientY;
        cancelAnimationFrame(frame);
        update(performance.now());
      }
      dispose();
    }, options);
    window.addEventListener('pointercancel', (cancel) => { if (cancel.pointerId === pointerId) dispose(); }, options);
    container.addEventListener('lostpointercapture', dispose, options);
    window.addEventListener('blur', dispose, options);
  };

  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (suppressClick.current && event.detail > 0) {
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const index = current ? rowIndex(event.target, event.currentTarget) : null;
    if (index === null || !current) return;
    event.preventDefault();
    event.stopPropagation();
    select(current.anchor, index);
  };

  return { current, range, shouldFollow, select, clear, onClickCapture, onPointerDown };
}
