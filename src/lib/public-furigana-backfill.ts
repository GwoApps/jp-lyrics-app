import { detectCantoneseLyrics } from './lyrics-reading';
import type { FuriganaLine } from './types';

/** The admin repair fills empty Japanese slots only; manual data is never replaceable. */
export function canBackfillPublicFurigana(song: {
  isPublic: unknown;
  readingScheme: unknown;
  readingSchemeConfirmed: unknown;
  lyricsFurigana: unknown;
  lyricsRaw: string;
}): boolean {
  return song.isPublic === 1 && song.readingScheme === 'ja-kana' && song.lyricsFurigana === '[]'
    && /\p{Script=Han}/u.test(song.lyricsRaw)
    // A default ja-kana value does not identify Han-only Chinese lyrics.
    && (song.readingSchemeConfirmed === 1 || /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(song.lyricsRaw))
    && !detectCantoneseLyrics(song.lyricsRaw).suggested;
}

export function hasAnnotatedReading(lines: FuriganaLine[]): boolean {
  return lines.some(({ segments }) => segments.some(({ text, reading }) => reading.trim() !== '' && text !== reading));
}