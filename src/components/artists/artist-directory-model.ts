import { compareArtistNames } from '@/lib/artists';
import { foldKatakanaToHiragana } from '@/lib/japanese-fold';
import { romanizeJapanese } from '@/lib/romaji';
import { matchesSearchTerms, normalizeSearchText, searchTerms } from '@/lib/search-normalize';
import type { LibraryArtist } from './types';

export type ArtistDirectorySort = 'name' | 'songCount';

// Verified artist readings, not general-purpose dictionary guesses about names.
const knownReadings = new Map([
  ['藍月なくる', 'あいつきなくる'], // https://aitsukinakuru.com/
  ['明透', 'あす'], // https://kamitsubaki.jp/artist/asu/
  ['東雪蓮', 'あずませれん'], // https://magazine.tunecore.co.jp/newrelease/243688/?lang=en (Seren Azuma)
  ['天川はの', 'あまかわはの'], // https://www.tunecore.co.jp/artists/Hano-Amakawa-?lang=ja
  ['有村麻央', 'ありむらまお'], // https://gakuen.idolmaster-official.jp/idol/mao/
  ['存流', 'ある'], // https://kamitsubaki.jp/discography/aru/2257/
  ['稀羽すう', 'うすわすう'], // https://www.tunecore.co.jp/artists/Suu_Usuwa?lang=ja
  ['花譜', 'かふ'], // https://kaf.kamitsubaki.jp/about/
  ['鹿あるく', 'しかあるく'], // https://www.nicovideo.jp/watch/so43068777
  ['竹内アンナ', 'たけうちあんな'], // https://www.sma.co.jp/s/sma/news/detail/111413
  ['棗いつき', 'なつめいつき'], // https://itsukinatsume.com/#top_profile
  ['初星学園', 'はつぼしがくえん'], // https://gakuen-label.idolmaster-official.jp/news/duetsongcollection
  ['氷渡香名江', 'ひわたりかなえ'], // https://www.vip-times.co.jp/advanceinfo/tomorrow-x-together%e3%80%817%e4%bd%8d%e3%81%ab%e5%88%9d%e7%99%bb%e5%a0%b4/
  ['現実みろ', 'りあるみろ'], // https://shiritaikun.jp/9571/
  ['HACHI', 'はち'], // https://hachi-official.jp/about/ (HACHI（ハチ）)
]);

const kanaRows = [
  'あいうえおぁぃぅぇぉ', 'かきくけこゕゖ', 'さしすせそ', 'たちつてとっ', 'なにぬねの',
  'はひふへほ', 'まみむめも', 'やゆよゃゅょ', 'らりるれろ', 'わゐゑをんゎ',
];
const kanaIndex = new Map(kanaRows.flatMap((row) => [...row].map((kana) => [kana, row[0]] as const)));
const indexOrder = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', ...kanaRows.map((row) => row[0]), '#'];
const latinCollator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const japaneseCollator = new Intl.Collator('ja', { numeric: true });

function indexLabel(sortKey: string): string {
  // Use the base character for indexing (É → E, が → か), but retain accents
  // and voicing in the complete sort key passed to the collator.
  const initial = sortKey.normalize('NFD')[0] ?? '';
  if (/^[a-z]$/.test(initial)) return initial.toUpperCase();
  return kanaIndex.get(initial) ?? '#';
}

function artistReading(bareName: string): string | undefined {
  // Latin and kana initials already tell us where to index. Use a verified
  // reading only for Han initials, or as a search alias for a Latin credit that
  // the official source also publishes in kana (HACHI（ハチ）, #608). Accept
  // spaced credits and decorative wrappers without normalizing the artist's
  // identity, link, or visible spelling.
  if (!/^[\p{Script=Han}\p{Script=Latin}]/u.test(bareName)) return undefined;
  // Strip marks attached to decorations (e.g. ❤️), not marks attached to letters.
  return knownReadings.get(bareName.replace(/(?:[^\p{L}\p{M}\p{N}]\p{M}*)+$/u, '').replace(/\s+/g, ''));
}

