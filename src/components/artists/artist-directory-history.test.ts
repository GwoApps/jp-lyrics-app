import assert from 'node:assert/strict';
import test from 'node:test';
import {
  artistDirectoryHistoryKey,
  createArtistDirectoryHistory,
  readArtistDirectoryFilters,
  writeArtistDirectoryUrl,
  type DirectoryHistoryPort,
} from './artist-directory-history.ts';

const route = '/artists';
type Location = { pathname: string; state: Record<string, unknown>; scrollY: number; href: string };

function harness(pathname = route) {
  let current: Location = {
    pathname,
    state: { __NA: true, tree: ['next-router-tree'], unrelated: 7 },
    scrollY: 0,
    href: `https://example.com${pathname}`,
  };
  let writes = 0;
  const port: DirectoryHistoryPort = {
    read: () => current,
    replace: (state, href) => {
      current = { ...current, state, href: href ?? current.href };
      writes++;
    },
  };
  return {
    port,
    get current() { return current; },
    get writes() { return writes; },
    navigate: (value: Location) => { current = value; },
  };
}

test('query and non-default sort live in the URL; defaults and unrelated params are preserved', () => {
  assert.deepEqual(readArtistDirectoryFilters(new URLSearchParams('q=ha&sort=songCount')), { q: 'ha', sort: 'songCount' });
  assert.deepEqual(readArtistDirectoryFilters(new URLSearchParams('sort=bogus')), { q: '', sort: 'name' });
  assert.equal(
    writeArtistDirectoryUrl('https://example.com/artists?sort=songCount&spotify=connected#top', { q: 'a b', sort: 'name' }),
    'https://example.com/artists?spotify=connected&q=a+b#top',
  );
  assert.equal(
    writeArtistDirectoryUrl('https://example.com/artists?q=old', { q: '', sort: 'songCount' }),
    'https://example.com/artists?sort=songCount',
  );
});

test('a captured entry owns its scroll and filters without losing Next history metadata', () => {
  const browser = harness();
  const entry = createArtistDirectoryHistory(browser.port, route, 'first', { q: 'ha', sort: 'songCount' });
  assert.equal(browser.writes, 0, 'construction is read-only');
  assert.equal(entry.attach(), true);
  assert.equal(entry.save({ q: 'ha', sort: 'songCount' }, 580, 'https://example.com/artists?q=ha&sort=songCount'), true);
  assert.deepEqual(browser.current.state.tree, ['next-router-tree']);
  assert.equal(browser.current.state.__NA, true);
  assert.equal(browser.current.state.unrelated, 7);
  const record = browser.current.state[artistDirectoryHistoryKey] as Record<string, unknown>;
  assert.equal(record.q, 'ha');
  assert.equal(record.scrollY, 580);
  assert.equal(JSON.stringify(browser.current.state).includes('songs":['), false);

  const restored = createArtistDirectoryHistory(browser.port, route, 'unused', { q: '', sort: 'name' });
  assert.deepEqual(restored.initialFilters, { q: 'ha', sort: 'songCount' });
  assert.equal(restored.initialScroll, 580);
});

test('back from a detail page restores that directory entry, not an older or newer one', () => {
  const browser = harness();
  const original = createArtistDirectoryHistory(browser.port, route, 'first', { q: '', sort: 'name' });
  original.attach();
  original.save({ q: 'ha', sort: 'name' }, 240);
  const savedState = browser.current.state;

  browser.navigate({ pathname: '/artists/Aimer', state: { __NA: true }, scrollY: 0, href: 'https://example.com/artists/Aimer' });
  assert.equal(original.isCurrent(), false, 'a delayed restore must not target the detail page');
  assert.equal(original.save({ q: 'ha', sort: 'name' }, 999), false);
  assert.deepEqual(browser.current.state, { __NA: true });

  browser.navigate({ pathname: route, state: savedState, scrollY: 0, href: 'https://example.com/artists?q=ha' });
  const back = createArtistDirectoryHistory(browser.port, route, 'second', { q: '', sort: 'name' });
  assert.deepEqual(back.initialFilters, { q: 'ha', sort: 'name' });
  assert.equal(back.initialScroll, 240);
});

test('a different history entry or route cannot be overwritten by a stale owner', () => {
  const browser = harness();
  const old = createArtistDirectoryHistory(browser.port, route, 'first', { q: '', sort: 'name' });
  old.attach();
  old.save({ q: 'keep', sort: 'songCount' }, 100);

  browser.navigate({ pathname: route, state: { entryId: 'second' }, scrollY: 0, href: 'https://example.com/artists' });
  assert.equal(old.isCurrent(), false);
  assert.equal(old.save({ q: '', sort: 'name' }, 0), false);
  assert.deepEqual(browser.current.state, { entryId: 'second' });

  browser.navigate({ ...browser.current, pathname: '/songs/a' });
  assert.equal(old.isCurrent(), false);
});
