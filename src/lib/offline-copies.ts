'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';

import { OFFLINE_IDENTITY_HEADER, SONG_CACHE_NAME } from './offline-identity';
import { getCachedSongs, type CachedSongListItem } from './song-list-cache';

export interface OfflineCopy {
  id: string;
  url: string;
  /** Response bytes when the browser publishes Content-Length, otherwise 0. */
  bytes: number;
  /** Display name resolved from the session song list; falls back to the id. */
  title: string;
}

export interface OfflineCopiesResult {
  copies: OfflineCopy[];
  /** True when Cache Storage / the service worker is unavailable or failed. */
  unsupported: boolean;
}

interface OfflineCopyEntry {
  id: string;
  url: string;
  bytes: number;
}

/** Merge worker entries by song id so one row represents one song. */
function groupBySong(copies: OfflineCopyEntry[]): OfflineCopyEntry[] {
  const grouped = new Map<string, OfflineCopyEntry>();
  for (const copy of copies) {
    if (!copy.id) continue;
    const current = grouped.get(copy.id);
    if (current) {
      current.bytes += copy.bytes;
    } else {
      grouped.set(copy.id, { ...copy });
    }
  }
  return [...grouped.values()].sort((a, b) => a.id.localeCompare(b.id));
}

type Reply =
  | { type: 'OFFLINE_COPIES'; entries: OfflineCopyEntry[] }
  | { type: 'OFFLINE_COPIES_CLEARED'; removed: number };

/** Same non-reversible identity the worker stores; never a raw cookie. */
async function currentIdentity(): Promise<string | null> {
  try {
    const response = await fetch('/api/me', { cache: 'no-store' });
    return response.headers.get(OFFLINE_IDENTITY_HEADER);
  } catch {
    return null;
  }
}

function worker(): ServiceWorker | null {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  return navigator.serviceWorker.controller;
}

async function requestWorker<T extends Reply['type']>(type: string, expected: T, extra: Record<string, unknown> = {}) {
  const target = worker();
  const port = typeof MessageChannel === 'undefined' ? null : new MessageChannel();
  if (!target || !port) return null;
  const { port1, port2 } = port;
  return new Promise<Extract<Reply, { type: T }> | null>((resolve) => {
    let settled = false;
    const finish = (value: Extract<Reply, { type: T }> | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      port1.close();
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), 3000);
    port1.onmessage = (event: MessageEvent<Reply>) => {
      if (event.data?.type === expected) finish(event.data as Extract<Reply, { type: T }>);
    };
    target.postMessage({ type, ...extra, replyTo: port2 }, [port2]);
  });
}

function withTitles(copies: OfflineCopyEntry[]): OfflineCopy[] {
  // The worker only sees request URLs, so titles come from the session song
  // list the library already caches. Detail pages bypass it; keep the id.
  const known = new Map<string, string>();
  for (const song of getCachedSongs<CachedSongListItem>() ?? []) {
    if (song.id && song.title) known.set(song.id, song.title);
  }
  return copies.map((copy) => ({ ...copy, title: known.get(copy.id) ?? copy.id }));
}

/** List the current account's offline copies through the service worker. */
export async function listOfflineCopies(): Promise<OfflineCopiesResult> {
  if (!(await currentIdentity())) return { copies: [], unsupported: true };
  const reply = await requestWorker('LIST_OFFLINE_COPIES', 'OFFLINE_COPIES');
  if (!reply) return { copies: [], unsupported: true };
  return { copies: withTitles(groupBySong(reply.entries)), unsupported: false };
}

/** Remove one song's copies (all query variants), or all copies when url is omitted. */
export async function clearOfflineCopies(url?: string): Promise<number> {
  const reply = await requestWorker('CLEAR_OFFLINE_COPIES', 'OFFLINE_COPIES_CLEARED', url ? { url } : {});
  const removed = reply?.removed ?? 0;
  if (removed > 0) {
    // The list/detail badges must stop claiming a copy that was just removed.
    window.dispatchEvent(new Event(SONG_CACHE_CHANGED_EVENT));
  }
  return removed;
}

/** Format a byte estimate with a unit the reader can compare at a glance. */
export function formatOfflineSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Fired after a mutation so mounted badge readers can re-probe the cache. */
const SONG_CACHE_CHANGED_EVENT = 'jplrc:song-cache-changed';

