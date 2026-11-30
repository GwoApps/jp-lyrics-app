import { compareArtistNames } from '@/lib/artists';
import { matchesSearchTerms, normalizeSearchText, searchTerms } from '@/lib/search-normalize';
import type { LibraryArtist } from './types';

export type ArtistDirectorySort = 'name' | 'songCount';

// Artist/label-confirmed readings. General Japanese dictionaries cannot reliably
// read proper names (e.g. 現実みろ is りあるみろ, not げんじつみろ).
const knownReadings = new Map([
  ['明透', 'あす'], // https://kamitsubaki.jp/news/2025/05/07/7180/
  ['稀羽すう', 'うすわすう'], // https://www.tunecore.co.jp/artists/Suu_Usuwa?lang=ja
  ['花譜', 'かふ'], // https://kaf.kamitsubaki.jp/about/
  ['鹿あるく', 'しかあるく'], // https://www.nicovideo.jp/watch/so43068777
  ['棗いつき', 'なつめいつき'], // https://artist.cdjournal.com/a/natsume-itsuki/248675
  ['現実みろ', 'りあるみろ'], // https://note.com/realmiro/n/nb5e121e83833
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
    const name = normalizeSearchText(artist.name);
    const reading = knownReadings.get(artist.name.normalize('NFKC').trim());
    if (!matchesSearchTerms(reading ? `${name} ${reading}` : name, terms)) return [];
    const rawKey = reading ?? name;
    // Skip decorations as well as the variation selectors and joiners that
    // can be part of an emoji prefix. An actual leading digit stays in #.
    const sortKey = rawKey.replace(/^[^\p{L}\p{N}]+/u, '') || rawKey;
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
