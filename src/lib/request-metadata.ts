import { cookies, headers } from 'next/headers';
import { asLocale, LOCALE_COOKIE, localeFromLanguages, type Locale } from '@/lib/locale';

// Deployment origin for statically-resolved relative metadata URLs (issue #464).
// Song pages additionally derive a per-request origin via `resolveSiteOrigin()`.
export const configuredOrigin = (() => {
  const value = process.env.JPLRC_SITE_URL?.trim() || process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch { return null; }
})();

/**
 * Origin used to turn relative OG paths into absolute URLs (issue #464).
 *
 * Prefer the configured deployment URL so reverse proxies and multi-domain
 * setups agree on one canonical origin. Otherwise use the request's own host
 * header (the layout already reads `headers()` for the locale), so a container
 * never falls back to `http://localhost:3000`.
 */
export async function resolveSiteOrigin(): Promise<string | null> {
  if (configuredOrigin) return configuredOrigin.origin;
  const headerStore = await headers();
  const host = headerStore.get('x-forwarded-host') ?? headerStore.get('host');
  if (!host) return null;
  const proto = headerStore.get('x-forwarded-proto') === 'http' ? 'http:' : 'https:';
  try {
    return new URL(`${proto}//${host}`).origin;
  } catch { return null; }
}

/**
 * The reader's locale for this request (issue #419). Reading it on the server is
 * what lets the first byte carry real text; without it the tree had to stay
 * empty until hydration, so every cold start began with a blank page.
 *
 * - `jplrc-locale` cookie: the reader's own choice, mirrored there by
 *   `I18nProvider` so a *second* visit never has to guess.
 * - `Accept-Language`: the browser's preference, used for the first visit —
 *   it is exactly what `navigator.languages` would have reported client-side,
 *   so the server and `I18nProvider`'s reconciler agree and there is no flash.
 *
 * Reading cookies/headers opts the route into dynamic rendering. That is
 * already true for every song route (they read the session), the shell is cheap
 * to render, and the service worker keeps navigations network-first — so the
 * trade is a per-request HTML render for a first paint that has content in it.
 */
export async function readRequestLocaleForMetadata(): Promise<Locale> {
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  const chosen = cookieStore.get(LOCALE_COOKIE)?.value;
  if (chosen && asLocale(chosen) === chosen) return asLocale(chosen);
  return localeFromLanguages(parseAcceptLanguage(headerStore.get('accept-language')));
}

/**
 * `Accept-Language` → tags in preference order, dropping the `;q=` weights.
 * Good enough for picking among four languages; a full q-sort would not change
 * the answer for any real browser request.
 */
function parseAcceptLanguage(header: string | null): string[] {
  if (!header) return [];
  return header
    .split(',')
    .map((part) => part.split(';')[0].trim())
    .filter(Boolean);
}
