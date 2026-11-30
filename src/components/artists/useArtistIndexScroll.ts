import { useEffect, useRef, useState } from 'react';
import type { ArtistDirectoryGroup } from './artist-directory-model';

const scrollTolerance = 2; // Scroll origins and DOM rects can round differently.
const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Tab']);

type IndexJump = { heading: HTMLElement; scrollTop: number; frame?: number };

export function artistIndexAtScrollPosition(tops: readonly number[], line: number, scrollTop: number, maxScroll: number): number {
  if (maxScroll > scrollTolerance && scrollTop >= maxScroll - scrollTolerance) return tops.length - 1;
  for (let index = tops.length - 1; index > 0; index--) {
    if (tops[index] <= line + scrollTolerance) return index;
  }
  return tops.length > 0 ? 0 : -1;
}

export function artistIndexJumpTop(start: number, headingTop: number, offset: number, maxScroll: number): number {
  return Math.max(0, Math.min(maxScroll, start + headingTop - offset));
}

export function useArtistIndexScroll(groups: readonly ArtistDirectoryGroup[]) {
  const navRef = useRef<HTMLElement>(null);
  const groupsRef = useRef<HTMLDivElement>(null);
  const jump = useRef<IndexJump | null>(null);
  const [visibleLabel, setVisibleLabel] = useState<string>();
  const trackedLabel = useRef<string | undefined>(undefined);
  const currentLabel = groups.find(({ label }) => label === visibleLabel)?.label ?? groups[0]?.label;

  useEffect(() => {
    const nav = navRef.current;
    const list = groupsRef.current;
    const viewport = document.scrollingElement;
    if (!nav || !list || !viewport) return;

    const headings = Array.from(list.querySelectorAll<HTMLElement>('.artists-group-heading'));
    const buttons = Array.from(nav.querySelectorAll('button'));
    let frame: number | undefined;

    const update = () => {
      frame = undefined;
      const scrollTop = viewport.scrollTop;
      const target = jump.current;
      // A jump owns the selected location until it lands or the user interrupts.
      if (target && target.scrollTop === scrollTop && list.contains(target.heading) && target.frame !== undefined) return;
      if (target && (target.scrollTop !== scrollTop || !list.contains(target.heading))) {
        if (target.frame !== undefined) cancelAnimationFrame(target.frame);
        jump.current = null;
      }
      const line = parseFloat(getComputedStyle(nav).insetBlockStart);

      const tops = headings.map((heading) => heading.getBoundingClientRect().top);
      const jumpedIndex = jump.current ? headings.indexOf(jump.current.heading) : -1;
      const index = jumpedIndex >= 0 && tops[jumpedIndex] >= line - scrollTolerance && tops[jumpedIndex] < viewport.clientHeight
        ? jumpedIndex // A jump near the bottom can be clamped before its heading reaches the sticky line.
        : artistIndexAtScrollPosition(tops, line, scrollTop, viewport.scrollHeight - viewport.clientHeight);
      const label = groups[index]?.label;
      if (label === trackedLabel.current) return;
      trackedLabel.current = label;
      setVisibleLabel(label);

      // Reveal the current letter in a short rail without scrolling the page or
      // interrupting someone who is using the arrow keys inside the toolbar.
      const button = buttons[index];
      if (!button || nav.contains(document.activeElement) || nav.scrollHeight <= nav.clientHeight) return;
      const rail = nav.getBoundingClientRect();
      const letter = button.getBoundingClientRect();
      if (letter.top < rail.top) nav.scrollTop += letter.top - rail.top;
      else if (letter.bottom > rail.bottom) nav.scrollTop += letter.bottom - rail.bottom;
    };

    const schedule = () => { frame ??= requestAnimationFrame(update); };
    const interrupt = () => {
      if (jump.current?.frame === undefined) return;
      cancelAnimationFrame(jump.current.frame);
      jump.current = null;
      schedule();
    };
    const interruptOnKey = (event: KeyboardEvent) => { if (scrollKeys.has(event.key)) interrupt(); };
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('wheel', interrupt, { passive: true });
    window.addEventListener('pointerdown', interrupt, { passive: true });
    window.addEventListener('keydown', interruptOnKey);
    const sizeObserver = new ResizeObserver(schedule);
    sizeObserver.observe(list);
    sizeObserver.observe(nav);
    schedule();
    return () => {
      interrupt();
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('wheel', interrupt);
      window.removeEventListener('pointerdown', interrupt);
      window.removeEventListener('keydown', interruptOnKey);
      sizeObserver.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [groups]);

  function jumpTo(heading: HTMLElement | null, label: string, animate: boolean) {
    if (!heading) return;
    if (jump.current?.frame !== undefined) cancelAnimationFrame(jump.current.frame);
    heading.focus({ preventScroll: true });
    trackedLabel.current = label;
    setVisibleLabel(label);

    const viewport = document.scrollingElement;
    const target: IndexJump = { heading, scrollTop: viewport?.scrollTop ?? window.scrollY };
    jump.current = target;
    const land = () => {
      heading.scrollIntoView({ block: 'start', behavior: 'instant' });
      target.scrollTop = viewport?.scrollTop ?? window.scrollY;
      target.frame = undefined;
    };
    if (!animate || !viewport || !window.matchMedia('(prefers-reduced-motion: no-preference)').matches) {
      land();
      return;
    }
    const start = viewport.scrollTop;
    const margin = parseFloat(getComputedStyle(heading).scrollMarginBlockStart) || 0;
    const padding = parseFloat(getComputedStyle(viewport).scrollPaddingBlockStart) || 0;
    const end = artistIndexJumpTop(start, heading.getBoundingClientRect().top, margin + padding, viewport.scrollHeight - viewport.clientHeight);
    if (Math.abs(end - start) <= 1) {
      land();
      return;
    }

    const startedAt = performance.now();
    const duration = 220;
    const step = (now: number) => {
      if (!heading.isConnected || viewport.scrollTop !== target.scrollTop) {
        jump.current = null;
        return;
      }
      const progress = Math.min(1, (now - startedAt) / duration);
      if (progress >= 1) {
        land();
        return;
      }
      // Ease out without changing layout or re-rendering the list per frame.
      viewport.scrollTop = start + (end - start) * (1 - (1 - progress) ** 3);
      target.scrollTop = viewport.scrollTop;
      target.frame = requestAnimationFrame(step);
    };
    target.frame = requestAnimationFrame(step);
  }

  return { navRef, groupsRef, currentLabel, jumpTo };
}
