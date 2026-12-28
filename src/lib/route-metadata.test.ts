import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ALBUMS_DESCRIPTION, ARTISTS_DESCRIPTION, DEFAULT_DESCRIPTION, SITE_NAME,
  artistDetailDescription, buildArtistMetadata, buildSongMetadata, songDescription, songTitle,
} from './route-metadata.ts';

const layout = readFileSync(new URL('../app/layout.tsx', import.meta.url), 'utf8');
const requestMetadata = readFileSync(new URL('./request-metadata.ts', import.meta.url), 'utf8');
const songLayout = readFileSync(new URL('../app/songs/[id]/layout.tsx', import.meta.url), 'utf8');
const albumsPage = readFileSync(new URL('../app/albums/page.tsx', import.meta.url), 'utf8');
const artistsPage = readFileSync(new URL('../app/artists/page.tsx', import.meta.url), 'utf8');
const artistDetailPage = readFileSync(new URL('../app/artists/[name]/page.tsx', import.meta.url), 'utf8');
const notFoundPage = readFileSync(new URL('../app/not-found.tsx', import.meta.url), 'utf8');

/** Mimic the root layout template to catch duplicated site names. */
function templateTitle(title: unknown): string {
  const raw = typeof title === 'string' ? title : (title as { absolute?: string }).absolute;
  return raw!.includes(SITE_NAME) ? raw! : `${raw} · ${SITE_NAME}`;
}

interface TestMetadata {
  title: unknown;
  description: string;
  alternates: { canonical: string };
  openGraph: { type: string; locale: string; url: string; images?: string[] };
  twitter: { card: string; images?: string[] };
}


test('shell exposes a default title and per-route template', () => {
  assert.match(layout, /title:\s*\{ default: APP_NAME_NEUTRAL, template: `%s · \$\{APP_NAME_SHORT\}` \}/);
});

test('song title includes the artist when present', () => {
  assert.equal(songTitle('Parallax', 'BABYMETAL'), 'Parallax · BABYMETAL');
  assert.equal(songTitle(' Parallax ', '  '), 'Parallax');
  assert.equal(songTitle(''), '—');
});

test('description uses the first two real lyric lines (LRC tags stripped, bounded)', () => {
  const lyrics = '[00:00.00][ar:Artist]\n\n[00:01.00] 最初の行 \n[00:02.00] Second line\nThird line';
  assert.equal(songDescription(lyrics), '最初の行 Second line');
  assert.equal(songDescription('[00:01.00]\n[ti:X]'), '');
  const long = songDescription('a'.repeat(200));
  assert.equal(long.length, 120);
  assert.ok(long.endsWith('…'));
});

test('song metadata carries per-song title, description, canonical URL, OG and Twitter cards', () => {
  const meta = buildSongMetadata({
    id: 'abc123', title: 'Parallax', artist: 'BABYMETAL',
    lyricsRaw: 'line one\nline two', coverUrl: 'https://i.scdn.co/image/abc',
    locale: 'ja', visible: true, siteOrigin: 'https://lyrics.example',
  }) as TestMetadata;
  assert.equal(meta.title, 'Parallax · BABYMETAL');
  assert.equal(meta.description, 'line one line two');
  assert.equal(meta.alternates.canonical, 'https://lyrics.example/songs/abc123');
  assert.equal(meta.openGraph.type, 'music.song');
  assert.equal(meta.openGraph.locale, 'ja_JP');
  assert.equal(meta.openGraph.url, 'https://lyrics.example/songs/abc123');
  assert.deepEqual(meta.openGraph.images, ['https://i.scdn.co/image/abc']);
  assert.equal(meta.twitter.card, 'summary_large_image');
  assert.deepEqual(meta.twitter.images, ['https://i.scdn.co/image/abc']);
});

test('private or missing songs fall back to generic metadata without leaking the title', () => {
  for (const visible of [false]) {
    const meta = buildSongMetadata({
      id: 'secret', title: 'Secret Song', artist: 'Hidden',
      lyricsRaw: 'private lyrics', visible,
    }) as TestMetadata;
    assert.equal(JSON.stringify(meta).includes('Secret Song'), false);
    assert.equal(JSON.stringify(meta).includes('private lyrics'), false);
    assert.deepEqual(meta.title, { absolute: '歌詞ノート · Lyrics Note' });
    assert.equal(templateTitle(meta.title), '歌詞ノート · Lyrics Note');
    assert.equal(meta.openGraph, undefined);
    assert.equal(meta.twitter, undefined);
  }
});

