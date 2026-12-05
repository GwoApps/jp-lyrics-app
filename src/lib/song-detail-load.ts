/**
 * ISSUE #649 — decide whether the first song-detail response already satisfies
 * the resolved translation target language.
 *
 * The mount fetch starts before `/api/me/settings` resolves, so it generally
 * uses the unprojected endpoint. Re-projecting unconditionally downloads the
 * same JSON twice when the default response already carries the requested
 * language. Reuse that response only when it is stamped with a *valid* tag
 * equal to the effective target; otherwise (different language, missing
 * stamp, or an offline copy) keep the reproject path.
 */
import { isLanguageTag } from './target-lang.ts';

export interface SongDetailLoadInput {
  /** Language used in the first request (`''` = unprojected). */
  requestedLang: string | null | undefined;
  /** `lyrics_translation_lang` returned by that request. */
  recordedLang: string | null | undefined;
  /** Effective target language once settings resolve. */
  targetLang: string | null | undefined;
  /** True when the first response came from the offline cache. */
  offlineCopy?: boolean;
}

/** Can the first response be reused instead of a projected re-fetch? */
export function canReuseFirstDetailLoad({
  requestedLang, recordedLang, targetLang, offlineCopy,
}: SongDetailLoadInput): boolean {
  if (offlineCopy) return false;
  const requested = (requestedLang ?? '').trim();
  const recorded = (recordedLang ?? '').trim();
  const target = (targetLang ?? '').trim();
  // A projected load was already made with the final language; no follow-up
  // is needed whatever the server stamped on it (e.g. unknown-language
  // fallback returns the default view).
  if (requested && isLanguageTag(requested) && requested === target) return true;
  // Only a valid, explicit stamp proves what language the unprojected JSON
  // actually holds. An unrecorded stamp may be a legacy translation in any
  // language, so it cannot justify skipping the projection.
  return !requested && !!target && isLanguageTag(recorded) && recorded === target;
}
