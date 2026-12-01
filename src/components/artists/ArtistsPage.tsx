'use client';

import { Link } from '@/components/navigation/ViewTransitions';
import { useSearchParams } from 'next/navigation';
import { Search, UsersRound, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import ArtistSortMenu from './ArtistSortMenu';
import { startArtistSortTransition } from './artist-sort-transition';
import { artistHref } from '@/lib/artists';
import { searchTerms } from '@/lib/search-normalize';
import { useI18n } from '@/lib/i18n';
import DirectoryArtistAvatar from './ArtistAvatar';
import { createArtistDirectoryHistory, readArtistDirectoryFilters, writeArtistDirectoryUrl, type ArtistDirectoryFilters, type DirectoryHistoryPort } from './artist-directory-history';
import { buildArtistDirectory, type ArtistDirectoryGroup, type ArtistDirectorySort } from './artist-directory-model';
import type { LibraryArtist } from './types';
import { useArtistIndexScroll } from './useArtistIndexScroll';
import { useArtistResource, validArtistList } from './useArtistResource';
import { randomId } from '@/lib/random-id';
import './artists.css';

const noArtists: readonly LibraryArtist[] = [];
const noGroups: readonly ArtistDirectoryGroup[] = [];
const indexTargetId = (label: string) => `artist-index-${label === '#' ? 'other' : label}`;
const indexButtonId = (label: string) => `${indexTargetId(label)}-button`;
const indexLang = (label: string) => /^[ぁ-ん]$/.test(label) ? 'ja' : undefined;
const route = '/artists';
const browserPort: DirectoryHistoryPort = {
  read: () => typeof window === 'undefined'
    ? { pathname: '', state: null, scrollY: 0, href: '' }
    : { pathname: window.location.pathname, state: window.history.state, scrollY: window.scrollY, href: window.location.href },
  replace: (state, href) => {
    if (href) window.history.replaceState(state, '', href);
    else window.history.replaceState(state, '');
  },
};

function moveIndexFocus(event: KeyboardEvent<HTMLButtonElement>) {
  const button = event.currentTarget;
  const toolbar = button.parentElement;
  let next: Element | null | undefined;
  switch (event.key) {
    case 'ArrowDown': next = button.nextElementSibling ?? toolbar?.firstElementChild; break;
    case 'ArrowUp': next = button.previousElementSibling ?? toolbar?.lastElementChild; break;
    case 'Home': next = toolbar?.firstElementChild; break;
    case 'End': next = toolbar?.lastElementChild; break;
    default: return;
  }
  event.preventDefault();
  if (next instanceof HTMLButtonElement) next.focus();
}

function returnToIndex(event: KeyboardEvent<HTMLHeadingElement>, label: string) {
  if (event.key !== 'Tab' || !event.shiftKey) return;
  const button = document.getElementById(indexButtonId(label));
  if (!button) return;
  event.preventDefault();
  button.focus();
}

function ArtistGrid({ artists, label }: { artists: readonly LibraryArtist[]; label?: string }) {
  const { t } = useI18n();
  return (
    <ul className="artists-grid" aria-label={label}>
      {artists.map((artist) => (
        <li key={artist.name}>
          <Link href={artistHref(artist.name)} className="artist-card" prefetch={false}>
            <DirectoryArtistAvatar name={artist.name} hint={artist.portrait?.imageUrl} />
            <span className="artist-card-name">{artist.name}</span>
            <span className="artist-card-counts"><span>{t('home.songCount', { count: artist.songCount })}</span><span>{t('home.albumCount', { count: artist.albumCount })}</span></span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function ArtistsPage() {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const urlFilters = readArtistDirectoryFilters(new URLSearchParams(searchParams.toString()));
  const { state, retry } = useArtistResource('/api/artists', validArtistList);
  // The route is dynamic (the root layout reads cookies/headers), so the server
  // and first client render agree on the URL filters: no hydration mismatch.
  const [owner, setOwner] = useState(() => createArtistDirectoryHistory(browserPort, route, randomId('entry-'), urlFilters));
  const [filters, setFilters] = useState<ArtistDirectoryFilters>(owner.initialFilters);
  const { q: query, sort } = filters;
  const latest = useRef(filters);
  const restoring = useRef(true);
  const urlTimer = useRef(0);
  const hasQuery = searchTerms(query).length > 0;
  const artists = state.status === 'ready' ? state.data.artists : noArtists;
  const directory = useMemo(() => buildArtistDirectory(artists, query, sort), [artists, query, sort]);
  const { currentLabel, navRef, groupsRef, jumpTo } = useArtistIndexScroll(directory.sort === 'name' ? directory.groups : noGroups);
  const [focusedIndex, setFocusedIndex] = useState<string>();
  const selectionPosition = directory.sort === 'name' ? directory.groups.findIndex(({ label }) => label === currentLabel) : -1;
  const activeIndex = directory.sort === 'name'
    ? directory.groups.find(({ label }) => label === focusedIndex)?.label ?? directory.groups[0]?.label
    : undefined;

  const applyFilters = useCallback((next: ArtistDirectoryFilters) => {
    latest.current = next;
    setFilters(next);
  }, []);

  // Editing a filter replaces the current entry, never pushes one per keystroke.
  // The canonical URL is written into the entry as well, so a later back/forward
  // restores both the filter and the scroll coordinates saved with that entry.
  const writeUrl = useCallback((next: ArtistDirectoryFilters) => {
    if (typeof window === 'undefined') return;
    const canonical = writeArtistDirectoryUrl(window.location.href, next);
    // A single replaceState both swaps the URL and stores this entry's scroll.
    // Keeping Next's own state keys (done in the port) avoids a router round trip
    // that could drop the record or scroll the page back to the top.
    owner.save(next, window.scrollY, canonical);
  }, [owner]);
  const syncUrl = useCallback((next: ArtistDirectoryFilters) => {
    if (urlTimer.current) window.clearTimeout(urlTimer.current);
    urlTimer.current = window.setTimeout(() => {
      urlTimer.current = 0;
      writeUrl(next);
    }, 200);
  }, [writeUrl]);
  const cancelPendingUrl = useCallback(() => {
    if (!urlTimer.current) return;
    window.clearTimeout(urlTimer.current);
    urlTimer.current = 0;
  }, []);

  const updateQuery = useCallback((value: string) => {
    const next = { ...latest.current, q: value };
    applyFilters(next);
    syncUrl(next);
  }, [applyFilters, syncUrl]);

  useEffect(() => () => { if (urlTimer.current) window.clearTimeout(urlTimer.current); }, []);

  useEffect(() => {
    owner.attach();
    restoring.current = true;
    let frame = 0;
    const saveScroll = () => {
      if (restoring.current || frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        owner.save(latest.current, window.scrollY);
      });
    };
    const onPopState = () => {
      if (window.location.pathname !== route) return;
      cancelPendingUrl();
      const next = createArtistDirectoryHistory(browserPort, route, randomId('entry-'), readArtistDirectoryFilters(new URLSearchParams(window.location.search)));
      next.attach();
      latest.current = next.initialFilters;
      setFilters(next.initialFilters);
      setOwner(next);
    };
    const saveBeforeNavigation = () => owner.save(latest.current, window.scrollY);
    window.addEventListener('scroll', saveScroll, { passive: true });
    window.addEventListener('popstate', onPopState);
    window.addEventListener('pagehide', saveBeforeNavigation);
    return () => {
      window.removeEventListener('scroll', saveScroll);
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('pagehide', saveBeforeNavigation);
      window.cancelAnimationFrame(frame);
      // Never save in cleanup: Next may already have pushed the destination entry.
    };
  }, [owner, cancelPendingUrl]);

  useEffect(() => {
    if (state.status !== 'ready') return;
    // Wait for the fetched rows and the index toolbars to commit, then restore.
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => {
        if (!owner.isCurrent()) return;
        window.scrollTo({ top: owner.initialScroll, behavior: 'instant' });
        restoring.current = false;
      });
    });
    return () => { window.cancelAnimationFrame(first); window.cancelAnimationFrame(second); };
  }, [owner, state.status]);

  // The sort swap reshapes the whole directory, so it commits inside the view
  // transition (flushSync keeps React's update inside the captured frame).
  function changeSort(next: ArtistDirectorySort) {
    if (next === sort) return;
    const applied = { ...latest.current, sort: next };
    startArtistSortTransition(document, document.querySelector('.artists-page'), () => flushSync(() => {
      applyFilters(applied);
      syncUrl(applied);
    }));
  }

  return (
    <div className="artists-page" data-artist-directory-state={state.status}
      onClickCapture={(event) => {
        if ((event.target as Element).closest('a[href]')) {
          // Persist the scroll for this entry before the router pushes the detail
          // page. A pending filter URL is cancelled: the filter lives in state
          // and the history record, and will settle later if the edit finished.
          owner.save(latest.current, window.scrollY, writeArtistDirectoryUrl(window.location.href, latest.current));
          cancelPendingUrl();
        }
      }}>
      <header className="artists-heading">
        <h1>{t('artists.title')}</h1>
        {state.status === 'ready' && <span className="artists-meta">{t('artists.artistCount', { count: directory.count })}</span>}
      </header>
      <div className="artists-toolbar">
        <div className="artists-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={query} onChange={(event) => updateQuery(event.target.value)} aria-label={t('artists.search')} placeholder={t('artists.search')} />
          {query && <button type="button" onClick={() => updateQuery('')} aria-label={t('common.clear')}><X size="15" aria-hidden="true" /></button>}
        </div>
        <ArtistSortMenu value={sort} onChange={changeSort} />
      </div>
      {state.status === 'loading' && (
        <div role="status" className="artists-state">
          <p>{t('common.loading')}</p>
          <div className="artists-grid" aria-hidden="true">{Array.from({ length: 8 }, (_, index) => <div className="artist-skeleton" key={index}><span className="artist-avatar" /><span /></div>)}</div>
        </div>
      )}
      {state.status === 'error' && <div className="artists-state" role="alert"><p>{t('artists.loadError')}</p><button className="artists-button" type="button" onClick={retry}>{t('common.reload')}</button></div>}
      {state.status === 'ready' && (
        <div className="artists-directory-swap" key={directory.sort}>
          {directory.count === 0 ? (
            <div className="artists-state" role="status">
              <UsersRound size={28} aria-hidden="true" />
              <p>{t(hasQuery ? 'artists.noMatches' : 'artists.empty')}</p>
              <button type="button" className="artists-button" onClick={hasQuery ? () => updateQuery('') : retry}>{t(hasQuery ? 'common.clear' : 'common.reload')}</button>
            </div>
          ) : directory.sort === 'songCount' ? (
            <ArtistGrid artists={directory.artists} label={t('artists.title')} />
          ) : (
            <div className="artists-indexed">
              <nav ref={navRef} className="artists-index" aria-label={t('artists.index')}>
                <div className="artists-index-track">
                  {selectionPosition >= 0 && (
                    <div className="artists-index-selection-layer" aria-hidden="true">
                      <span className="artists-index-selection"
                        style={{ '--artists-index-position': selectionPosition } as CSSProperties} />
                    </div>
                  )}
                  <div role="toolbar" aria-orientation="vertical" aria-label={t('artists.index')}>
                    {directory.groups.map(({ label }) => (
                      <button type="button" key={label} id={indexButtonId(label)} lang={indexLang(label)} tabIndex={label === activeIndex ? 0 : -1}
                        aria-controls={indexTargetId(label)} aria-current={label === currentLabel ? 'location' : undefined}
                        aria-label={label === '#' ? `# · ${t('artists.indexOther')}` : undefined}
                        onFocus={() => setFocusedIndex(label)} onKeyDown={moveIndexFocus}
                        onClick={(event) => jumpTo(document.getElementById(indexTargetId(label)), label, event.detail > 0)}>
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </nav>
              <div ref={groupsRef} className="artists-groups">
                {directory.groups.map(({ label, artists }) => (
                  <section className="artists-group" key={label}>
                    <h2 className="artists-group-heading" id={indexTargetId(label)} lang={indexLang(label)} tabIndex={-1}
                      onKeyDown={(event) => returnToIndex(event, label)}>
                      {label === '#' ? `# · ${t('artists.indexOther')}` : label}
                    </h2>
                    <ArtistGrid artists={artists} />
                  </section>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
