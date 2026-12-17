/**
 * Server-rendered page metadata shared by the root shell and song routes.
 *
 * Kept free of Next.js and DB imports so the pure parts (title/description/
 * OG tag assembly) can be unit-tested with plain `node --test`.
 */
import type { Metadata } from 'next';
import { APP_DESCRIPTION, APP_NAME_NEUTRAL, APP_NAME_SHORT } from './app-identity';
import { asLocale, type Locale } from './locale';
import { artistHref } from './artists';

export const SITE_NAME = APP_NAME_SHORT;
export const DEFAULT_DESCRIPTION: Record<Locale, string> = {
  ja: '歌詞ノート — ふりがな付きの日本語歌詞を管理し、Spotify と同期します。',
  en: 'Lyrics Note — Japanese lyrics with furigana, synced with Spotify.',
  'zh-CN': '歌词笔记 — 带注音的日语歌词，支持与 Spotify 同步。',
  'zh-TW': '歌詞筆記 — 附注音的日語歌詞，支援與 Spotify 同步。',
};

/** Descriptions for the static library routes, aligned with `DEFAULT_DESCRIPTION` (issue #543). */
export const ALBUMS_DESCRIPTION: Record<Locale, string> = {
  ja: '歌詞ノートのアルバム一覧 — 曲名・歌手で整理した歌詞ライブラリ。',
  en: 'Lyrics Note — Browse albums, organized by song title and artist.',
  'zh-CN': '歌词笔记 — 按曲名和歌手整理的专辑列表。',
  'zh-TW': '歌詞筆記 — 依曲名與歌手整理的專輯列表。',
};

export const ARTISTS_DESCRIPTION: Record<Locale, string> = {
  ja: '歌詞ノートのアーティスト一覧 — 歌手ごとに歌詞を探す。',
  en: 'Lyrics Note — Browse artists and find lyrics by singer.',
  'zh-CN': '歌词笔记 — 按歌手查找歌词的艺人列表。',
  'zh-TW': '歌詞筆記 — 依歌手尋找歌詞的藝人列表。',
};

/** The artist name stays verbatim; only the surrounding template is localized. */
export function artistDetailDescription(name: string, locale: Locale): string {
  const value = name.trim();
  if (!value) return ARTISTS_DESCRIPTION[locale];
  const templates: Record<Locale, (value: string) => string> = {
    ja: (value) => `${value} の歌詞・アルバム一覧 — 歌詞ノート。`,
    en: (value) => `${value} — lyrics and albums on Lyrics Note.`,
    'zh-CN': (value) => `${value} 的歌词与专辑列表 — 歌词笔记。`,
    'zh-TW': (value) => `${value} 的歌詞與專輯列表 — 歌詞筆記。`,
  };
  return templates[locale](value);
}

/**
 * Build a song page's title/description from the row we already read for the
 * ACL check. Lyrics are turned into a short caption without revealing any
 * more of a private song than its (already gated) title would.
 */
export function songTitle(title: string, artist?: string | null): string {
  const name = title.trim() || '—';
  const by = artist?.trim();
  return by ? `${name} · ${by}` : name;
}

/** First two non-empty lyric lines, with LRC timestamps and tag lines removed. */
export function songDescription(lyricsRaw: string | null | undefined, maxLength = 120): string {
  const lines = (lyricsRaw ?? '')
    .split(/\r?\n/)
    .map((line) => line
      .replace(/^\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]\s*/g, '')
      .replace(/^\[[a-zA-Z]+:[^\]]*\]\s*/gi, '')
      .trim())
    .filter((line) => line && !/^\[[a-zA-Z]+:[^\]]*\]$/i.test(line));
  const text = lines.slice(0, 2).join(' ').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch { return null; }
}

/** Absolute http(s) or site-root-relative path, for song cover images (issue #713). */
function safeCoverUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.startsWith('/') && !trimmed.startsWith('//') ? trimmed : safeHttpUrl(trimmed);
}

/**
 * Build the metadata object exported by `generateMetadata`.
 *
 * `visible` must come from `isSongVisibleToUser`: private songs fall back to
 * the generic shell metadata so a shared link can't leak their title through
 * `<title>` or OG tags.
 */
