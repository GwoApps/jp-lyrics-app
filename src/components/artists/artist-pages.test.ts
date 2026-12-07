import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { artistHref, artistKey, groupArtistAlbums, splitArtists } from '@/lib/artists';
import { formatDbDate, formatDbDateTime, parseDbTimestamp } from '@/lib/db-time';
import { matchesSearchTerms, matchesSongSearch, normalizeSearchText, searchTerms, songSearchText } from '@/lib/search-normalize';
import { buildSearchSnippet } from '@/lib/search-snippet';
import * as coverThumb from '@/lib/cover-thumb';
import { useUploadCoverAccess } from '@/hooks/useUploadCoverAccess';
import type { ArtistLibrary } from './types';
import * as artistDirectory from './artist-directory-model.ts';

const require = createRequire(import.meta.url);
const directory = dirname(fileURLToPath(import.meta.url));
const dictionary = JSON.parse(readFileSync(resolve(directory, '../../i18n/en.json'), 'utf8')) as Record<string, Record<string, string>>;
function t(key: string, values?: Record<string, string | number>) {
  const [namespace, name] = key.split('.');
  let result = dictionary[namespace]?.[name] ?? key;
  for (const [token, value] of Object.entries(values ?? {})) result = result.replace(`{${token}}`, String(value));
  return result;
}

/** Render real TSX and shared links; only navigation and the HTTP hook are replaced. */
function renderPage(file: string, resource: object, props: object = {}, search = '') {
  const cache = new Map<string, Record<string, unknown>>();
  const routeSearchParams = new URLSearchParams(search);
  function load(path: string): Record<string, unknown> {
    if (cache.has(path)) return cache.get(path)!;
    const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    }).outputText;
    const exports: Record<string, unknown> = {};
    cache.set(path, exports);
    const Link = (props: Record<string, unknown>) => {
      const attributes = { ...props };
      delete attributes.prefetch;
      return React.createElement('a', attributes);
    };
    runInNewContext(compiled, {
      exports,
      URLSearchParams,
      require: (specifier: string) => {
        if (specifier === 'next/link') return { __esModule: true, default: Link };
        if (specifier === 'next/navigation') return {
          useRouter: () => ({ replace: () => {} }),
          useSearchParams: () => routeSearchParams,
        };
        if (specifier === '@/components/navigation/ViewTransitions') return { Link, useTransitionRouter: () => ({ replace: () => {} }) };
        if (specifier === '@/lib/i18n') return { useI18n: () => ({ t, locale: 'en' }) };
        if (specifier === '@/lib/auth-session') return { useAuthSession: () => ({ session: { user: null } }), refreshAuthSession: () => Promise.resolve() };
        if (specifier === '@/components/home/FavoriteCategoriesDialog') return { __esModule: true, default: () => null };
        if (specifier === '@/components/SpotifyLoginButton') return { __esModule: true, default: (props: Record<string, unknown>) => React.createElement('button', props) };
        if (specifier === './ArtistProfileHeader') return { __esModule: true, default: ({ name }: { name: string }) => React.createElement('header', null, React.createElement('h1', null, name)) };
        if (specifier === '@/lib/db-time') return { formatDbDate, formatDbDateTime, parseDbTimestamp };
        if (specifier === '@/lib/artists') return { artistHref, artistKey, groupArtistAlbums, splitArtists };
        if (specifier === '@/lib/search-normalize') return { matchesSearchTerms, matchesSongSearch, normalizeSearchText, searchTerms, songSearchText };
        if (specifier === '@/lib/search-snippet') return { buildSearchSnippet };
        if (specifier === './useArtistResource') return { useArtistResource: () => ({ state: resource, retry: () => {} }) };
        if (specifier === './artist-directory-model') return artistDirectory;
        if (specifier === '@/components/ui/dropdown-menu') return load(resolve(directory, '../ui/dropdown-menu.tsx'));
        if (specifier.endsWith('.css')) return {};
        if (specifier === '@/components/ArtistLinks') return load(resolve(directory, '../ArtistLinks.tsx'));
        if (specifier === '@/components/CoverImage') return load(resolve(directory, '../CoverImage.tsx'));
        if (specifier === '../lib/cover-thumb.ts') return coverThumb;
        if (specifier === '../hooks/useUploadCoverAccess.ts') return { useUploadCoverAccess };
        if (specifier === './ArtistAvatar') return load(resolve(directory, 'ArtistAvatar.tsx'));
        if (specifier === './ArtistBackButton' || specifier === '@/components/artists/ArtistBackButton') return load(resolve(directory, 'ArtistBackButton.tsx'));
        if (specifier === './artist-profile-cache') return load(resolve(directory, 'artist-profile-cache.ts'));
        if (specifier === './artist-back-navigation') return load(resolve(directory, 'artist-back-navigation.ts'));
        if (specifier === './profile-queue') return { profileSourceHref: () => undefined, requestArtistProfile: () => Promise.resolve(null) };
        if (specifier === '@/lib/random-id' || specifier === '../../lib/random-id' || specifier === '../../lib/random-id.ts') return { randomId: (prefix = '') => `${prefix}${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}` };
      if (specifier.startsWith('./')) {
          const base = resolve(dirname(path), specifier);
          const target = [base, `${base}.ts`, `${base}.tsx`].find((candidate) => existsSync(candidate));
          if (target) return load(target);
        }
        return require(specifier);
      },
    });
    return exports;
  }
  const Component = load(resolve(directory, file)).default as React.ComponentType<object>;
  return renderToStaticMarkup(React.createElement(Component, props));
}

