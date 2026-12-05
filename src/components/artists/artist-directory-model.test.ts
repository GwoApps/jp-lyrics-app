import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildArtistDirectory } from './artist-directory-model.ts';

const artist = (name: string, songCount = 1) => ({ name, songCount, albumCount: 0 });
const groupsFor = (names: string[]) => {
  const result = buildArtistDirectory(names.map((name) => artist(name)), '', 'name');
  assert.equal(result.sort, 'name');
  return result.groups.map(({ label, artists }) => [label, artists.map(({ name }) => name)]);
};

test('orders Latin initials, kana rows, and unclassified names without losing entries', () => {
  assert.deepEqual(groupsFor(['未知名義', 'れをる', 'Waive', 'Étoile', 'ｚｅｒｏ', 'Ａｉｍｅｒ', '9mm', '★', 'Ängel', '「ビー」']), [
    ['A', ['Ａｉｍｅｒ', 'Ängel']], ['E', ['Étoile']], ['W', ['Waive']], ['Z', ['ｚｅｒｏ']],
    ['は', ['「ビー」']], ['ら', ['れをる']], ['#', ['★', '9mm', '未知名義']],
  ]);
});

test('treats complete emoji prefixes like other decorations without discarding numeric starts', () => {
  assert.deepEqual(groupsFor(['⭐Aimer', '⭐️Aimer', '👩‍🎤Aimer', '🎙️ギタリスト', '9mm', '⭐️']), [
    ['A', ['⭐Aimer', '⭐️Aimer', '👩‍🎤Aimer']], ['か', ['🎙️ギタリスト']], ['#', ['⭐️', '9mm']],
  ]);
});

test('uses real Japanese artist readings, folds both kana scripts and groups voiced and small kana', () => {
  assert.deepEqual(groupsFor(['花譜', '現実みろ', '鹿あるく', '棗いつき', '稀羽すう', '明透', 'ｳﾞｧﾝ', 'ギタリスト', 'シユ', 'っち', 'ょる', 'わかな']), [
    ['あ', ['明透', 'ｳﾞｧﾝ', '稀羽すう']], ['か', ['花譜', 'ギタリスト']], ['さ', ['鹿あるく', 'シユ']],
    ['た', ['っち']], ['な', ['棗いつき']], ['や', ['ょる']], ['ら', ['現実みろ']], ['わ', ['わかな']],
  ]);
});

test('indexes Japanese credits by their verified readings without transliterating Latin names', () => {
  assert.deepEqual(groupsFor([
    '初星学園', '存流', '竹内アンナ', '天川はの', '東 雪蓮', '氷渡香名江', '有村麻央', '藍月なくる',
    '★Hatsune Miku', 'Kanae Hiwatari', 'Seren Azuma', '未知名義',
  ]), [
    ['H', ['★Hatsune Miku']], ['K', ['Kanae Hiwatari']], ['S', ['Seren Azuma']],
    ['あ', ['藍月なくる', '東 雪蓮', '天川はの', '有村麻央', '存流']],
    ['た', ['竹内アンナ']], ['は', ['初星学園', '氷渡香名江']], ['#', ['未知名義']],
  ]);
});

test('keeps the original credit while looking up readings through decorations and spacing variants', () => {
  const artists = ['【花譜】', '🎙️現実みろ', '東雪蓮', '東　雪蓮', '9棗いつき'].map((name) => artist(name));
  assert.deepEqual(groupsFor(artists.map(({ name }) => name)), [
    ['あ', ['東　雪蓮', '東雪蓮']], ['か', ['【花譜】']], ['ら', ['🎙️現実みろ']], ['#', ['9棗いつき']],
  ]);
  const result = buildArtistDirectory(artists, 'ｶﾌ', 'name');
  assert.deepEqual(result, { sort: 'name', count: 1, groups: [{ label: 'か', artists: [artists[0]] }] });
});

test('ignores complete trailing emoji for reading lookup without changing the display credit', () => {
  const artists = ['花譜❤️', '花譜🏳️‍🌈'].map((name) => artist(name));
  const expected = { sort: 'name', count: 2, groups: [{ label: 'か', artists }] };
  assert.deepEqual(buildArtistDirectory(artists, '', 'name'), expected);
  assert.deepEqual(buildArtistDirectory(artists, 'ｶﾌ', 'name'), expected);
});

test('uses the actual kana base for the voiced wa row, not the approximate search fold', () => {
  assert.deepEqual(groupsFor(['ヷ', 'ヴ', 'ヸ', 'ヹ', 'ヺ']), [
    ['あ', ['ヴ']], ['わ', ['ヷ', 'ヸ', 'ヹ', 'ヺ']],
  ]);
});

test('count mode sorts descending, breaks ties by name, and does not mutate the source', () => {
  const artists = [artist('とも', 3), artist('Zulu', 7), artist('Beta', 3), artist('Alpha', 3)];
  const result = buildArtistDirectory(artists, '', 'songCount');
  assert.deepEqual(result, { sort: 'songCount', count: 4, artists: [artists[1], artists[3], artists[2], artists[0]] });
  assert.deepEqual(artists.map(({ name }) => name), ['とも', 'Zulu', 'Beta', 'Alpha']);
});

