'use client';

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { loadDictionary, type Dictionary } from './i18n-dictionaries';
import { createLocaleSwitcher, type LocaleSwitchResult } from './locale-switch';
import { createLocaleDictionaryCache } from './locale-dictionary-cache';
import { ERROR_COPY } from './i18n-error-copy';
import {
  DEFAULT_LOCALE, isLocale, LOCALE_COOKIE, LOCALE_STORAGE_KEY, localeCookieAttributes,
  localeToBCP47, type Locale,
} from './locale';

export { LOCALE_META, localeToBCP47 } from './locale';
export type { Locale } from './locale';

type I18nContextValue = {
  locale: Locale;
  bcp47: string;
  setLocale: (l: Locale) => Promise<LocaleSwitchResult>;
  t: (key: string, vars?: Record<string, string | number>) => string;
};

/**
 * The context default is the reference locale, so an out-of-provider `useI18n`
 * (error boundaries, isolated unit renders) still yields readable text.
 */
const I18nContext = createContext<I18nContextValue>({
  locale: DEFAULT_LOCALE,
  bcp47: localeToBCP47(DEFAULT_LOCALE),
  setLocale: async () => 'unavailable',
  t: (key) => {
    if (!key.startsWith('common.')) return key;
    const copy: Record<string, string> = ERROR_COPY[DEFAULT_LOCALE];
    return copy[key.slice('common.'.length)] ?? key;
  },
});

/** Keys already reported as missing, so a re-render does not spam the console. */
const warnedMissingKeys = new Set<string>();
const dictionaries = createLocaleDictionaryCache(process.env.NEXT_PUBLIC_JPLRC_DICTIONARY_REVISION, () => localStorage);

function readStoredLocale(): Locale | null {
  try {
    const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
    return isLocale(saved) ? saved : null;
  } catch {
    // Private mode / blocked storage: the server-resolved locale stands.
    return null;
  }
}

/**
 * Mirror the choice into both stores. The cookie is what lets the *server*
 * render in this language on the next request — without it the whole tree had
 * to wait for hydration, which is what made every cold start blank (issue #419).
 */
function persistLocale(locale: Locale) {
  try {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Storage may be unavailable; the cookie below still carries the choice.
  }
  document.cookie = `${LOCALE_COOKIE}=${locale}; ${localeCookieAttributes()}`;
}

export function I18nProvider({
  children,
  initialLocale,
  initialDictionary,
}: {
  children: ReactNode;
  /** Locale the server rendered with, resolved from the cookie / Accept-Language. */
  initialLocale: Locale;
  initialDictionary: Dictionary;
}) {
  const [{ locale, dictionary }, setActive] = useState({ locale: initialLocale, dictionary: initialDictionary });
  const [switcher] = useState(() => createLocaleSwitcher(
    { locale: initialLocale, dictionary: initialDictionary }, (l) => dictionaries.load(l, loadDictionary), (next) => {
      dictionaries.remember(next.locale, next.dictionary);
      persistLocale(next.locale);
      setActive(next);
    },
  ));

  useEffect(() => {
    // An SSR dictionary may never have been downloaded as a chunk. Seed the
    // same-revision disk cache so another offline document can use it too.
    dictionaries.remember(initialLocale, initialDictionary);
    // A legacy localStorage-only choice may supersede the server selection,
    // but only after its dictionary is ready, never during hydration.
    const stored = readStoredLocale();
    if (stored && stored !== initialLocale) void switcher.select(stored);
    else persistLocale(initialLocale);
    return switcher.cancel;
  }, [initialDictionary, initialLocale, switcher]);

  // Keep <html lang> in sync with the active locale, including on an in-app
  // switch, so screen readers and language tools announce the UI in the right
  // language (and the locale-matched font cascade keeps applying).
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = switcher.select;

  const t = useCallback((key: string, vars?: Record<string, string | number>): string => {
    const [ns, k] = key.split('.');

    // English singulars live in `<key>_one`; the base key stays plural so no
    // caller needs to branch on count. All four dictionaries carry the same
    // `_one` keys, so a singular variant always resolves to a real string.
    const singularKey = vars?.count === 1 ? `${k}_one` : k;
    const singularVal = dictionary[ns]?.[singularKey];
    const baseVal = dictionary[ns]?.[k] ?? key;
    let val = singularVal !== undefined && singularVal !== singularKey ? singularVal : baseVal;
    // Falling back to the key itself means this dictionary is incomplete, so the
    // UI is about to render an internal identifier. Dev builds shout about it;
    // `validate:i18n` is the CI-side counterpart that catches it before merge.
    if (val === key && process.env.NODE_ENV !== 'production' && !warnedMissingKeys.has(key)) {
      warnedMissingKeys.add(key);
      console.warn(`[i18n] missing translation key "${key}" — rendered as-is`);
    }
    if (vars) {
      for (const [rk, rv] of Object.entries(vars)) {
        val = val.replace(`{${rk}}`, String(rv));
      }
    }
    return val;
  }, [dictionary]);

  return <I18nContext.Provider value={{ locale, bcp47: localeToBCP47(locale), setLocale, t }}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}
