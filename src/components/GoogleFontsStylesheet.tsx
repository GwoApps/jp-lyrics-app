'use client';

import { usePathname } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { useSongFontTags } from '@/lib/song-font-tags';
import {
  fontFamiliesForLocale,
  fontFamiliesForTags,
  googleFontsHref,
  isCompactFontPage,
  type GoogleFontFamily,
} from '@/lib/font-families';

const LINK_ID = 'google-fonts-stylesheet';

/**
 * `media="print"` keeps the Google Fonts sheet off the render-blocking path:
 * it is still fetched, just without holding the first paint hostage. The host
 * is unreachable on many mainland networks (issue #409 measured 20 s of blank
 * page), and every family already declares a system fallback, so waiting for it
 * buys no correctness. Once the sheet settles the inline script promotes it to
 * `media="all"`, which is what makes reachable fonts lay out exactly as before.
 *
 * The promotion is a 6-line inline script rather than an effect so it runs on
 * parse, not after hydration — a sheet that finishes loading first still gets
 * promoted without waiting for React.
 *
 * Issue #466: the server starts with the locale-derived families; after the
 * song loads the client adds whatever languages are actually on screen (source,
 * translation, readings) so no reachable font is left on a system fallback.
 * Issue #564: the song's tags come from the data the page already loaded — the
 * stylesheet never re-fetches `/api/songs/[id]`. Google Fonts CSS is cached per
 * URL, so switching between songs reuses sheets.
 * Issue #607: the zh-CN library routes use a compact weight sheet; the first
 * song page navigated to (or any locale/route outside the library) switches
 * back to the full sheet, which the browser caches under its own URL.
 * Issue #708: the href follows the *live* locale, not the one the server
 * rendered with. The layout sits above `I18nProvider` (it renders `<head>`,
 * the provider lives in `<body>`), so the prop could never update: switching
 * the language from the menu left the first screen on the old sheet. Reading
 * `useI18n()` here re-renders the link on an in-app switch; `locale` stays as
 * the server value for the one render before the provider is reached (and for
 * isolated renders of this component).
 */
export default function GoogleFontsStylesheet({ locale }: { locale: string }) {
  const pathname = usePathname();
  const { locale: activeLocale } = useI18n();
  const currentLocale = activeLocale ?? locale;
  const songTags = useSongFontTags();
  const families = new Set<GoogleFontFamily>([
    ...fontFamiliesForLocale(currentLocale),
    ...(songTags ? fontFamiliesForTags(songTags) : []),
  ]);
  const compact = isCompactFontPage(currentLocale, pathname, songTags);
  const href = googleFontsHref(families, compact ? 'compact' : 'full');

  if (!href) return null;

  return (
    <>
      {/* Keyed by href: a new URL is a fresh stylesheet, so it needs its own
          promotion script (and the unkeyed noscript link would be reused). */}
      <link key={href} id={LINK_ID} rel="stylesheet" href={href} media="print" />
      {/* No JS: keep the blocking link, the old behaviour. */}
      <noscript>
        <link rel="stylesheet" href={href} />
      </noscript>
      <script
        key={`promote:${href}`}
        dangerouslySetInnerHTML={{
          __html: `
          (function() {
            var link = document.getElementById('${LINK_ID}');
            if (!link) return;
            var promote = function() { link.media = 'all'; };
            if (link.sheet) promote();
            else link.addEventListener('load', promote);
          })();
        `,
        }}
      />
    </>
  );
}
