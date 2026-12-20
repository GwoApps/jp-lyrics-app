/**
 * GET /api/songs/[id]/export — which stored languages become "extra" languages.
 *
 * Issue #700: `ensureSongTranslations()` backfills a `zh-CN` row from the
 * legacy mirror for songs whose `lyrics_translation_lang` is still NULL. The
 * route used to compare raw tags (`ne(lang, '')`), so that backfilled copy was
 * returned as an extra language and the same translation was exported twice.
 * Loaded with a fake DB — no browser, no D1 — like the other route suites.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import * as nodeModule from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import ts from 'typescript';

const { registerHooks } = nodeModule as unknown as {
  registerHooks: (hooks: {
    resolve: (
      specifier: string,
      context: unknown,
      nextResolve: (specifier: string, context: unknown) => unknown,
    ) => unknown;
  }) => void;
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      return { url: new URL(`./${specifier.slice(2)}.ts`, import.meta.url).href, shortCircuit: true };
    }
    if (specifier.startsWith('file:')) return { url: specifier, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const nodeRequire = createRequire(import.meta.url);

function resolveLib(specifier: string): string {
  return fileURLToPath(new URL(`../${specifier.slice('@/'.length)}.ts`, import.meta.url));
}

const ROUTE = 'src/app/api/songs/[id]/export/route.ts';

interface SongRow {
  title: string;
  artist: string;
  lyrics_raw: string;
  lyrics_synced: string;
  lyrics_furigana: string;
  lyrics_translation: string;
  lyrics_translation_lang: string | null;
  reading_scheme: string;
  created_by: string;
  is_public: number;
}

function loadRoute(opts: { song?: Partial<SongRow>; translations?: { lang: string; lines: string }[]; acceptLanguage?: string; cookieLocale?: string } = {}) {
  const exports: { GET?: (request: unknown, ctx: unknown) => Promise<Response> } = {};
  const song: SongRow = {
    title: 'Song',
    artist: 'Artist',
    lyrics_raw: '桜が舞う\n\n明日へ',
    lyrics_synced: '[00:01.000]桜が舞う\n[00:05.000]明日へ',
    lyrics_furigana: '[]',
    lyrics_translation: JSON.stringify(['樱花飞舞', '', '向明天']),
    lyrics_translation_lang: null,
    reading_scheme: 'ja-kana',
    created_by: 'owner',
    is_public: 1,
    ...opts.song,
  };
  const translations = (opts.translations ?? [])
    .map((row) => ({ ...row, reasoning: null as string | null }));

  const songsTable = { __table: 'songs' };
  const translationsTable = { __table: 'song_translations' };
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          get: async () => (table === songsTable ? { ...song } : undefined),
          all: async () => (table === translationsTable
            ? translations.map((row) => ({ ...row }))
            : [{ ...song }]),
        }),
      }),
    }),
  };

  const code = ts.transpileModule(readFileSync(ROUTE, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;

  runInNewContext(code, {
    exports,
    console,
    process,
    URL,
    Response,
    require: (name: string) => {
      if (name === 'next/server') {
        return {
          NextRequest: class {},
          NextResponse: class extends Response {
            static json(body: unknown, init?: ResponseInit) {
              return Response.json(body, init);
            }
          },
        };
      }
      if (name === '@/lib/db') {
        return { getDB: () => db, schema: { songs: songsTable, songTranslations: translationsTable } };
      }
      if (name === 'drizzle-orm') {
        return { and: () => ({}), eq: () => ({}), ne: () => ({}) };
      }
      if (name === '@/lib/auth') return { getAuthUser: async () => ({ id: 'u1' }) };
      if (name === '@/lib/song-visibility') return { isSongVisibleToUser: () => true };
      if (name === '@/lib/song-translations') return { ensureSongTranslations: async () => {} };
      if (name.startsWith('@/lib/')) return nodeRequire(pathToFileURL(resolveLib(name)).href);
      throw new Error(`Unexpected dependency ${name}`);
    },
  });

  return {
    get: (query: string) => exports.GET!(
      {
        nextUrl: new URL(`http://localhost/api/songs/x/export?${query}`),
        cookies: { get: () => opts.cookieLocale ? { value: opts.cookieLocale } : undefined },
        headers: { get: () => opts.acceptLanguage ?? null },
      },
      { params: Promise.resolve({ id: 'song-1' }) },
    ),
  };
}

test('ISSUE #700: route drops the backfilled zh-CN row that mirrors an unstamped legacy cache', async () => {
  const route = loadRoute({
    song: { lyrics_translation_lang: null },
    translations: [{ lang: 'zh-CN', lines: JSON.stringify(['樱花飞舞', '', '向明天']) }],
  });
  const txt = await (await route.get('format=txt&include_translation=1&reading=none')).text();
  assert.doesNotMatch(txt, /# Translations by language/);
  assert.equal(txt.match(/樱花飞舞/g)?.length, 1);

  const csv = await (await route.get('format=csv&include_translation=1&reading=none')).text();
  assert.doesNotMatch(csv, /Translation \(zh-CN\)/);
});

test('ISSUE #700: route keeps genuinely different languages as extra translations', async () => {
  const route = loadRoute({
    song: { lyrics_translation_lang: 'en-US', lyrics_translation: JSON.stringify(['Sakura dances', '', 'Tomorrow']) },
    translations: [
      { lang: 'en-US', lines: JSON.stringify(['Sakura dances', '', 'Tomorrow']) },
      { lang: 'zh-CN', lines: JSON.stringify(['樱花飞舞', '', '向明天']) },
    ],
  });
  const txt = await (await route.get('format=txt&include_translation=1&reading=none')).text();
  assert.match(txt, /# Translations by language/);
  assert.match(txt, /## zh-CN/);
  assert.match(txt, /Sakura dances/);
  assert.match(txt, /樱花飞舞/);

  const lrc = await (await route.get('format=lrc&include_translation=1')).text();
  assert.equal(lrc.match(/樱花飞舞/g)?.length, 1);
  assert.equal(lrc.match(/Sakura dances/g)?.length, 1);
});

test('ISSUE #700: an empty legacy mirror still exports the stored default-language row', async () => {
  // The filter must not silently drop a translation: when the mirror is empty
  // the `zh-CN` row is the only copy and stays visible in the export.
  const route = loadRoute({
    song: { lyrics_translation_lang: null, lyrics_translation: '[]' },
    translations: [{ lang: 'zh-CN', lines: JSON.stringify(['樱花飞舞', '', '向明天']) }],
  });
  const txt = await (await route.get('format=txt&include_translation=1&reading=none')).text();
  assert.match(txt, /樱花飞舞/);
  assert.doesNotMatch(txt, /# Translations by language/);
});

test('ISSUE #716: export route localizes CSV headers from cookie / Accept-Language', async () => {
  const header = async (route: ReturnType<typeof loadRoute>) =>
    (await (await route.get('format=csv&include_translation=0&reading=none')).text()).replace(/^\ufeff/, '').split('\r\n')[0];

  // Accept-Language is used when there is no stored locale cookie.
  assert.equal(await header(loadRoute({ acceptLanguage: 'ja-JP,ja;q=0.9' })), '"行番号","原文","読み"');
  assert.equal(await header(loadRoute({ acceptLanguage: 'zh-TW,zh;q=0.8' })), '"行號","原文","讀音"');
  assert.equal(await header(loadRoute({ acceptLanguage: 'en-US,en;q=0.9' })), '"Line","Original","Reading"');

  // The jplrc-locale cookie wins over the header, exactly like the SSR layout.
  assert.equal(
    await header(loadRoute({ cookieLocale: 'zh-CN', acceptLanguage: 'ja-JP' })),
    '"行号","原文","读音"',
  );
  // Unknown cookie values fall back to the same Accept-Language resolution.
  assert.equal(
    await header(loadRoute({ cookieLocale: 'fr-FR', acceptLanguage: 'en-US' })),
    '"Line","Original","Reading"',
  );
  // Nothing known → zh-CN fallback.
  assert.equal(await header(loadRoute()), '"行号","原文","读音"');

  // Other formats are unaffected by the locale.
  const txt = await (await loadRoute({ acceptLanguage: 'ja-JP' }).get('format=txt&reading=none')).text();
  assert.equal(txt, '桜が舞う\n\n明日へ');
});