function assertNoNestedAnchors(html: string) {
  let depth = 0;
  for (const token of html.match(/<a\b[^>]*>|<\/a>/g) ?? []) {
    depth += token.startsWith('</') ? -1 : 1;
    assert.ok(depth >= 0 && depth <= 1, 'title and artist anchors are siblings');
  }
  assert.equal(depth, 0);
}

test('the artist sort menu keeps both orders on the shared menu primitive', () => {
  const source = readFileSync(resolve(directory, 'ArtistSortMenu.tsx'), 'utf8');
  assert.match(source, /from '@\/components\/ui\/dropdown-menu'/, 'sort reuses the shared menu primitive');
  assert.match(source, /artists\.sortByName/);
  assert.match(source, /artists\.sortBySongCount/);
  assert.match(source, /artists-sort-trigger/);
  assert.doesNotMatch(source, /<select\b/, 'no native select chrome');
  const css = readFileSync(resolve(directory, 'artists.css'), 'utf8');
  assert.doesNotMatch(css, /\.artists-sort\s*\{/, 'the native select rule is gone');
  assert.match(css, /\.artists-sort-trigger\[data-state='open'\] \.artists-sort-chevron \{ transform: rotate\(180deg\); \}/);
  // The fallback keyframes are gated by the path the switch actually took, not by
  // @supports: a supporting browser would otherwise replay them on top of the
  // native transition, and the animation would silently never run when the API
  // is unavailable at runtime.
  assert.match(css, /\.artists-page\[data-sort-motion='fallback'\] \.artists-directory-swap \{ animation: artists-directory-enter/);
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\)/);
});

test('artist directory is a linked grid without a grid/list switch or album thumbnails', () => {
  const html = renderPage('ArtistsPage.tsx', { status: 'ready', data: { artists: [{ name: 'AC/DC', songCount: 123, albumCount: 9 }] } });
  assert.match(html, /artists-grid/);
  assert.match(html, /href="\/artists\/AC%2FDC"/);
  assert.match(html, /123 songs/);
  assert.match(html, /9 albums/);
  assert.match(html, /type="search"/);
  // The sort control is app-styled around the shared menu primitive; a native
  // select would bring the OS picker chrome and no room for the switch motion.
  assert.doesNotMatch(html, /<select\b/);
  assert.doesNotMatch(html, /<option\b/);
  assert.doesNotMatch(html, /class="artists-sort-trigger"[^>]*aria-label=/, 'the visible label is the accessible name');
  assert.match(html, /class="artists-sort-trigger"[^>]*title="By artist name"/);
  assert.match(html, /class="artists-sort-label">By artist name</);
  assert.match(html, /artists-sort-chevron/);
  assert.match(html, /class="artists-directory-swap"/);
  assert.match(html, /<nav\b[^>]*aria-label="Artist name index"/);
  assert.match(html, /role="toolbar" aria-orientation="vertical"/);
  assert.equal((html.match(/class="artists-index-selection"/g) ?? []).length, 1);
  assert.match(html, /class="artists-index-selection-layer" aria-hidden="true"><span class="artists-index-selection" style="--artists-index-position:0"/);
  assert.match(html, /<button\b[^>]*tabindex="0"[^>]*aria-controls="artist-index-A"/);
  assert.match(html, /<button\b[^>]*aria-controls="artist-index-A"[^>]*aria-current="location"[^>]*><span>A<\/span><\/button>/);
  assert.match(html, /<h2\b[^>]*id="artist-index-A"[^>]*>A<\/h2>/);
  assert.match(html, /artist-avatar/);
  assert.doesNotMatch(html, /aria-pressed|List view|Grid view|<img/);
  assert.doesNotMatch(html, /<img[^>]+i\.scdn\.co/, 'directory cards use hints, not per-card profile images');
  assertNoNestedAnchors(html);
});

