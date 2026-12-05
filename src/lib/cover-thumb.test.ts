import assert from 'node:assert/strict';
import test from 'node:test';
import { coverSrcSet, parseCoverWidth } from './cover-thumb.ts';

const cover = 'https://i.scdn.co/image/ab67616d00001e02ff9ca10b55ce82ae553c8228';

test('Spotify 300 px sources only gain a smaller candidate, never an invented upgrade', () => {
  assert.equal(coverSrcSet(cover), `${cover.replace('00001e02', '00004851')} 64w, ${cover} 300w`);
  assert.equal(coverSrcSet(cover.replace('00001e02', '00004851')), undefined);
});

test('only canonical Spotify album URLs and relative local upload URLs are transformed', () => {
  for (const source of [cover.replace('ab67616d', 'ab676161'), cover.replace('00001e02', '0000aabb'), cover + '?signature=z', cover.replace('https://i.scdn.co', 'https://i.scdn.co.example.com'), '//other.test/api/songs/id/cover-image', 'https://other.test/api/songs/id/cover-image', '/api/songs/id/cover-image/extra', '/api/songs/id/cover-image?w=96']) {
    assert.equal(coverSrcSet(source), undefined, source);
  }
});

test('custom thumbnail widths are a fixed allowlist, not arbitrary expensive resize requests', () => {
  for (const w of [96, 192, 384, 640]) assert.equal(parseCoverWidth(String(w)), w);
  for (const w of [null, '', '096', '1e2', '192.0', '99999', ' 96', '-96']) assert.equal(parseCoverWidth(w), null);
});
