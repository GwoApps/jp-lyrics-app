import { useEffect, useRef, useState } from 'react';
import type { ArtistDirectoryGroup } from './artist-directory-model';

const scrollTolerance = 2; // Scroll origins and DOM rects can round differently.

export function artistIndexAtScrollPosition(tops: readonly number[], line: number, scrollTop: number, maxScroll: number): number {
  if (maxScroll > scrollTolerance && scrollTop >= maxScroll - scrollTolerance) return tops.length - 1;
  for (let index = tops.length - 1; index > 0; index--) {
    if (tops[index] <= line + scrollTolerance) return index;
  }
  return tops.length > 0 ? 0 : -1;
}

export function useArtistIndexScroll(groups: readonly ArtistDirectoryGroup[]) {
  const navRef = useRef<HTMLElement>(null);
  const groupsRef = useRef<HTMLDivElement>(null);
  const jump = useRef<{ heading: HTMLElement; scrollTop: number } | null>(null);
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
      const line = parseFloat(getComputedStyle(nav).insetBlockStart);
      const scrollTop = viewport.scrollTop;
      const target = jump.current;
      if (target && (target.scrollTop !== scrollTop || !list.contains(target.heading))) jump.current = null;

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
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const sizeObserver = new ResizeObserver(schedule);
    sizeObserver.observe(list);
    sizeObserver.observe(nav);
    schedule();
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      sizeObserver.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [groups]);

  function jumpTo(heading: HTMLElement | null, label: string) {
    if (!heading) return;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'start', behavior: 'instant' });
    jump.current = { heading, scrollTop: document.scrollingElement?.scrollTop ?? window.scrollY };
    trackedLabel.current = label;
    setVisibleLabel(label);
  }

  return { navRef, groupsRef, currentLabel, jumpTo };
}
