'use client';

import { OFFLINE_IDENTITY_HEADER } from './offline-identity';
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
  return reply?.removed ?? 0;
}

/** Format a byte estimate with a unit the reader can compare at a glance. */
export function formatOfflineSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
