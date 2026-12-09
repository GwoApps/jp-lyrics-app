import type { Dictionary } from './i18n-dictionaries';
import type { Locale } from './locale';

export type LocaleSelection = { locale: Locale; dictionary: Dictionary };
export type LocaleSwitchResult = 'applied' | 'unavailable' | 'superseded';

export function createLocaleSwitcher(
  initial: LocaleSelection,
  load: (locale: Locale) => Promise<Dictionary>,
  commit: (next: LocaleSelection) => void,
) {
  let active = initial;
  let revision = 0;
  const loaded = new Map([[initial.locale, initial.dictionary]]);
  const pending = new Map<Locale, Promise<Dictionary>>();

  return {
    cancel() { revision++; },
    async select(locale: Locale): Promise<LocaleSwitchResult> {
      const intent = ++revision;
      if (locale === active.locale) { commit(active); return 'applied'; }
      let dictionary = loaded.get(locale);
      if (!dictionary) {
        try {
          let request = pending.get(locale);
          if (!request) {
            request = load(locale).finally(() => pending.delete(locale));
            pending.set(locale, request);
          }
          dictionary = await request;
          loaded.set(locale, dictionary);
        } catch {
          return intent === revision ? 'unavailable' : 'superseded';
        }
      }
      if (intent !== revision) return 'superseded';
      active = { locale, dictionary };
      commit(active);
      return 'applied';
    },
  };
}