/**
 * Issue #720 — `/artists/[name]` first paint must use the same session viewer
 * as `/api/artists/[name]`, while share/OG metadata stays anonymous-only.
 * The module is loaded with stubs because React `cache()` requires a request
 * context; the SQL ACL itself is covered by artist-library.test.ts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('./artist-page-data.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;

type Song = { id: string; title: string; artist: string; is_public: number };
type Viewer = { email: string; isAdmin?: boolean } | null;

const publicSongs: Song[] = [
  { id: 'public', title: 'Public song', artist: 'Shared', is_public: 1 },
];
const privateSongs: Song[] = [
  { id: 'private', title: 'Private song', artist: 'DUSTCELL', is_public: 0 },
];

function load(viewer: Viewer, publicList: Song[], viewerList: Song[] = publicList) {
  const exports: { loadArtistPageData?: (name: string, viewer?: Viewer) => Promise<{
    name: string; imageUrl: string | null; ssr: unknown; publicVisible: boolean;
  }> } = {};
  let profileCalls = 0;
  runInNewContext(compiled, {
    exports,
    require: (specifier: string) => {
      if (specifier === 'react') return { cache: (fn: unknown) => fn };
      if (specifier === '@/lib/db') return { getDB: () => ({}) };
      if (specifier === '@/lib/auth') {
        return { getAuthUserFromCookies: async () => viewer };
      }
      if (specifier === '@/lib/ssr-artist') return require('./ssr-artist.ts');
      if (specifier === '@/lib/artist-library') {
        return { listVisibleArtistSongs: async (_db: unknown, who: Viewer) => who ? viewerList : publicList };
      }
      if (specifier === '@/lib/artist-profile-server') {
        return { getManagedArtistProfile: async () => { profileCalls += 1; return { imageUrl: null }; } };
      }
      if (specifier === '@/components/artists/profile-presentation') {
        return { safeArtistExternalHref: () => null };
      }
      return require(specifier);
    },
  });
  return { exports, profileCalls: () => profileCalls };
}

test('owner sees private artist first paint; anonymous does not and gets no OG card', async () => {
  const loadOwner = load({ email: 'spotify:me' }, [], privateSongs).exports.loadArtistPageData!;
  const ownerData = await loadOwner('DUSTCELL', { email: 'spotify:me' });
  assert.ok(ownerData.ssr);
  assert.deepEqual((ownerData.ssr as { songs: { id: string }[] }).songs.map((s) => s.id), ['private']);
  assert.equal(ownerData.publicVisible, false);

  const anon = load(null, publicSongs).exports.loadArtistPageData!;
  const anonData = await anon('DUSTCELL');
  assert.equal(anonData.ssr, null);
  assert.equal(anonData.publicVisible, false);
});

test('public songs stay public for anonymous viewers and enable share metadata', async () => {
  const { exports, profileCalls } = load(null, publicSongs);
  const data = await exports.loadArtistPageData!('Shared');
  assert.ok(data.ssr);
  assert.deepEqual((data.ssr as { songs: { id: string }[] }).songs.map((s) => s.id), ['public']);
  assert.equal(data.publicVisible, true);
  assert.equal(profileCalls(), 1);
  // A private artist never triggers a public portrait lookup.
  // Explicit anonymous read (used by generateMetadata) never returns private
  // songs, even while the page render for the same viewer does.
  const privateLoad = load({ email: 'spotify:me' }, [], privateSongs);
  const metadataData = await privateLoad.exports.loadArtistPageData!('DUSTCELL', null);
  assert.equal(metadataData.ssr, null);
  assert.equal(metadataData.publicVisible, false);
  assert.equal(privateLoad.profileCalls(), 0);
});
