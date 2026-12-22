import { NextRequest, NextResponse } from 'next/server';
import { getDB, schema } from '@/lib/db';
import { eq } from 'drizzle-orm';
import { getAuthUser } from '@/lib/auth';
import { isSongVisibleToUser } from '@/lib/song-visibility';
import { normalizeReadingScheme } from '@/lib/lyrics-reading';
import {
  buildExport,
  effectiveTranslationLang,
  ExportError,
  parseTranslations,
  type ExportFormat,
  type ExportReadingMode,
  type ExportResult,
} from '@/lib/lyrics-export';
import { ensureSongTranslations } from '@/lib/song-translations';
import { asLocale, localeFromLanguages, LOCALE_COOKIE, type Locale } from '@/lib/locale';

/**
 * Same cookie → Accept-Language precedence as the SSR layout (issue #419),
 * resolved from the request object so it works in a route handler and in tests.
 */
function resolveExportLocale(request: NextRequest): Locale {
  const chosen = request.cookies?.get(LOCALE_COOKIE)?.value;
  if (chosen && asLocale(chosen) === chosen) return asLocale(chosen);
  const header = request.headers?.get('accept-language') ?? null;
  return localeFromLanguages(header
    ? header.split(',').map((part: string) => part.split(';')[0].trim()).filter(Boolean)
    : []);
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const db = getDB();
  const { id } = await params;
  const user = await getAuthUser(request);
  const locale = resolveExportLocale(request);

  const formatParam = request.nextUrl.searchParams.get('format') || 'text';
  const format: ExportFormat = formatParam === 'lrc' || formatParam === 'html' || formatParam === 'csv' ? formatParam : 'text';
  const readingParam = request.nextUrl.searchParams.get('reading') || 'none';
  const reading: ExportReadingMode = readingParam === 'furigana' || readingParam === 'romaji' ? readingParam : 'none';
  const includeTranslation = request.nextUrl.searchParams.get('include_translation') === '1';

  // #538: the per-language table is authoritative; the legacy mirror only
  // holds the last written language. Read both so no cached language is lost.
  await ensureSongTranslations(db);
  const song = await db.select({
    title: schema.songs.title,
    artist: schema.songs.artist,
    lyrics_raw: schema.songs.lyricsRaw,
    lyrics_synced: schema.songs.lyricsSynced,
    lyrics_furigana: schema.songs.lyricsFurigana,
    lyrics_translation: schema.songs.lyricsTranslation,
    lyrics_translation_lang: schema.songs.lyricsTranslationLang,
    reading_scheme: schema.songs.readingScheme,
    created_by: schema.songs.createdBy,
    is_public: schema.songs.isPublic,
  }).from(schema.songs).where(eq(schema.songs.id, id)).get();

  if (!song || !isSongVisibleToUser(song, user)) {
    return NextResponse.json({ error: 'song_not_found' }, { status: 404 });
  }

  // Issue #700: a song without a language stamp gets a `zh-CN` row backfilled
  // from its legacy mirror, so comparing raw tags (`ne(lang, '')`) returned the
  // mirror itself as an "extra" language and exported it twice. Compare
  // effective languages instead — an empty stamp means the default language.
  // Only drop the row when the mirror actually holds that translation; an empty
  // mirror must still export the stored row.
  const currentLang = effectiveTranslationLang(song.lyrics_translation_lang).toLowerCase();
  const mirrorHasContent = parseTranslations(song.lyrics_translation).some((line) => line.trim());
  const allTranslations = (await db.select({
    lang: schema.songTranslations.lang,
    lines: schema.songTranslations.lines,
    reasoning: schema.songTranslations.reasoning,
  }).from(schema.songTranslations).where(
    eq(schema.songTranslations.songId, id),
  ).all())
    .filter((row: { lang: string }) =>
      !(mirrorHasContent && effectiveTranslationLang(row.lang).toLowerCase() === currentLang))
    .map((row: { lang: string; lines: string; reasoning: string | null }) => ({
      lang: row.lang, lines: row.lines, reasoning: row.reasoning,
    }));

  const filename = `${song.title}${song.artist ? ` - ${song.artist}` : ''}`;
  let result: ExportResult;
  try {
    result = buildExport(
      {
        title: song.title,
        artist: song.artist,
        lyrics_raw: song.lyrics_raw,
        lyrics_synced: song.lyrics_synced,
        lyrics_furigana: song.lyrics_furigana,
        lyrics_translation: song.lyrics_translation,
        lyrics_translation_lang: song.lyrics_translation_lang,
        allTranslations,
        reading_scheme: normalizeReadingScheme(song.reading_scheme),
      },
      { format, includeTranslation, reading, locale },
    );
  } catch (error) {
    if (error instanceof ExportError) {
      return NextResponse.json({ error: error.code }, { status: 400 });
    }
    throw error;
  }

  const { body, contentType, extension } = result;

  const encodedFilename = encodeURIComponent(filename);
  // RFC 5987: filename*= 带 charset 才会被浏览器百分号解码为中文/日文名；
  // filename= 保留固定 ASCII 名，作为不支持 filename* 的旧浏览器兜底。
  const contentDisposition = `attachment; filename="download.${extension}"; filename*=UTF-8''${encodedFilename}.${extension}`;

  return new NextResponse(body, {
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': contentDisposition,
    },
  });
}