test('description and OG locale follow all four dialects', () => {
  const expected = { ja: 'ja_JP', en: 'en_US', 'zh-CN': 'zh_CN', 'zh-TW': 'zh_TW' } as const;
  for (const [locale, ogLocale] of Object.entries(expected)) {
    const meta = buildSongMetadata({ id: 'x', title: 'T', visible: true, locale, lyricsRaw: '' }) as TestMetadata;
    assert.equal(meta.description, DEFAULT_DESCRIPTION[locale as keyof typeof DEFAULT_DESCRIPTION]);
    assert.equal(meta.openGraph.locale, ogLocale);
    // Without a cover or site origin, share the static site icon path.
    assert.deepEqual(meta.openGraph.images, ['/icon-512x512.png']);
    assert.equal(meta.twitter.card, 'summary');
  }
});

test('unsafe cover URLs cannot become OG image sources', () => {
  const meta = buildSongMetadata({
    id: 'x', title: 'T', visible: true, coverUrl: 'javascript:alert(1)',
  }) as TestMetadata;
  assert.deepEqual(meta.openGraph.images, ['/icon-512x512.png']);
  assert.equal(meta.twitter.card, 'summary');
});

test('song layout is a server component that applies the ACL with one indexed query', () => {
  assert.doesNotMatch(songLayout, /^\s*'use client';/m);
  assert.match(songLayout, /getAuthUserFromCookies\(\)/);
  assert.match(songLayout, /eq\(schema\.songs\.id, id\)/);
  assert.match(songLayout, /isSongVisibleToUser\(song, user\)/);
  assert.match(songLayout, /readRequestLocaleForMetadata\(\)/);
  assert.match(songLayout, /buildSongMetadata\(\{/);
});

test('cover fallback and page URLs are absolute when a site origin is supplied', () => {
  const meta = buildSongMetadata({
    id: 'cee60182-7cbc-426a-9d4b-63408ce04610',
    title: 'さよならのキス',
    visible: true,
    siteOrigin: 'https://lyrics.example',
  }) as TestMetadata;
  const cover = 'https://lyrics.example/icon-512x512.png';
  assert.equal(meta.openGraph.url, 'https://lyrics.example/songs/cee60182-7cbc-426a-9d4b-63408ce04610');
  assert.equal(meta.alternates.canonical, meta.openGraph.url);
  assert.deepEqual(meta.openGraph.images, [cover]);
  assert.deepEqual(meta.twitter.images, [cover]);
  assert.equal(meta.twitter.card, 'summary');
  for (const value of [meta.openGraph.url, meta.alternates.canonical, ...meta.openGraph.images!]) {
    assert.match(value, /^https?:\/\//);
    assert.equal(new URL(value).hostname, 'lyrics.example');
  }
});

test('uploaded covers keep large Twitter cards when a site origin is supplied', () => {
  const meta = buildSongMetadata({
    id: 'with-cover',
    title: 'Covered',
    visible: true,
    coverUrl: 'https://i.scdn.co/image/abc',
    siteOrigin: 'https://lyrics.example',
  }) as TestMetadata;
  assert.deepEqual(meta.openGraph.images, ['https://i.scdn.co/image/abc']);
  assert.equal(meta.twitter.card, 'summary_large_image');
  assert.deepEqual(meta.twitter.images, ['https://i.scdn.co/image/abc']);
});

test('uploaded covers with a site-relative URL use the absolute cover image (issue #713)', () => {
  const coverUrl = '/api/songs/with-cover/cover-image?ext=png&v=1785767846178';
  const meta = buildSongMetadata({
    id: 'with-cover', title: 'Covered', visible: true,
    coverUrl, siteOrigin: 'https://lyrics.example',
  }) as TestMetadata;
  const cover = `https://lyrics.example${coverUrl}`;
  assert.deepEqual(meta.openGraph.images, [cover]);
  assert.deepEqual(meta.twitter.images, [cover]);
  assert.equal(meta.twitter.card, 'summary_large_image');
});

test('songs without a cover use the absolute site icon and a summary Twitter card', () => {
  const meta = buildSongMetadata({
    id: 'no-cover', title: 'No Cover', visible: true,
    siteOrigin: 'https://lyrics.example',
  }) as TestMetadata;
  const icon = 'https://lyrics.example/icon-512x512.png';
  assert.deepEqual(meta.openGraph.images, [icon]);
  assert.equal(meta.twitter.card, 'summary');
  assert.deepEqual(meta.twitter.images, [icon]);
  assert.equal(JSON.stringify(meta).includes('cover-image'), false);
});

test('root layout sets an env-derived metadataBase; song metadata is absolute from the request', () => {
  assert.match(layout, /metadataBase: configuredOrigin/);
  assert.match(layout, /import \{ configuredOrigin, readRequestLocaleForMetadata \} from '@\/lib\/request-metadata'/);
  assert.match(requestMetadata, /process\.env\.JPLRC_SITE_URL/);
  assert.match(requestMetadata, /x-forwarded-host/);
  assert.match(requestMetadata, /host/);
  assert.match(songLayout, /resolveSiteOrigin/);
});

test('library route descriptions cover all four locales (issue #543)', () => {
  for (const table of [DEFAULT_DESCRIPTION, ALBUMS_DESCRIPTION, ARTISTS_DESCRIPTION]) {
    assert.deepEqual(Object.keys(table).sort(), ['en', 'ja', 'zh-CN', 'zh-TW']);
    for (const value of Object.values(table)) assert.ok(value && typeof value === 'string');
  }
  // Each locale has distinct copy; no stale Japanese text leaks into other locales.
  for (const table of [ALBUMS_DESCRIPTION, ARTISTS_DESCRIPTION]) {
    assert.equal(new Set(Object.values(table)).size, 4);
    assert.match(table.en, /^Lyrics Note/);
    assert.doesNotMatch(table['zh-CN'], /[ぁ-んァ-ン]/);
    assert.doesNotMatch(table['zh-TW'], /[ぁ-んァ-ン]/);
  }
});

test('artist detail description keeps the name verbatim and localizes the template', () => {
  const name = '稀羽すう';
  assert.equal(artistDetailDescription(name, 'ja'), '稀羽すう の歌詞・アルバム一覧 — 歌詞ノート。');
  assert.equal(artistDetailDescription(name, 'en'), '稀羽すう — lyrics and albums on Lyrics Note.');
  assert.equal(artistDetailDescription(name, 'zh-CN'), '稀羽すう 的歌词与专辑列表 — 歌词笔记。');
  assert.equal(artistDetailDescription(name, 'zh-TW'), '稀羽すう 的歌詞與專輯列表 — 歌詞筆記。');
  for (const locale of ['ja', 'en', 'zh-CN', 'zh-TW'] as const) {
    assert.ok(artistDetailDescription(name, locale).startsWith(name));
  }
  // Empty name falls back to the localized artists index description.
  assert.equal(artistDetailDescription('', 'en'), ARTISTS_DESCRIPTION.en);
  assert.equal(artistDetailDescription('  ', 'zh-CN'), ARTISTS_DESCRIPTION['zh-CN']);
});

test('albums and artists pages generate their description from the request locale', () => {
  for (const [source, descTable] of [[albumsPage, 'ALBUMS_DESCRIPTION'], [artistsPage, 'ARTISTS_DESCRIPTION']] as const) {
    assert.match(source, /export async function generateMetadata\(\)/);
    assert.match(source, /readRequestLocaleForMetadata\(\)/);
    assert.ok(source.includes(`description: ${descTable}[`));
    assert.doesNotMatch(source, /export const metadata/);
    assert.doesNotMatch(source, /歌詞ノートの/);
  }
  assert.match(artistDetailPage, /readRequestLocaleForMetadata\(\)/);
  assert.match(artistDetailPage, /buildArtistMetadata\(\{/);
  assert.match(artistDetailPage, /loadArtistPageData\(/);
  assert.doesNotMatch(artistDetailPage, /の歌詞・アルバム一覧/);
});


test('artist metadata carries the verbatim name, localized copy, canonical URL and OG/Twitter cards', () => {
  const name = 'HACHI';
  const meta = buildArtistMetadata({
    name, locale: 'en', imageUrl: 'https://cdn-images.dzcdn.net/images/artist/42/500x500.jpg',
    siteOrigin: 'https://lyrics.example', visible: true,
  }) as TestMetadata;
  assert.equal(meta.title, 'HACHI');
  assert.equal(meta.description, artistDetailDescription(name, 'en'));
  assert.equal(meta.alternates.canonical, 'https://lyrics.example/artists/HACHI');
  assert.equal(meta.openGraph.type, 'profile');
  assert.equal(meta.openGraph.locale, 'en_US');
  assert.equal(meta.openGraph.url, 'https://lyrics.example/artists/HACHI');
  assert.deepEqual(meta.openGraph.images, ['https://cdn-images.dzcdn.net/images/artist/42/500x500.jpg']);
  assert.equal(meta.twitter.card, 'summary_large_image');
  assert.deepEqual(meta.twitter.images, meta.openGraph.images);
});

test('artist names keep original spelling and percent-encode only in the URL', () => {
  const name = '稀羽 すう';
  const meta = buildArtistMetadata({ name, locale: 'ja', visible: true, siteOrigin: 'https://lyrics.example' }) as TestMetadata;
  assert.equal(meta.title, name);
  assert.ok(meta.description.startsWith(name));
  assert.equal(meta.alternates.canonical, `https://lyrics.example/artists/${encodeURIComponent(name)}`);
});

test('artist metadata falls back to the site icon when no safe portrait exists', () => {
  const meta = buildArtistMetadata({ name: 'HACHI', visible: true, siteOrigin: 'https://lyrics.example' }) as TestMetadata;
  assert.deepEqual(meta.openGraph.images, ['https://lyrics.example/icon-512x512.png']);
  assert.equal(meta.twitter.card, 'summary');
  const unsafe = buildArtistMetadata({ name: 'HACHI', visible: true, imageUrl: 'javascript:alert(1)' }) as TestMetadata;
  assert.deepEqual(unsafe.openGraph.images, ['/icon-512x512.png']);
});

test('empty or invisible artists get generic metadata and no misleading share card', () => {
  for (const input of [{ name: '', visible: true }, { name: '   ', visible: true }, { name: 'HACHI', visible: false }]) {
    const meta = buildArtistMetadata({ ...input, locale: 'en' }) as TestMetadata;
    assert.equal(JSON.stringify(meta).includes('HACHI'), false);
    assert.deepEqual(meta.title, { absolute: '歌詞ノート · Lyrics Note' });
    assert.equal(templateTitle(meta.title), '歌詞ノート · Lyrics Note');
    assert.equal(meta.openGraph, undefined);
    assert.equal(meta.twitter, undefined);
  }
});

test('artist OG locale follows all four dialects', () => {
  const expected = { ja: 'ja_JP', en: 'en_US', 'zh-CN': 'zh_CN', 'zh-TW': 'zh_TW' } as const;
  for (const [locale, og] of Object.entries(expected)) {
    const meta = buildArtistMetadata({ name: 'X', locale, visible: true }) as TestMetadata;
    assert.equal(meta.openGraph.locale, og);
    assert.ok(meta.description.length > 0);
  }
});


// --- 404 status for missing / invisible resources (issue #484) --------------
// The title fix (PR #516) left these routes returning 200 + an empty shell.
// Both route files are Server Components, so the status is decided by calling
// notFound() when the ACL/data read finds nothing to show.

test('app exposes a route-level not-found page for notFound() to render', () => {
  assert.match(notFoundPage, /export default function NotFound\(\)/);
});

test('song layout returns 404 for missing or invisible songs', () => {
  assert.match(songLayout, /import \{ notFound \} from 'next\/navigation'/);
  assert.match(songLayout, /if \(!song \|\| !visible\) notFound\(\);/);
  // notFound() must run before any children/payload are rendered.
  assert.ok(songLayout.indexOf('notFound()') < songLayout.indexOf('return <InitialLyricsProvider'));
});

test('artist detail page returns 404 when there are no viewer-visible songs', () => {
  assert.match(artistDetailPage, /import \{ notFound \} from 'next\/navigation'/);
  assert.match(artistDetailPage, /if \(!data\.ssr\) notFound\(\);/);
  assert.ok(artistDetailPage.indexOf('notFound()') < artistDetailPage.indexOf('return (\n    <InitialArtistProvider'));
});