export function buildSongMetadata({
  id, title, artist, lyricsRaw, coverUrl, locale, visible, siteOrigin,
}: {
  id: string;
  title: string;
  artist?: string | null;
  lyricsRaw?: string | null;
  coverUrl?: string | null;
  locale?: string | null;
  visible: boolean;
  /** Request-derived origin used to absolute-ize internal paths (issue #464). */
  siteOrigin?: string | null;
}): Metadata {
  // The root layout appends ` · ${APP_NAME_SHORT}` to plain titles, so a plain
  // neutral name here would render the product name twice. `absolute` opts this
  // fallback out of the template while keeping the same neutral default title.
  if (!visible) return { title: { absolute: APP_NAME_NEUTRAL }, description: APP_DESCRIPTION };
  const lang = asLocale(locale);
  const name = songTitle(title, artist);
  const description = songDescription(lyricsRaw) || DEFAULT_DESCRIPTION[lang];
  const path = `/songs/${encodeURIComponent(id)}`;
  // Internal paths (including uploaded covers) become absolute against the
  // request origin; external covers keep the strict http(s)-only check.
  const absolutePath = (value: string) => siteOrigin ? new URL(value, siteOrigin).href : value;
  const pageUrl = absolutePath(path);
  const coverSource = safeCoverUrl(coverUrl);
  const cover = coverSource ? absolutePath(coverSource) : null;
  // Without a usable cover the cover-image endpoint would fail; the site icon
  // is a safe fallback and calls for Twitter's small summary card.
  const images = [cover ?? absolutePath('/icon-512x512.png')];
  return {
    title: name,
    description,
    alternates: { canonical: pageUrl },
    openGraph: {
      type: 'music.song',
      siteName: SITE_NAME,
      locale: ogLocale(lang),
      title: name,
      description,
      url: pageUrl,
      ...(images ? { images } : {}),
    },
    twitter: {
      card: cover ? 'summary_large_image' : 'summary',
      title: name,
      description,
      ...(images ? { images } : {}),
    },
  };
}

/** Open Graph locale tag for one of the four supported dialects. */
function ogLocale(lang: Locale): string {
  return lang === 'ja' ? 'ja_JP' : lang === 'en' ? 'en_US' : lang === 'zh-TW' ? 'zh_TW' : 'zh_CN';
}

/**
 * Share-card metadata for `/artists/[name]` (issue #603).
 *
 * `visible` must come from an ACL-checked artist-library lookup: an empty or
 * unknown artist (or one with no songs the viewer may see) gets the generic
 * shell metadata and NO OG/Twitter card, so a crawler never advertises a
 * misleading artist. The name is kept verbatim; only the surrounding copy is
 * localized, mirroring `artistDetailDescription`.
 */
export function buildArtistMetadata({
  name, locale, imageUrl, siteOrigin, visible,
}: {
  name: string;
  locale?: string | null;
  imageUrl?: string | null;
  siteOrigin?: string | null;
  visible: boolean;
}): Metadata {
  const value = (name ?? '').trim();
  if (!visible || !value) return { title: { absolute: APP_NAME_NEUTRAL }, description: APP_DESCRIPTION };
  const lang = asLocale(locale);
  const description = artistDetailDescription(value, lang);
  const absolutePath = (path: string) => siteOrigin ? new URL(path, siteOrigin).href : path;
  const pageUrl = absolutePath(artistHref(value));
  // Only a public http(s) portrait may be an OG image; the site icon is the
  // neutral fallback and calls for Twitter's small summary card.
  const portrait = safeHttpUrl(imageUrl);
  const images = [portrait ?? absolutePath('/icon-512x512.png')];
  return {
    title: value,
    description,
    alternates: { canonical: pageUrl },
    openGraph: {
      type: 'profile',
      siteName: SITE_NAME,
      locale: ogLocale(lang),
      title: value,
      description,
      url: pageUrl,
      images,
    },
    twitter: {
      card: portrait ? 'summary_large_image' : 'summary',
      title: value,
      description,
      images,
    },
  };
}
