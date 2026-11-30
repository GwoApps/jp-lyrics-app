'use client';

import { Link } from '@/components/navigation/ViewTransitions';
import { Search, UsersRound, X } from 'lucide-react';
import { useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import ArtistSortMenu from './ArtistSortMenu';
import { startArtistSortTransition } from './artist-sort-transition';
import { artistHref } from '@/lib/artists';
import { searchTerms } from '@/lib/search-normalize';
import { useI18n } from '@/lib/i18n';
import LazyArtistAvatar from './ArtistAvatar';
import { buildArtistDirectory, type ArtistDirectoryGroup, type ArtistDirectorySort } from './artist-directory-model';
import type { LibraryArtist } from './types';
import { useArtistIndexScroll } from './useArtistIndexScroll';
import { useArtistResource, validArtistList } from './useArtistResource';
import './artists.css';

const noArtists: readonly LibraryArtist[] = [];
const noGroups: readonly ArtistDirectoryGroup[] = [];
const indexTargetId = (label: string) => `artist-index-${label === '#' ? 'other' : label}`;
const indexButtonId = (label: string) => `${indexTargetId(label)}-button`;
const indexLang = (label: string) => /^[ぁ-ん]$/.test(label) ? 'ja' : undefined;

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
            <LazyArtistAvatar name={artist.name} />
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
  const { state, retry } = useArtistResource('/api/artists', validArtistList);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<ArtistDirectorySort>('name');
  const hasQuery = searchTerms(query).length > 0;
  const artists = state.status === 'ready' ? state.data.artists : noArtists;
  const directory = useMemo(() => buildArtistDirectory(artists, query, sort), [artists, query, sort]);
  const { currentLabel, navRef, groupsRef, jumpTo } = useArtistIndexScroll(directory.sort === 'name' ? directory.groups : noGroups);
  const [focusedIndex, setFocusedIndex] = useState<string>();
  const selectionPosition = directory.sort === 'name' ? directory.groups.findIndex(({ label }) => label === currentLabel) : -1;
  const activeIndex = directory.sort === 'name'
    ? directory.groups.find(({ label }) => label === focusedIndex)?.label ?? directory.groups[0]?.label
    : undefined;

  // The sort swap reshapes the whole directory, so it commits inside the view
  // transition (flushSync keeps React's update inside the captured frame).
  function changeSort(next: ArtistDirectorySort) {
    if (next === sort) return;
    startArtistSortTransition(document, document.querySelector('.artists-page'), () => flushSync(() => setSort(next)));
  }

  return (
    <div className="artists-page" data-artist-directory-state={state.status}>
      <header className="artists-heading">
        <h1>{t('artists.title')}</h1>
        {state.status === 'ready' && <span className="artists-meta">{t('artists.artistCount', { count: directory.count })}</span>}
      </header>
      <div className="artists-toolbar">
        <div className="artists-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label={t('artists.search')} placeholder={t('artists.search')} />
          {query && <button type="button" onClick={() => setQuery('')} aria-label={t('common.clear')}><X size={15} aria-hidden="true" /></button>}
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
              <button type="button" className="artists-button" onClick={hasQuery ? () => setQuery('') : retry}>{t(hasQuery ? 'common.clear' : 'common.reload')}</button>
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