function compactRomaji(value: string): string {
  return value.normalize('NFD').replace(/([aeiou])[\u0302\u0304]/g, '$1').replace(/[\s.'’・-]+/gu, '');
}

// Treat long vowels as optional for the alias only, not for literal artist names.
function shortenRomajiVowels(value: string): string {
  return value.replace(/aa|ii|uu|ee|oo|ou/g, (pair) => pair[0]);
}

function matchesArtistSearch(displayKey: string, reading: string | undefined, terms: readonly string[]): boolean {
  if (terms.length === 0) return true;
  const name = normalizeSearchText(displayKey);
  const literal = reading ? `${name} ${reading}` : name;
  if (matchesSearchTerms(literal, terms)) return true;

  const missing = terms.filter((term) => !literal.includes(term)).map(compactRomaji).filter(Boolean);
  if (!missing.length || missing.some((term) => !/^[a-z0-9]+$/.test(term) || !/[a-z]/.test(term))) return false;

  // Only verified readings or visible kana become aliases. Latin and unread
  // kanji are boundaries, so neither has its spelling relaxed or guessed.
  const phrases = (reading ?? displayKey).match(/[ぁ-ゖァ-ヺ][ぁ-ゖァ-ヺーゝゞヽヾ\s.'’・-]*/gu) ?? [];
  const aliases = phrases.map((phrase) => {
    const exact = compactRomaji(phrase.replace(/[ぁ-ゖァ-ヺーゝゞヽヾ]+/gu, (kana) => romanizeJapanese(kana)));
    return { exact, shortened: shortenRomajiVowels(exact) };
  });
  return missing.every((term) => {
    const shortened = shortenRomajiVowels(term);
    return aliases.some((alias) => alias.exact.includes(term) || alias.shortened.includes(shortened));
  });
}

export interface ArtistDirectoryGroup {
  label: string;
  artists: LibraryArtist[];
}

type ArtistDirectory =
  | { sort: 'name'; count: number; groups: ArtistDirectoryGroup[] }
  | { sort: 'songCount'; count: number; artists: LibraryArtist[] };

export function buildArtistDirectory(artists: readonly LibraryArtist[], query: string, sort: ArtistDirectorySort): ArtistDirectory {
  const terms = searchTerms(query);
  const entries = artists.flatMap((artist) => {
    const displayKey = artist.name.normalize('NFKC').trim();
    // Skip decorations, including emoji joiners/selectors, but keep actual
    // leading numbers in #. Work on the text before the search-specific fold.
    const bareName = displayKey.replace(/^[^\p{L}\p{N}]+/u, '');
    const reading = artistReading(bareName);
    if (!matchesArtistSearch(displayKey, reading, terms)) return [];
    // A verified reading only orders Han credits; a Latin credit keeps its own
    // initial so its kana alias never moves it into the kana rows.
    const readingKey = reading && /^\p{Script=Han}/u.test(bareName) ? reading : undefined;
    const rawKey = readingKey ?? (bareName || displayKey).toLowerCase().replace(/\s+/g, ' ');
    // Decompose before folding so ヷ becomes voiced わ, not the search approximation ゔ.
    const sortKey = foldKatakanaToHiragana(rawKey.normalize('NFD')).normalize('NFC');
    const label = indexLabel(sortKey);
    return [{ artist, sortKey, label, rank: indexOrder.indexOf(label) }];
  });
  entries.sort((a, b) => {
    const byCount = sort === 'songCount' ? b.artist.songCount - a.artist.songCount : 0;
    const collator = /^[A-Z]$/.test(a.label) ? latinCollator : japaneseCollator;
    return byCount || a.rank - b.rank || collator.compare(a.sortKey, b.sortKey)
      || compareArtistNames(a.artist.name, b.artist.name);
  });

  if (sort === 'songCount') return { sort, count: entries.length, artists: entries.map(({ artist }) => artist) };
  const groups: ArtistDirectoryGroup[] = [];
  for (const { artist, label } of entries) {
    const last = groups.at(-1);
    if (last?.label === label) last.artists.push(artist);
    else groups.push({ label, artists: [artist] });
  }
  return { sort, count: entries.length, groups };
}
