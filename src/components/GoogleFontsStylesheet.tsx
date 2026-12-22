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
 * buys no correctness. Once the sheet loads, promoting it to `media="all"`
 * lets reachable fonts lay out exactly as before.
 *
 * The initial link is promoted by the parser-time script without waiting for
 * hydration. React's load handler promotes replacements, since React-inserted
 * scripts don't execute like parser-inserted scripts.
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
 * Issue #708: render under the shell's I18nProvider so the same locale picks
 * fonts for the first server render and after an in-app language switch.
 */
export default function GoogleFontsStylesheet() {
  const pathname = usePathname();
  const { locale } = useI18n();
  const songTags = useSongFontTags();
  const families = new Set<GoogleFontFamily>([
    ...fontFamiliesForLocale(locale),
    ...(songTags ? fontFamiliesForTags(songTags) : []),
  ]);
  const compact = isCompactFontPage(locale, pathname, songTags);
  const href = googleFontsHref(families, compact ? 'compact' : 'full');

  if (!href) return null;

  return (
    <>
      {/* A new href must start nonblocking; the SSR link may already have
          been promoted by the time React hydrates. */}
      <link
        key={href}
        id={LINK_ID}
        rel="stylesheet"
        href={href}
        media="print"
        onLoad={(event) => { event.currentTarget.media = 'all'; }}
        suppressHydrationWarning
      />
      {/* No JS: keep the blocking link, the old behaviour. */}
      <noscript>
        <link rel="stylesheet" href={href} />
      </noscript>
      <script
        dangerouslySetInnerHTML={{
          __html: `
          (function() {
            var link = document.getElementById('${LINK_ID}');
            if (!link) return;
            var promote = function() { link.media = 'all'; };
            if (link.sheet) promote();
            else link.addEventListener('load', promote, { once: true });
          })();
        `,
        }}
      />
    </>
  );
}
