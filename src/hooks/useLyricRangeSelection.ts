'use client';

import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { includeLyricRange, lyricRange, toggleLyricRow, type LyricRange } from '@/lib/lyric-range';
import { cancelSmoothScroll } from '@/lib/scroll-ease';

const ROW = '[data-lyric-row]';
const HOLD_MS = 280;
const DRAG_SLOP = 6;
const SCROLL_EDGE = 40;

const EMPTY_ROWS: ReadonlySet<number> = new Set();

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

function selectionRow(target: EventTarget | null, container: HTMLElement, y: number): number | null {
  if (target !== container) return rowIndex(target, container);
  // A click in the scroller's horizontal gutter is still on the full-width row.
  const index = rowAtY(container, y);
  const box = index === null ? null : container.children[index]?.getBoundingClientRect();
  return box && y >= box.top && y < box.bottom ? index : null;
}

export function useLyricRangeSelection(
  scrollRef: RefObject<HTMLDivElement | null>,
  scope: string,
  sourceLines: readonly string[],
  enabled: boolean,
) {
  const [selection, setSelection] = useState<{ scope: string; rows: ReadonlySet<number> } | null>(null);
  const [draft, setDraft] = useState<{ scope: string; range: LyricRange } | null>(null);
  const current = enabled && selection?.scope === scope ? selection : null;
  const preview = enabled && draft?.scope === scope ? draft.range : null;
  const isSelecting = current !== null || preview !== null;
  const rows = current?.rows ?? EMPTY_ROWS;
  const selectedRows = preview ? includeLyricRange(rows, sourceLines, preview) : rows;
  const disposeGesture = useRef<(() => void) | null>(null);
  const suppressClick = useRef(false);
  const shouldFollow = useCallback(() => !isSelecting, [isSelecting]);
  const toggle = useCallback((index: number) => {
    if (!enabled || !sourceLines[index]?.trim()) return;
    if (scrollRef.current) cancelSmoothScroll(scrollRef.current);
    setSelection(previous => {
      const rows = toggleLyricRow(previous?.scope === scope ? previous.rows : EMPTY_ROWS, index);
      return rows.size ? { scope, rows } : null;
    });
  }, [enabled, scope, scrollRef, sourceLines]);
  const clear = useCallback(() => {
    disposeGesture.current?.();
    setSelection(null);
    setDraft(null);
  }, []);

  useEffect(() => () => {
    disposeGesture.current?.();
    suppressClick.current = false;
  }, [scope, enabled]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary) return;
    suppressClick.current = false;
    disposeGesture.current?.();
    if (!enabled || event.pointerType !== 'mouse' || event.button !== 0 || event.buttons !== 1
      || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.detail > 1) return;
    const container = event.currentTarget;
    const anchor = selectionRow(event.target, container, event.clientY);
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
        setDraft(null);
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
          setDraft({ scope, range: lyricRange(anchor, edge) });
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
      cancelSmoothScroll(container);
      container.focus({ preventScroll: true });
      try { container.setPointerCapture(pointerId); } catch { /* window listeners still see the pointer */ }
      setDraft({ scope, range: lyricRange(anchor, anchor) });
    }, HOLD_MS);
    disposeGesture.current = dispose;
    window.addEventListener('pointermove', (move) => {
      if (move.pointerId !== pointerId) return;
      if (!(move.buttons & 1)) { dispose(); return; }
      y = move.clientY;
      if (!active) {
        if (Math.hypot(move.clientX - originX, y - originY) > DRAG_SLOP) {
          if (current) suppressClick.current = true;
          dispose();
        }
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
        const committed = lyricRange(anchor, edge);
        setSelection(previous => ({
          scope,
          rows: includeLyricRange(previous?.scope === scope ? previous.rows : EMPTY_ROWS, sourceLines, committed),
        }));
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
    if (!current || preview) return;
    const index = selectionRow(event.target, event.currentTarget, event.clientY);
    if (index === null || !sourceLines[index]?.trim()) return;
    event.preventDefault();
    event.stopPropagation();
    toggle(index);
  };

  return { isSelecting, isDragging: preview !== null, selectedRows, shouldFollow, toggle, clear, onClickCapture, onPointerDown };
}
