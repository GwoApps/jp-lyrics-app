import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSsrArtist, ssrArtistHref, SSR_ARTIST_SONG_LIMIT } from './ssr-artist.ts';

const song = (id: string, artist: string, is_public = 1, spotify_album: string | null = null) => ({
  id, title: `Song ${id}`, artist, is_public, spotify_album,
});

test('artist first paint keeps the credited name and only public matching songs', () => {
  const payload = buildSsrArtist({
    name: 'HACHI',
    songs: [
      song('1', 'HACHI'),
      song('2', 'HACHI, 其他'),
      song('3', 'OTHER', 1),
      song('4', 'HACHI', 0),
      song('5', ' hachi '),
    ],
  });
  assert.equal(payload?.name, 'HACHI');
  assert.equal(payload?.songCount, 3);
  assert.deepEqual(payload?.songs.map((entry) => entry.id), ['1', '2', '5']);
  assert.equal(payload?.truncated, false);
  assert.equal(payload?.songs[1].href, '/songs/2');
  assert.equal(payload?.songs[1].artist, 'HACHI, 其他');
});

test('public rows never leak private titles; unknown or empty artists yield no payload', () => {
  const privateOnly = buildSsrArtist({ name: 'HACHI', songs: [song('x', 'HACHI', 0)] });
  assert.equal(privateOnly, null);
  assert.equal(buildSsrArtist({ name: '  ', songs: [song('x', 'HACHI')] }), null);
  assert.equal(buildSsrArtist({ name: 'HACHI', songs: [] }), null);
});

test('viewer-scoped payload can include ACL-filtered private rows when publicOnly is false', () => {
  const payload = buildSsrArtist({
    name: 'DUSTCELL',
    songs: [song('p', 'DUSTCELL', 0), song('q', 'OTHER', 0)],
    publicOnly: false,
  });
  assert.deepEqual(payload?.songs.map((entry) => entry.id), ['p']);
  assert.equal(payload?.songCount, 1);
});

test('original spelling is preserved and the first paint is bounded', () => {
  const payload = buildSsrArtist({ name: 'hachi', songs: [song('1', 'HACHI')] });
  assert.equal(payload?.name, 'HACHI');
  const many = Array.from({ length: SSR_ARTIST_SONG_LIMIT + 3 }, (_, i) => song(String(i), 'HACHI'));
  const bounded = buildSsrArtist({ name: 'HACHI', songs: many });
  assert.equal(bounded?.songs.length, SSR_ARTIST_SONG_LIMIT);
  assert.equal(bounded?.songCount, SSR_ARTIST_SONG_LIMIT + 3);
  assert.equal(bounded?.truncated, true);
});

test('album is null when absent and hrefs percent-encode song ids', () => {
  const payload = buildSsrArtist({ name: 'X', songs: [{ ...song('a b', 'X'), title: '  ', spotify_album: '  ' }] });
  assert.equal(payload?.songs[0].album, null);
  assert.equal(payload?.songs[0].title, '—');
  assert.equal(payload?.songs[0].href, '/songs/a%20b');
  assert.equal(ssrArtistHref('稀羽 すう'), `/artists/${encodeURIComponent('稀羽 すう')}`);
});