test('search keeps the selected order and limits groups to matches by name or kana reading', () => {
  const artists = [artist('現実みろ'), artist('Aimer', 8), artist('リアルビート', 2), artist('明透')];
  assert.deepEqual(buildArtistDirectory(artists, 'ﾘｱﾙ', 'name'), {
    sort: 'name', count: 2, groups: [{ label: 'ら', artists: [artists[2], artists[0]] }],
  });
  assert.deepEqual(buildArtistDirectory(artists, 'リアル', 'songCount'), {
    sort: 'songCount', count: 2, artists: [artists[2], artists[0]],
  });
  assert.deepEqual(buildArtistDirectory(artists, 'absent', 'name'), { sort: 'name', count: 0, groups: [] });
});

test('searches verified readings and visible kana by romaji without changing names or index groups', () => {
  const artists = [artist('【棗いつき】', 2), artist('なつめ会', 6), artist('ｼﾕ', 3), artist('Hatsune Miku', 4), artist('櫻ミク', 5)];
  const search = (query: string) => buildArtistDirectory(artists, query, 'name');
  const itsuki = { sort: 'name', count: 1, groups: [{ label: 'な', artists: [artists[0]] }] };
  for (const query of ['NATSUMEITSUKI', 'Ｎａｔｓｕｍｅ　Ｉｔｓｕｋｉ', 'なつめ itsuki', 'itsuki']) {
    assert.deepEqual(search(query), itsuki, query);
  }
  assert.deepEqual(search('shiyu'), { sort: 'name', count: 1, groups: [{ label: 'さ', artists: [artists[2]] }] });
  assert.deepEqual(search('hatsune'), { sort: 'name', count: 1, groups: [{ label: 'H', artists: [artists[3]] }] });
  assert.deepEqual(search('sakuramiku'), { sort: 'name', count: 0, groups: [] });
  assert.deepEqual(search('miku'), { sort: 'name', count: 2, groups: [{ label: 'H', artists: [artists[3]] }, { label: '#', artists: [artists[4]] }] });
  assert.deepEqual(buildArtistDirectory(artists, 'natsume', 'songCount'), { sort: 'songCount', count: 2, artists: [artists[1], artists[0]] });
});

test('accepts common long-vowel spellings and optional romaji separators without fuzzing Latin credits', () => {
  const artists = ['きょうこ', 'スーパー・ジョー', 'しんいち', 'Aaroo', 'Aaroo ミク'].map((name) => artist(name));
  const matches = (query: string) => {
    const results = buildArtistDirectory(artists, query, 'songCount');
    assert.equal(results.sort, 'songCount');
    return results.artists.map(({ name }) => name);
  };
  for (const query of ['kyouko', 'kyōko', 'kyoko', 'kyooko']) assert.deepEqual(matches(query), ['きょうこ'], query);
  for (const query of ['suupaajoo', 'sūpā jō', 'supa-jo', 'sūpā - jō']) assert.deepEqual(matches(query), ['スーパー・ジョー'], query);
  for (const query of ["shin’ichi", 'shinichi']) assert.deepEqual(matches(query), ['しんいち'], query);
  assert.deepEqual(matches('aaro'), ['Aaroo', 'Aaroo ミク']);
  assert.deepEqual(matches('aroa'), []);
  assert.deepEqual(matches('aaroō'), []);
  assert.deepEqual(matches('---'), []);
});

test('keeps visible Latin text literal when the same credit also contains Japanese kana', () => {
  const names = [artist('Aaroo ミク'), artist('Aaroo')];
  const match = (query: string) => buildArtistDirectory(names, query, 'songCount');
  assert.deepEqual(match('aaroō'), { sort: 'songCount', count: 0, artists: [] });
  assert.deepEqual(match('aaroo miku'), { sort: 'songCount', count: 1, artists: [names[0]] });
});

test('finds a verified kana reading of a Latin credit under either script without moving it out of the Latin rows', () => {
  const artists = [artist('HACHI', 6), artist('Hatsune Miku', 4), artist('八', 1)];
  const hachi = { sort: 'name', count: 1, groups: [{ label: 'H', artists: [artists[0]] }] };
  const search = (query: string) => buildArtistDirectory(artists, query, 'name');
  for (const query of ['hachi', 'ﾊﾁ', 'ハチ', 'HACHI']) assert.deepEqual(search(query), hachi, query);
  const found = search('ハチ');
  assert.deepEqual(found.sort === 'name' ? found.groups : [], [{ label: 'H', artists: [artists[0]] }]);
  // The reading is a search alias only: it never relabels the row or invents matches.
  assert.deepEqual(groupsFor(['HACHI']), [['H', ['HACHI']]]);
  assert.deepEqual(search('absent'), { sort: 'name', count: 0, groups: [] });
});
