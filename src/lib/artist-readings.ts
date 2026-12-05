/**
 * Verified Japanese readings for artists in this library (ISSUE #628).
 *
 * These are checked against official sources, not dictionary guesses. They are
 * shared by the artist directory and by song search so a credit such as 「花譜」
 * can be found by its real reading `kafu` on every page. Keys keep their
 * original spelling and visible credits are never rewritten — readings are a
 * search/index-only concern.
 */
export const VERIFIED_ARTIST_READINGS: ReadonlyMap<string, string> = new Map([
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

/** Strip decorative wrappers and spacing so a credit can reach its verified reading. */
export function bareArtistName(name: string): string {
  return name.normalize('NFKC')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    // Strip marks attached to decorations (e.g. ❤️), not marks attached to letters.
    .replace(/(?:[^\p{L}\p{M}\p{N}]\p{M}*)+$/u, '')
    .replace(/\s+/g, '');
}

/**
 * Does this credit start with Han? A verified reading only decides the index
 * row of a Han credit; a Latin credit keeps its own initial (ISSUE #608).
 */
export function readingDrivesSort(displayName: string): boolean {
  return /^\p{Script=Han}/u.test(bareArtistName(displayName));
}

/**
 * Verified kana reading for a credit, or `undefined` for unknown names.
 *
 * Han credits get their reading for sorting and search. A Latin credit that the
 * official source also publishes in kana (HACHI（ハチ）, ISSUE #608) gets it as a
 * search alias only — callers must pair this with `readingDrivesSort` before
 * letting it change a visible row.
 */
export function verifiedArtistReading(displayName: string): string | undefined {
  const bare = bareArtistName(displayName);
  if (!/^[\p{Script=Han}\p{Script=Latin}]/u.test(bare)) return undefined;
  return VERIFIED_ARTIST_READINGS.get(bare);
}