test('the artist directory seeds its query and sort from the URL', () => {
  const resource = { status: 'ready', data: { artists: [
    { name: 'Aimer', songCount: 40, albumCount: 4 },
    { name: 'Hikaru Utada', songCount: 10, albumCount: 2 },
  ] } };
  const queried = renderPage('ArtistsPage.tsx', resource, {}, 'q=aimer');
  assert.match(queried, /value="aimer"/);
  assert.match(queried, /class="artist-card-name">Aimer</);
  assert.doesNotMatch(queried, /class="artist-card-name">Hikaru Utada</);
  const sorted = renderPage('ArtistsPage.tsx', resource, {}, 'sort=songCount');
  assert.match(sorted, /class="artists-sort-label">By song count</);
  assert.doesNotMatch(sorted, /<nav\b[^>]*aria-label="Artist name index"/);
});

test('all local songs and album groups render, including title-equals-song singles', () => {
  const songs = Array.from({ length: 237 }, (_, index) => ({ id: `song-${index}`, title: `Local track ${index}`, artist: 'Aimer, AC/DC', spotify_album: `Album ${index}`, created_by_name: 'Test', is_public: 1, public_requested: 0, created_at: '', updated_at: '' }));
  const library: ArtistLibrary = {
    artist: { name: 'Aimer', songCount: songs.length, albumCount: songs.length },
    songs,
    albums: songs.map((song) => ({ key: song.id, title: song.title, artist: song.artist, coverUrl: null, songs: [song] })),
  };
  const html = renderPage('ArtistDetailPage.tsx', { status: 'ready', data: library }, { name: 'Aimer' });
  assert.match(html, /237 songs/);
  assert.match(html, /237 albums/);
  assert.equal((html.match(/class="artist-song-title"/g) ?? []).length, 474);
  assert.equal((html.match(/<details /g) ?? []).length, 237);
  assert.match(html, /Local track 236/);
  assert.match(html, /href="\/songs\/song-236"/);
  assert.match(html, /href="\/artists\/AC%2FDC"/);
  assert.match(html, /role="tablist"/);
  assert.equal((html.match(/role="tab"/g) ?? []).length, 2);
  assert.equal((html.match(/role="tabpanel"/g) ?? []).length, 2);
  assertNoNestedAnchors(html);
});

test('directory loading, failed and empty resources have localized accessible states', () => {
  const loading = renderPage('ArtistsPage.tsx', { status: 'loading' });
  assert.match(loading, /role="status"/);
  assert.match(loading, /Loading/);
  const error = renderPage('ArtistsPage.tsx', { status: 'error', notFound: false });
  assert.match(error, /role="alert"/);
  assert.match(error, /Could not load artists/);
  assert.match(error, /Try again/);
  const empty = renderPage('ArtistsPage.tsx', { status: 'ready', data: { artists: [] } });
  assert.match(empty, /No artists in your lyric library yet/);
  assert.match(empty, /Try again/);
});

test('directory paints cached portrait hints onto cards', () => {
  const html = renderPage('ArtistsPage.tsx', { status: 'ready', data: { artists: [{ name: 'Aimer', songCount: 6, albumCount: 2, portrait: { imageUrl: 'https://i.scdn.co/image/hint' } }] } });
  assert.match(html, /<img[^>]+src="https:\/\/i\.scdn\.co\/image\/hint"/);
});

test('artist names absent from the library show a localized 404 and directory link', () => {
  const html = renderPage('ArtistDetailPage.tsx', { status: 'error', notFound: true }, { name: 'Missing artist' });
  assert.match(html, /This artist is not in your lyric library/);
  assert.match(html, /href="\/artists"/);
  assert.match(html, /Try again/);
  assert.doesNotMatch(html, /role="tablist"/);
});
