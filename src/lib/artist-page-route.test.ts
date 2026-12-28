import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import type { ReactElement } from 'react';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../app/artists/[name]/page.tsx', import.meta.url), 'utf8');
const exports: { default?: (props: { params: Promise<{ name: string }> }) => Promise<ReactElement<{ name: string }>> } = {};
runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText, {
  exports,
  require: (specifier: string) => {
    if (specifier === '@/components/artists/ArtistDetailPage') return { default: 'artist-detail' };
    if (specifier === '@/components/artists/InitialArtistLibrary') return { InitialArtistProvider: 'artist-provider' };
    // Keep the VM offline: stub all server-facing imports. This test only cares
    // that the raw page segment is decoded exactly once.
    if (specifier === '@/lib/request-metadata') return { readRequestLocaleForMetadata: async () => 'ja', resolveSiteOrigin: async () => null };
    if (specifier === '@/lib/route-metadata') return { buildArtistMetadata: () => ({}) };
    if (specifier === '@/lib/artist-page-data') return { loadArtistPageData: async (value: string) => ({ name: value, imageUrl: null, ssr: { name: value, songCount: 0, songs: [], truncated: false } }) };
    return require(specifier);
  },
});
for (const name of ['明透', 'AC/DC', '100% Artist', 'Literal %20 name', 'A & B']) {
  test(`artist page decodes its raw Next page segment exactly once: ${name}`, async () => {
    const page = await exports.default!({ params: Promise.resolve({ name: encodeURIComponent(name) }) });
    // The page now wraps the detail page in an SSR provider; the decoded name
    // is passed to the child element.
    assert.equal((page.props as unknown as { children: ReactElement<{ name: string }> }).children.props.name, name);
  });
}
