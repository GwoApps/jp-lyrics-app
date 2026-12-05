import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as coverThumb from './cover-thumb.ts';
import * as songVisibility from './song-visibility.ts';

const source = ts.transpileModule(readFileSync('src/app/api/songs/[id]/cover-image/route.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
}).outputText;

function fixture() {
  type Handler = (req: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
  const exports: { GET?: Handler; HEAD?: Handler } = {};
  const song = { isPublic: 1, createdBy: 'owner' };
  const state = { canResize: true, original: Uint8Array.of(1, 2, 3).buffer, reads: 0 };
  runInNewContext(source, {
    exports, URL, Headers, Uint8Array, crypto,
    require(name: string) {
      if (name === 'next/server') return { NextResponse: Response };
      if (name === '@/lib/db') {
        const query = { from: () => query, where: () => query, get: async () => song };
        return { eq: () => null, schema: { songs: {} }, getDB: () => ({ select: () => query }) };
      }
      if (name === '@/lib/auth') return {
        getAuthUser: async (req: Request) => req.headers.has('x-test-owner') ? { id: 'owner', isAdmin: false } : null,
      };
      if (name === '@/lib/song-visibility') return songVisibility;
      if (name === '@/lib/cover-thumb') return coverThumb;
      if (name === '@/lib/cover-store') return {
        getCover: async () => { state.reads++; return { bytes: state.original, mime: 'image/png' }; },
      };
      if (name === '@/lib/cover-resize') return {
        resizeCover: async () => state.canResize ? { bytes: Uint8Array.of(4).buffer, mime: 'image/webp' } : null,
      };
      if (name === 'path') return path;
      if (name === 'fs/promises') return {};
      throw Error(`Unexpected route import: ${name}`);
    },
  });
  const get = (suffix: string, headers?: HeadersInit) => exports.GET!(
    new Request(`https://example.test/api/songs/song/cover-image?v=7${suffix}`, { headers }),
    { params: Promise.resolve({ id: 'song' }) },
  );
  const head = (headers?: HeadersInit) => exports.HEAD!(
    new Request('https://example.test/api/songs/song/cover-image?access=1', { method: 'HEAD', headers }),
    { params: Promise.resolve({ id: 'song' }) },
  );
  return { song, state, get, head };
}

for (const suffix of ['', '&w=96', '&cv=2', '&cv=2&w=96&variant=square']) {
  test(`cover revalidates before serving cached bytes after a visibility change (${suffix || 'original'})`, async () => {
    const { song, state, get } = fixture();
    const cold = await get(suffix);
    assert.equal(cold.status, 200);
    assert.equal(cold.headers.get('cache-control'), 'private, no-cache');
    const etag = cold.headers.get('etag');
    assert.ok(etag);
    const conditional = { 'if-none-match': etag };
    const warm = await get(suffix, conditional);
    assert.equal(warm.status, 304);
    assert.equal(warm.headers.get('etag'), etag);
    assert.equal(warm.headers.get('cache-control'), 'private, no-cache');
    assert.equal((await warm.arrayBuffer()).byteLength, 0);
    song.isPublic = 0;
    const reads = state.reads;
    const denied = await get(suffix, conditional);
    assert.equal(denied.status, 404);
    assert.equal(denied.headers.get('cache-control'), 'private, no-store');
    assert.equal(denied.headers.get('etag'), null);
    assert.equal(state.reads, reads, 'ACL is checked before reading the image or comparing a validator');
    const owner = await get(suffix, { ...conditional, 'x-test-owner': '1' });
    assert.equal(owner.status, 200);
    assert.equal(owner.headers.get('cache-control'), 'private, no-store');
    assert.equal(owner.headers.get('etag'), null);
  });
}

test('a candidate that cannot meet its width fails, while old links keep their original fallback', async () => {
  const { state, get } = fixture();
  const oldVariant = await get('&w=96');
  const etag = oldVariant.headers.get('etag');
  assert.ok(etag);
  state.canResize = false;
  const incompatible = await get('&cv=2&w=96&variant=square', { 'if-none-match': etag });
  assert.equal(incompatible.status, 404);
  assert.equal(incompatible.headers.get('cache-control'), 'private, no-store');
  const legacy = await get('&cv=2&w=96', { 'if-none-match': etag });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.headers.get('content-type'), 'image/png');
  assert.notEqual(legacy.headers.get('etag'), etag);
  assert.deepEqual(new Uint8Array(await legacy.arrayBuffer()), new Uint8Array(state.original));
});

test('conditional requests distinguish a wildcard field from commas inside a quoted tag', async () => {
  const { get } = fixture();
  const etag = (await get('')).headers.get('etag');
  assert.ok(etag);
  assert.equal((await get('', { 'if-none-match': '* ' })).status, 304);
  assert.equal((await get('', { 'if-none-match': `"other,tag", W/${etag}` })).status, 304);
  assert.equal((await get('', { 'if-none-match': '"unmatched,*,tag"' })).status, 200);
  assert.equal((await get('', { 'if-none-match': `*, ${etag}` })).status, 200);
});

test('display authorization never stores a decision or reads image bytes', async () => {
  const { head, song, state } = fixture();
  const first = await head();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'private, no-store');
  assert.equal((await first.arrayBuffer()).byteLength, 0);
  song.isPublic = 0;
  assert.equal((await head({ 'if-none-match': '*' })).status, 404);
  assert.equal((await head({ 'x-test-owner': '1' })).status, 200);
  assert.equal(state.reads, 0);
});
