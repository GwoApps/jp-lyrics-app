import type { ArtistDirectorySort } from './artist-directory-model';

/** Per-entry directory state lives in history.state; filters themselves are the URL. */
export const artistDirectoryHistoryKey = '__jplrcArtistDirectoryV1';

export type ArtistDirectoryFilters = { q: string; sort: ArtistDirectorySort };

export type DirectoryHistoryPort = {
  read: () => { pathname: string; state: unknown; scrollY: number; href: string };
  replace: (state: Record<string, unknown>, href?: string) => void;
};

type DirectoryRecord = ArtistDirectoryFilters & { route: string; entryId: string; scrollY: number };

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const scrollValue = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0;
const sortValue = (value: unknown): ArtistDirectorySort => value === 'songCount' ? 'songCount' : 'name';

/** Only the two URL-backed filters are read; any other param is left untouched. */
export function readArtistDirectoryFilters(params: URLSearchParams): ArtistDirectoryFilters {
  return { q: params.get('q') ?? '', sort: sortValue(params.get('sort')) };
}

/** Replace q/sort in place so unrelated params (OAuth notices, future flags) survive. */
export function writeArtistDirectoryUrl(href: string, filters: ArtistDirectoryFilters): string {
  const hashAt = href.indexOf('#');
  const hash = hashAt >= 0 ? href.slice(hashAt) : '';
  const base = hashAt >= 0 ? href.slice(0, hashAt) : href;
  const queryAt = base.indexOf('?');
  const path = queryAt >= 0 ? base.slice(0, queryAt) : base;
  const params = new URLSearchParams(queryAt >= 0 ? base.slice(queryAt + 1) : '');
  if (filters.q) params.set('q', filters.q);
  else params.delete('q');
  if (filters.sort === 'songCount') params.set('sort', 'songCount');
  else params.delete('sort');
  const search = params.toString();
  return `${path}${search ? `?${search}` : ''}${hash}`;
}

function recordFrom(state: unknown, route: string): DirectoryRecord | null {
  const value = object(object(state)[artistDirectoryHistoryKey]);
  if (value.route !== route || typeof value.entryId !== 'string') return null;
  return {
    route,
    entryId: value.entryId,
    q: typeof value.q === 'string' ? value.q : '',
    sort: sortValue(value.sort),
    scrollY: scrollValue(value.scrollY),
  };
}

/** A captured entry owns writes only while its route and entry token still match. */
export function createArtistDirectoryHistory(port: DirectoryHistoryPort, route: string, newEntryId: string, fallback: ArtistDirectoryFilters) {
  const initial = port.read();
  const restored = initial.pathname === route ? recordFrom(initial.state, route) : null;
  const entryId = restored?.entryId ?? newEntryId;
  const initialFilters: ArtistDirectoryFilters = restored ? { q: restored.q, sort: restored.sort } : fallback;
  const initialScroll = restored?.scrollY ?? 0;
  const write = (filters: ArtistDirectoryFilters, scrollY: number, href?: string) => {
    const current = port.read();
    // Preserve Next's own history keys; only this entry's record is replaced.
    port.replace({ ...object(current.state), [artistDirectoryHistoryKey]: {
      route, entryId, q: filters.q, sort: filters.sort, scrollY: scrollValue(scrollY),
    } }, href);
  };
  const isCurrent = () => {
    const current = port.read();
    return current.pathname === route && recordFrom(current.state, route)?.entryId === entryId;
  };
  return {
    initialFilters, initialScroll, isCurrent,
    attach() {
      const current = port.read();
      if (current.pathname !== route) return false;
      const existing = recordFrom(current.state, route);
      if (existing) return existing.entryId === entryId;
      try { write(initialFilters, initialScroll); return true; }
      catch { return false; }
    },
    save(filters: ArtistDirectoryFilters, scrollY: number, href?: string) {
      const current = port.read();
      if (current.pathname !== route || recordFrom(current.state, route)?.entryId !== entryId) return false;
      try { write(filters, scrollY, href); return true; }
      catch { return false; }
    },
  };
}
