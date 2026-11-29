'use client';

import { useEffect, useState } from 'react';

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
  return { copies: withTitles(reply.entries), unsupported: false };
}

/** Remove one copy by its original URL, or all copies when url is omitted. */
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

/**
 * Song ids with an identity-scoped copy among Cache Storage keys (issue #566).
 * Matching the path + `__offline` value instead of rebuilding one exact URL
 * keeps both query variants (e.g. `translation_lang`) and foreign accounts
 * from producing wrong answers.
 */
export function offlineSongIdsFromKeys(keys: string[], identity: string): Set<string> {
  const ids = new Set<string>();
  for (const key of keys) {
    let url: URL;
    try { url = new URL(key, 'https://offline.invalid'); } catch { continue; }
    if (url.searchParams.get('__offline') !== identity) continue;
    const match = /^\/api\/songs\/([^/]+)$/.exec(url.pathname);
    if (match) ids.add(decodeURIComponent(match[1]));
  }
  return ids;
}

/**
 * Know whether a song's own payload is cached for offline reading, independently
 * of the list's first-paint cache (issue #566). Reports `null` until hydration
 * or when Cache Storage is unavailable; a false positive is impossible because
 * the key is the same identity-scoped URL the worker writes.
 */
export function useSongOfflineStatus(ids: string[]): Record<string, boolean | null> {
  const sortedIds = ids.slice().sort();
  const key = JSON.stringify(sortedIds);
  const [status, setStatus] = useState<Record<string, boolean | null>>({});

  useEffect(() => {
    if (!key) return;
    let generation = 0;
    let timer: number | undefined;
    const probe = (event?: Event) => {
      // An auth change may swap the account, so the memoized identity is stale.
      if (event?.type === 'jplrc:auth-session-updated') invalidateOfflineReads();
      const current = ++generation;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => { generation += 1; }, REQUEST_IDLE_MS);
      void (async () => {
        try {
          const identity = await currentIdentityCached();
          if (!identity || current !== generation || typeof caches === 'undefined') return;
          const cache = await caches.open(SONG_CACHE_NAME);
          const requests = await cache.keys();
          const cached = offlineSongIdsFromKeys(
            requests.map((request) => typeof request === 'string' ? request : request.url),
            identity,
          );
          const found: Record<string, boolean> = {};
          for (const id of (JSON.parse(key) as string[])) found[id] = cached.has(id);
          if (current === generation) setStatus(found);
        } catch {
          // Cache Storage may be blocked or unavailable: keep the unknown state.
        } finally {
          if (timer !== undefined) window.clearTimeout(timer);
        }
      })();
    };
    probe();
    // A song is first written on its detail page; the list needs to notice
    // when navigating back. Clearing copies must also revoke a stale badge.
    window.addEventListener('jplrc:auth-session-updated', probe);
    window.addEventListener(SONG_CACHE_CHANGED_EVENT, probe);
    return () => {
      generation += 1;
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener('jplrc:auth-session-updated', probe);
      window.removeEventListener(SONG_CACHE_CHANGED_EVENT, probe);
    };
  }, [key]);

  return status;
}