const REQUEST_IDLE_MS = 5000;

function browserIsOffline() {
  return navigator.onLine === false;
}

function subscribeNetworkStatus(listener: () => void) {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

export function useIsOffline() {
  return useSyncExternalStore(subscribeNetworkStatus, browserIsOffline, () => false);
}

/** Decode the identity header once for multiple readers without extra /api/me requests. */
let identityPromise: Promise<string | null> | null = null;
function currentIdentityCached(): Promise<string | null> {
  if (!identityPromise) identityPromise = currentIdentity();
  return identityPromise;
}

/** Re-read identity+cache after an auth change or a cache mutation. */
export function invalidateOfflineReads() {
  identityPromise = null;
}

/** Identity-scoped song copies; the list needs the initial, unparameterized request. */
export function offlineSongIdsFromKeys(keys: string[], identity: string, { defaultRequestOnly = false } = {}): Set<string> {
  const ids = new Set<string>();
  for (const key of keys) {
    let url: URL;
    try { url = new URL(key, 'https://offline.invalid'); } catch { continue; }
    if (url.searchParams.get('__offline') !== identity) continue;
    if (defaultRequestOnly && url.search !== `?__offline=${encodeURIComponent(identity)}`) continue;
    const match = /^\/api\/songs\/([^/]+)$/.exec(url.pathname);
    if (match) ids.add(decodeURIComponent(match[1]));
  }
  return ids;
}

/**
 * Know whether a song's own payload is cached for offline reading, independently
 * of the list's first-paint cache (issue #566). Missing entries mean unknown.
 */
export function useSongOfflineStatus(ids: string[], { defaultRequestOnly = false } = {}): Record<string, boolean | null> {
  const key = ids.length ? JSON.stringify(ids.slice().sort()) : '';
  const [status, setStatus] = useState<Record<string, boolean | null>>({});

  useEffect(() => {
    if (!key) return;
    let generation = 0;
    let timer: number | undefined;
    const probe = (event?: Event) => {
      // An auth change may swap the account, so the memoized identity is stale.
      if (event?.type === 'jplrc:auth-session-updated' || event?.type === 'online') invalidateOfflineReads();
      const current = ++generation;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => { generation += 1; }, REQUEST_IDLE_MS);
      void (async () => {
        try {
          if (typeof caches === 'undefined') return;
          const cache = await caches.open(SONG_CACHE_NAME);
          // `/api/me` is network-only. Offline, use the same persisted identity
          // marker the worker uses to select the song payload it can serve.
          const identity = browserIsOffline()
            ? await (await cache.match('/__identity__'))?.text()
            : await currentIdentityCached();
          if (current !== generation) return;
          if (!identity) {
            setStatus({});
            return;
          }
          const requests = await cache.keys();
          const cached = offlineSongIdsFromKeys(
            requests.map((request) => typeof request === 'string' ? request : request.url),
            identity,
            { defaultRequestOnly },
          );
          const found: Record<string, boolean> = {};
          for (const id of (JSON.parse(key) as string[])) found[id] = cached.has(id);
          if (current === generation) setStatus(found);
        } catch {
          // Cache Storage may be blocked or unavailable: keep the unknown state.
        } finally {
          if (current === generation && timer !== undefined) window.clearTimeout(timer);
        }
      })();
    };
    const onWorkerMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'OFFLINE_CACHE_CHANGED') return;
      setStatus({});
      probe();
    };
    const serviceWorker = navigator.serviceWorker;
    serviceWorker?.addEventListener('message', onWorkerMessage);
    probe();
    // A song is first written on its detail page; the list needs to notice
    // when navigating back. Clearing copies must also revoke a stale badge.
    window.addEventListener('jplrc:auth-session-updated', probe);
    window.addEventListener(SONG_CACHE_CHANGED_EVENT, probe);
    window.addEventListener('offline', probe);
    window.addEventListener('online', probe);
    return () => {
      generation += 1;
      if (timer !== undefined) window.clearTimeout(timer);
      serviceWorker?.removeEventListener('message', onWorkerMessage);
      window.removeEventListener('jplrc:auth-session-updated', probe);
      window.removeEventListener(SONG_CACHE_CHANGED_EVENT, probe);
      window.removeEventListener('offline', probe);
      window.removeEventListener('online', probe);
    };
  }, [key, defaultRequestOnly]);

  return status;
}
