import type { Dictionary } from './i18n-dictionaries';
import type { Locale } from './locale';

type DictionaryStorage = Pick<Storage, 'getItem' | 'setItem'>;

function isDictionary(value: unknown): value is Dictionary {
  const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
  return isRecord(value) && isRecord(value.common) && typeof value.common.language === 'string'
    && Object.values(value).every((section) => isRecord(section) && Object.values(section).every((entry) => typeof entry === 'string'));
}

/** At most one versioned public dictionary per supported locale. */
export function createLocaleDictionaryCache(revision: string | undefined, getStorage: () => DictionaryStorage) {
  const key = (locale: Locale) => `jplrc-ui-dictionary:${locale}`;

  function read(locale: Locale): Dictionary | null {
    if (!revision) return null;
    try {
      const entry = JSON.parse(getStorage().getItem(key(locale)) ?? 'null');
      return entry?.revision === revision && isDictionary(entry.dictionary) ? entry.dictionary : null;
    } catch {
      return null;
    }
  }

  return {
    read,
    remember(locale: Locale, dictionary: Dictionary) {
      if (!revision) return;
      try {
        const storage = getStorage();
        if (read(locale)) return;
        storage.setItem(key(locale), JSON.stringify({ revision, dictionary }));
      } catch { /* Disabled storage or exhausted quota: keep the in-document fallback. */ }
    },
    async load(locale: Locale, fetchDictionary: (locale: Locale) => Promise<Dictionary>): Promise<Dictionary> {
      return read(locale) ?? fetchDictionary(locale);
    },
  };
}