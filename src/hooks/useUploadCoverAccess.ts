'use client';

import { useEffect, useState, type RefObject } from 'react';
import { checkUploadCoverAccess, isUploadCover } from '../lib/cover-thumb.ts';

/** Gate at first display, on remount and on returning to a suspended page. */
export function useUploadCoverAccess(source: string | null, slot: RefObject<HTMLElement | null>): boolean {
  const [access, setAccess] = useState({ source, allowed: false });
  if (access.source !== source) setAccess({ source, allowed: false });
  const upload = !!source && isUploadCover(source);
  useEffect(() => {
    if (!source || !upload) return;
    const target = slot.current;
    let active = false;
    let current: AbortController | undefined;
    function recheck() {
      if (!source) return;
      current?.abort();
      const controller = new AbortController();
      current = controller;
      void checkUploadCoverAccess(source, controller.signal).then((ok) => {
        if (!controller.signal.aborted) setAccess({ source, allowed: ok });
      });
    }
    function activate() { active = true; recheck(); }
    const observer = target && typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer?.disconnect();
      activate();
    }, { rootMargin: '160px' }) : null;
    if (observer && target) observer.observe(target);
    else activate();
    function resume() {
      if (!active || document.visibilityState !== 'visible') return;
      setAccess({ source, allowed: false });
      recheck();
    }
    function restore(event: PageTransitionEvent) { if (event.persisted) resume(); }
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', restore);
    return () => {
      observer?.disconnect();
      current?.abort();
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', restore);
    };
  }, [source, slot, upload]);
  return !upload || (access.source === source && access.allowed);
}
