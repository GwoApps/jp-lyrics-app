/**
 * Which Google Fonts families a page actually needs (issue #466).
 *
 * A song page can show several languages at once (Japanese source, Chinese
 * translation, Latin readings, UI chrome), so the loaded families are the
 * *union* of every signal — not just the UI locale. Everything else falls back
 * to system fonts through the stacks in `globals.css`.
 *
 * Issue #607: the zh-CN library page is the cold-start hot path. It renders
 * only chrome + song-card titles and only uses weights 400/500/600 (600 is
 * already synthesized on the full sheet), so it requests a compact weight
 * subset. Song/share/editor pages keep the full set — they render lyrics and
 * ruby with their own weight needs and must not regress on glyph coverage.
 *
 * Keep this module free of React and `window`: the server shell calls it for the
 * initial stylesheet, the client calls it again after the song loads to top up
 * families the server could not know yet.
 */

export type GoogleFontFamily = 'latin' | 'jp' | 'sc' | 'tc';

/** Which weight table to render for a family. */
export type FontWeightVariant = 'compact' | 'full';

/** Request order: stable for tests and for Google Fonts' cache key. */
export const ALL_FONT_FAMILIES: readonly GoogleFontFamily[] = ['latin', 'jp', 'sc', 'tc'];

/** Full weight set, matching every weight the app uses (issue #466 baseline). */
const FULL_WEIGHTS: Record<GoogleFontFamily, string> = {
  latin: '400;500;600;700',
  jp: '400;500;700',
  sc: '400;500;700',
  tc: '400;500;700',
};

/**
 * Compact weights for the zh-CN library cold path (issue #607).
 *
 * - Inter: 400/500 cover the library chrome. 600 (a few dialog titles) is
 *   synthesized from 500 by the browser, and 700 only appears on artist
 *   headings the library routes do not render.
 * - Noto Sans SC: keep 400 (body/titles) + 700 (headings). Dropping 500 removes
 *   roughly one third of the CJK subsets; 500 is synthesized from 400, with
 *   only a minor weight difference for the short UI strings that use it.
 */
const COMPACT_WEIGHTS: Record<GoogleFontFamily, string> = {
  latin: '400;500',
  jp: '400;500;700',
  sc: '400;700',
  tc: '400;500;700',
};

/** BCP-47 tags → family needed to render them, following `globals.css`. */
export function fontFamiliesForTags(tags: Iterable<string | null | undefined>): Set<GoogleFontFamily> {
  const families = new Set<GoogleFontFamily>();
  for (const tag of tags) {
    const normalized = tag?.trim().toLowerCase();
    if (!normalized) continue;
    if (normalized.startsWith('en') || normalized.startsWith('yue-latn')) {
      families.add('latin');
    } else if (normalized.startsWith('ja')) {
      families.add('jp');
    } else if (/^zh-(tw|hk|hant)\b/.test(normalized) || normalized.startsWith('yue')) {
      families.add('tc');
    } else if (normalized.startsWith('zh')) {
      families.add('sc');
    }
  }
  return families;
}

/**
 * UI locale (`ja` / `en` / `zh-CN` / `zh-TW`) → families it needs.
 * Every stack in `globals.css` leads with Inter, so Latin is always included.
 */
export function fontFamiliesForLocale(locale: string): Set<GoogleFontFamily> {
  return fontFamiliesForTags(['en', locale]);
}

/**
 * The zh-CN library page is the only page eligible for the compact sheet.
 * Song/lyrics/export surfaces always keep the full weights; even when their
 * tags are plain zh-CN, the full variant is preserved.
 */
export function isCompactFontPage(locale: string, pathname: string, songTags: readonly (string | null)[] | null): boolean {
  if (locale !== 'zh-CN') return false;
  // Library routes: '/', '/albums', '/artists', '/collections', '/settings'.
  // Anything under a song/editor route (or unknown) keeps the full sheet.
  if (!/^\/(?:albums|artists|collections|settings)(?:\/|$)/.test(pathname) && pathname !== '/') return false;
  // On a song page the published tags make this non-compact anyway, but guard
  // explicitly so a latent tag-publish bug cannot downgrade a lyrics page.
  return songTags === null;
}

/** Google Fonts stylesheet URL for exactly the requested families. */
export function googleFontsHref(
  families: Iterable<GoogleFontFamily>,
  variant: FontWeightVariant = 'full',
): string {
  const selected = ALL_FONT_FAMILIES.filter((family) => {
    for (const item of families) if (item === family) return true;
    return false;
  });
  if (selected.length === 0) return '';
  const weights = variant === 'compact' ? COMPACT_WEIGHTS : FULL_WEIGHTS;
  const query = selected
    .map((family) => `family=${family === 'latin' ? 'Inter' : `Noto+Sans+${family.toUpperCase()}`}:wght@${weights[family]}`)
    .join('&');
  return `https://fonts.googleapis.com/css2?${query}&display=swap`;
}
