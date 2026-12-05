import assert from 'node:assert/strict';
import test from 'node:test';
import { checkUploadCoverAccess, coverRequestUrl, coverSrcSet, parseCoverWidth } from './cover-thumb.ts';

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

test('versioning accepts encoded and dotted IDs without altering old explicit widths', () => {
  for (const id of ['song.1', '%E6%AD%8C', 'hello%20world']) {
    const url = `/api/songs/${id}/cover-image?ext=png&w=96`;
    assert.equal(coverRequestUrl(url), `${url}&cv=2`);
  }
  for (const url of ['//example.test/api/songs/id/cover-image', '/api/songs/../cover-image', '/api/songs/%2E/cover-image', '/api/songs/a%2Fb/cover-image']) {
    assert.equal(coverRequestUrl(url), url);
  }
});

test('each upload display checks the origin without caching a prior allow', async (t) => {
  const source = '/api/songs/old.track/cover-image?v=7';
  let count = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    assert.equal(url, `${source}&cv=2&access=1`);
    assert.equal(init?.method, 'HEAD');
    assert.equal(init?.cache, 'no-store');
    return new Response(null, { status: ++count === 1 ? 200 : 404 });
  });
  assert.equal(await checkUploadCoverAccess(source), true);
  assert.equal(await checkUploadCoverAccess(source), false);
  assert.equal(await checkUploadCoverAccess(cover), true);
  assert.equal(count, 2);
});
