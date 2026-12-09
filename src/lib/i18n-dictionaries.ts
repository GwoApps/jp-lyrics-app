import type { Locale } from './locale';

export type Dictionary = Record<string, Record<string, string>>;

// Explicit import boundaries keep each language in its own browser chunk.
const loaders = {
  ja: () => import('@/i18n/ja.json'),
  en: () => import('@/i18n/en.json'),
  'zh-CN': () => import('@/i18n/zh-CN.json'),
  'zh-TW': () => import('@/i18n/zh-TW.json'),
} satisfies Record<Locale, () => Promise<{ default: Dictionary }>>;

export async function loadDictionary(locale: Locale): Promise<Dictionary> {
  return (await loaders[locale]()).default;
}