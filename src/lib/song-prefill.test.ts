import test from 'node:test';
import assert from 'node:assert/strict';
import { buildManualCreateUrl, buildNewSongUrl, parseSpotifyTrackId, readSongPrefill } from './song-prefill.ts';

test('buildNewSongUrl preserves Spotify metadata for manual creation', () => {
  const url = buildNewSongUrl({
    title: 'アイドル / Live',
    artist: 'YOASOBI & Guest',
    spotifyTrackId: 'track-123',
    spotifyUri: 'spotify:track:track-123',
    spotifyAlbum: 'Album Name',
    spotifyDurationMs: 212345.4,
    coverUrl: 'https://i.scdn.co/image/example?size=large',
  });
  const query = new URL(url, 'https://example.test').searchParams;
  assert.deepEqual(readSongPrefill(query), {
    title: 'アイドル / Live',
    artist: 'YOASOBI & Guest',
    spotifyTrackId: 'track-123',
    spotifyUri: 'spotify:track:track-123',
    spotifyAlbum: 'Album Name',
    spotifyDurationMs: 212345,
    coverUrl: 'https://i.scdn.co/image/example?size=large',
  });
});

test('readSongPrefill ignores empty metadata and invalid duration', () => {
  const params = new URLSearchParams('title=Song&artist=&spotify_duration_ms=invalid');
  assert.deepEqual(readSongPrefill(params), {
    title: 'Song',
    artist: '',
    spotifyTrackId: undefined,
    spotifyUri: undefined,
    spotifyAlbum: undefined,
    spotifyDurationMs: undefined,
    coverUrl: undefined,
  });
});

test('buildManualCreateUrl only accepts server-provided lyrics-not-found metadata', () => {
  assert.equal(buildManualCreateUrl({ error: 'network_error' }), undefined);
  assert.equal(buildManualCreateUrl({ error: 'lyrics_not_found' }), undefined);
  const url = buildManualCreateUrl({
    error: 'lyrics_not_found',
    manual_create: {
      title: 'Server Canonical Title',
      artist: 'Server Artist',
      spotify_track_id: '4uLU6hMCjMI75M1A2tKUQC',
      spotify_uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC',
      spotify_album: 'Server Album',
      spotify_duration_ms: 213573,
      cover_url: 'https://i.scdn.co/image/server',
    },
  });
  assert.ok(url);
  const params = new URL(url, 'https://example.test').searchParams;
  assert.equal(params.get('title'), 'Server Canonical Title');
  assert.equal(params.get('artist'), 'Server Artist');
  assert.equal(params.get('spotify_track_id'), '4uLU6hMCjMI75M1A2tKUQC');
});


test('parseSpotifyTrackId accepts only Spotify track links/URIs', () => {
  const id = '4uLU6hMCjMI75M1A2tKUQC';
  assert.equal(parseSpotifyTrackId(`https://open.spotify.com/track/${id}?si=abc#x`), id);
  assert.equal(parseSpotifyTrackId(`https://open.spotify.com/intl-ja/track/${id}/`), id);
  assert.equal(parseSpotifyTrackId(`spotify:track:${id}`), id);
  for (const bad of [
    '', 'not a url', 'https://evil.test/track/' + id, 'https://open.spotify.com/album/' + id,
    'https://open.spotify.com/track/short', 'spotify:track:short', 'https://open.spotify.com/track/' + id + '/extra',
  ]) assert.equal(parseSpotifyTrackId(bad), undefined, bad);
});

test('readSongPrefill accepts a Web Share Target Spotify link', () => {
  const id = '4uLU6hMCjMI75M1A2tKUQC';
  const prefill = readSongPrefill(new URLSearchParams({
    title: 'アイドル - YOASOBI',
    text: `Listen to アイドル on Spotify: https://open.spotify.com/track/${id}?si=abc`,
    url: '',
  }));
  assert.equal(prefill.title, 'アイドル');
  assert.equal(prefill.artist, 'YOASOBI');
  assert.equal(prefill.spotifyTrackId, id);
  assert.equal(prefill.spotifyUri, `spotify:track:${id}`);
});

test('readSongPrefill ignores non-Spotify share targets and keeps their title', () => {
  const prefill = readSongPrefill(new URLSearchParams({
    title: 'Some Song',
    text: 'A note shared from another app',
    url: 'https://example.com/songs/123',
  }));
  assert.deepEqual(prefill, {
    title: 'Some Song', artist: '', spotifyTrackId: undefined, spotifyUri: undefined,
    spotifyAlbum: undefined, spotifyDurationMs: undefined, coverUrl: undefined,
  });
});

test('readSongPrefill never splits titles from internal prefill links', () => {
  const prefill = readSongPrefill(new URLSearchParams({ title: 'Song - Live', artist: 'Artist' }));
  assert.equal(prefill.title, 'Song - Live');
  assert.equal(prefill.artist, 'Artist');
});


test('readSongPrefill falls back to the text field when the shared title is the URL', () => {
  const id = '4uLU6hMCjMI75M1A2tKUQC';
  const shareUrl = `https://open.spotify.com/track/${id}`;
  const prefill = readSongPrefill(new URLSearchParams({ title: shareUrl, text: shareUrl, url: shareUrl }));
  assert.equal(prefill.title, id);
  assert.equal(prefill.spotifyTrackId, id);
});
