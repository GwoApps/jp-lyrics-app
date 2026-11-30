import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startArtistSortTransition } from './artist-sort-transition.ts';

function fakeDocument(options: { reducedMotion?: boolean; supportsViewTransition?: boolean } = {}) {
  const updates: Array<() => void> = [];
  const attributes = new Map<string, string>();
  const root = { setAttribute: (name: string, value: string) => { attributes.set(name, value); } } as unknown as Element;
  const doc = {
    defaultView: { matchMedia: () => ({ matches: Boolean(options.reducedMotion) }) },
    ...(options.supportsViewTransition === false
      ? {}
      : { startViewTransition: (update: () => void) => { updates.push(update); return {}; } }),
  } as unknown as Document;
  return { doc, root, attributes, updates };
}

test('a sort switch commits inside one native view transition', () => {
  const { doc, root, attributes, updates } = fakeDocument();
  let commits = 0;
  startArtistSortTransition(doc, root, () => { commits++; });
  assert.equal(commits, 0, 'the commit waits for the captured frame');
  assert.equal(updates.length, 1);
  assert.equal(attributes.get('data-sort-motion'), 'native', 'the CSS fallback stays off');
  updates[0]();
  assert.equal(commits, 1);
});

test('reduced motion and engines without view transitions commit synchronously', () => {
  const reduced = fakeDocument({ reducedMotion: true });
  let reducedCommits = 0;
  startArtistSortTransition(reduced.doc, reduced.root, () => { reducedCommits++; });
  assert.equal(reducedCommits, 1);
  assert.equal(reduced.updates.length, 0, 'no transition is started for reduced motion');
  assert.equal(reduced.attributes.get('data-sort-motion'), 'fallback', 'the CSS fallback carries the motion');

  const unsupported = fakeDocument({ supportsViewTransition: false });
  let unsupportedCommits = 0;
  startArtistSortTransition(unsupported.doc, unsupported.root, () => { unsupportedCommits++; });
  assert.equal(unsupportedCommits, 1);
  assert.equal(unsupported.attributes.get('data-sort-motion'), 'fallback');
});

test('a document without a default view still applies the switch', () => {
  const doc = { startViewTransition: () => assert.fail('no view is available to animate') } as unknown as Document;
  let commits = 0;
  startArtistSortTransition(doc, null, () => { commits++; });
  assert.equal(commits, 1);
});
