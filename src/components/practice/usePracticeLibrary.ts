'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { alignmentKey, type AnalysisMode, type PracticeLibrary, type TrackKind } from '@/lib/practice/model';

type Change =
  | { kind: TrackKind; action: 'upload'; file: File; mode?: 'auto' | 'direct' }
  | { kind: 'original'; action: 'analyze'; mode: AnalysisMode }
  | { kind: TrackKind; action: 'remove' | 'retry' }
  | { kind: TrackKind; action: 'save'; offsetMs: number; confirm: boolean };

export function usePracticeLibrary(id: string, enabled = true) {
  const [library, setLibrary] = useState<PracticeLibrary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const path = '/api/songs/' + encodeURIComponent(id) + '/practice';
  const refresh = useCallback(async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      const response = await fetch(path, { cache: 'no-store', signal: controller.signal });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok) {
        setLibrary(data);
        setError(null);
      } else {
        if (response.status === 401 || response.status === 404) setLibrary(null);
        setError(response.status === 401 ? 'home.errorLoginRequired' : 'practice.loadError');
      }
    } catch {
      if (!controller.signal.aborted) setError('practice.loadError');
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }, [path]);

  useEffect(() => {
    if (!enabled) return;
    const requests = pending;
    const timer = window.setTimeout(refresh, 0);
    return () => {
      clearTimeout(timer);
      requests.current?.abort();
    };
  }, [enabled, refresh]);

  const analyzing = library?.original?.status === 'analyzing';
  useEffect(() => {
    if (!enabled || busy) return;
    const foreground = () => {
      if (!document.hidden && !pending.current) void refresh();
    };
    const timer = analyzing ? window.setInterval(foreground, 2000) : undefined;
    document.addEventListener('visibilitychange', foreground);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', foreground);
    };
  }, [enabled, analyzing, busy, refresh]);

  async function change(input: Change) {
    if (!library || busy) return false;
    const { kind, action } = input;
    const current = library[kind];
    const query = new URLSearchParams({ kind });
    if (current) query.set('version', current.version);
    const init: RequestInit = { method: { upload: 'PUT', save: 'PATCH', remove: 'DELETE', retry: 'POST', analyze: 'POST' }[action] };
    if (input.action === 'analyze' && current) {
      query.set('mode', input.mode);
      query.set('attempt', String(current.attempt));
      if (input.mode === 'paired' && library.backing) query.set('backing', library.backing.version);
    } else if (input.action === 'upload') {
      if (input.mode) query.set('mode', input.mode);
      init.headers = { 'x-audio-name': encodeURIComponent(input.file.name) };
      init.body = input.file;
    } else if (input.action === 'save' && current) {
      const confirm = input.confirm && library.original && kind === 'backing'
        ? alignmentKey(library.original, { ...current, offsetMs: input.offsetMs }) : null;
      init.body = JSON.stringify({ offsetMs: input.offsetMs, confirm });
      init.headers = { 'Content-Type': 'application/json' };
    }
    setBusy(true);
    setError(null);
    pending.current?.abort();
    try {
      const response = await fetch(path + '?' + query, init);
      if (response.status === 409) {
        await refresh();
        setError('practice.conflict');
        return false;
      }
      if (!response.ok) {
        if (response.status === 401 || response.status === 404) setLibrary(null);
        setError(response.status === 401 ? 'home.errorLoginRequired'
          : action === 'upload' ? 'practice.uploadError' : 'practice.saveError');
        return false;
      }
      setLibrary(await response.json());
      return true;
    } catch {
      setError(action === 'upload' ? 'practice.uploadError' : 'practice.saveError');
      return false;
    } finally { setBusy(false); }
  }

  return { library, busy, error, refresh, change };
}

export type ChangeTrack = ReturnType<typeof usePracticeLibrary>['change'];
