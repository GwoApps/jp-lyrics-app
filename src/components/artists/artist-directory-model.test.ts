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
