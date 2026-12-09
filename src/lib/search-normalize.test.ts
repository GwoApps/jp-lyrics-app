import assert from 'node:assert/strict';
import test from 'node:test';
import {
  matchesSearchTerms,
  matchesSongSearch,
  normalizeSearchText,
  searchTerms,
  songSearchText,
  buildLyricSearchLines,
  buildLyricSearchText,
  buildSongSearchAliases,
} from './search-normalize.ts';

test('katakana queries fold onto the hiragana spelling of the same reading', () => {
  // ISSUE #426: 「サヨナラ」 in katakana used to return 0 of 25 songs.
  assert.equal(normalizeSearchText('サヨナラ'), normalizeSearchText('さよなら'));
  assert.equal(normalizeSearchText('さよならのキス'), 'さよならのきす');
  // Halfwidth katakana is NFKC's job, and it must land on the same value.
  assert.equal(normalizeSearchText('ｻﾖﾅﾗ'), 'さよなら');
  // The long vowel mark is a length marker, not a letter — both scripts keep it.
  assert.equal(normalizeSearchText('コーヒー'), 'こーひー');
});

test('full-width latin from a Japanese IME matches the ascii spelling', () => {
  assert.equal(normalizeSearchText('ｓｅａｇｌａｓｓ'), 'seaglass');
  assert.equal(normalizeSearchText('SEAGLASS'), 'seaglass');
  assert.equal(normalizeSearchText('Dive iN'), 'dive in');
});

test('whitespace collapses but survives, so multi-word queries can AND', () => {
  assert.deepEqual(searchTerms('  さよなら   frequency '), ['さよなら', 'frequency']);
  assert.deepEqual(searchTerms('　'), []);
  assert.deepEqual(searchTerms(''), []);
});

test('title, artist and album all feed the same haystack', () => {
  const song = { title: 'さよならのキス', artist: 'あいみょん', spotify_album: 'Dive iN' };
  assert.equal(songSearchText(song), 'さよならのきす あいみょん dive in');
  // Missing album / artist never leaks an `undefined` or `null` into the haystack.
  assert.equal(songSearchText({ title: 'seaglass', artist: null }), 'seaglass');
  assert.equal(songSearchText({ title: 'seaglass', spotify_album: undefined }), 'seaglass');
});

test('every term must appear, and the album is searchable from the song list too', () => {
  const song = { title: 'seaglass', artist: 'Aimer', spotify_album: 'Dive iN' };
  const haystack = songSearchText(song);
  assert.ok(matchesSearchTerms(haystack, searchTerms('ｄｉｖｅ')));
  assert.ok(matchesSearchTerms(haystack, searchTerms('SEAGLASS dive')));
  assert.equal(matchesSearchTerms(haystack, searchTerms('seaglass missing')), false);
  // No terms means "not filtering", which the callers check for explicitly.
  assert.ok(matchesSearchTerms(haystack, []));
});

test('ISSUE #475: romaji readings and translations are searchable through the derived lyric text', () => {
  const song = {
    title: '落花',
    artist: 'Unknown',
    search_text: buildLyricSearchText({
      lyrics_furigana: JSON.stringify([
        { segments: [{ text: '落花', reading: 'らくか' }] },
        { segments: [{ text: '流', reading: 'りゅう' }] },
      ]),
      lyrics_translation: JSON.stringify(['落下する花', 'Falling blossoms']),
    }),
  };
  // A reader who types romaji finds a song whose title is only Japanese.
  assert.ok(matchesSearchTerms(songSearchText(song), searchTerms('rakuka')));
  assert.ok(matchesSearchTerms(songSearchText(song), searchTerms('ryu')));
  // Chinese/English translation words land in the same haystack.
  assert.ok(matchesSearchTerms(songSearchText(song), searchTerms('落下')));
  assert.ok(matchesSearchTerms(songSearchText(song), searchTerms('falling')));
  // The canonical example in the issue: romaji query for a kana/kanji lyric.
  const kanaSong = {
    title: 'サヨナラ',
    search_text: buildLyricSearchText({
      lyrics_furigana: JSON.stringify([{ segments: [{ text: 'サヨナラ', reading: 'サヨナラ' }] }]),
    }),
  };
  assert.ok(matchesSearchTerms(songSearchText(kanaSong), searchTerms('sayonara')));
});

test('ISSUE #679: each furigana line is romanized as one whole reading', () => {
  const input = {
    lyrics_furigana: JSON.stringify([
      { segments: [
        // Issue's first line: 抜(ぬ) / け / 出(だ) / そ / う / か.
        { text: 'ねえ', reading: '' }, { text: '抜', reading: 'ぬ' }, { text: 'け', reading: '' },
        { text: '出', reading: 'だ' }, { text: 'そ', reading: '' }, { text: 'う', reading: '' }, { text: 'か', reading: '' },
      ] },
      { segments: [{ text: '風', reading: 'かぜ' }, { text: 'が', reading: '', pos: '助詞' }, { text: '吹', reading: 'ふ' }, { text: 'く', reading: '' }] },
      { segments: [] },
    ]),
  };
  const lines = buildLyricSearchLines(input);
  assert.deepEqual(lines, [
    { text: 'neenukedasouka', folded: 'neenukedasouka' },
    { text: 'kazegafuku', folded: 'kazegafuku' },
  ]);
  // The whole word and the whole line are queryable from the same haystack.
  const haystack = songSearchText({ title: '歌', search_text: buildLyricSearchText(input) });
  for (const query of ['nukedasou', 'nee nukedasou', 'nukedasouka', 'kazegafuku']) {
    assert.ok(matchesSearchTerms(haystack, searchTerms(query)), query);
  }
  // No per-segment fragments are emitted as "lines" any more.
  assert.equal(lines.some((line) => line.folded === 'nu' || line.folded === 'da'), false);
});

test('ISSUE #679: split okurigana and particle readings survive whole-line romanization', () => {
  const input = {
    lyrics_furigana: JSON.stringify([
      { segments: [
        { text: '取', reading: 'と' }, { text: 'り', reading: '', joinPrev: true },
        { text: '扱', reading: 'あつか', joinPrev: true }, { text: 'い', reading: '', joinPrev: true },
        { text: '、', reading: '' }, { text: '彼', reading: 'かれ' }, { text: 'は', reading: '', pos: '助詞' },
      ] },
    ]),
  };
  const lines = buildLyricSearchLines(input);
  assert.deepEqual(lines, [{ text: 'toriatsukai、karewa', folded: 'toriatsukai、karewa' }]);
  assert.ok(matchesSearchTerms(songSearchText({ title: 'x', search_text: buildLyricSearchText(input) }), ['toriatsukai']));
});

test('ISSUE #475: malformed lyric caches never shift lines or leak JSON fragments', () => {
  assert.equal(buildLyricSearchText({ lyrics_furigana: '{broken', lyrics_translation: '["truncated' }), '');
  assert.equal(buildLyricSearchText({ lyrics_furigana: '[]', lyrics_translation: JSON.stringify([null, 'Second', 42]) }), 'second');
  assert.equal(buildLyricSearchText({}), '');
  // No derived text: the original title/artist/album haystack is unchanged.
  const base = { title: 'seaglass', artist: 'Aimer', spotify_album: 'Dive iN' };
  assert.equal(songSearchText(base), 'seaglass aimer dive in');
});

test('ISSUE #538: search text indexes every stored translation language', () => {
  const text = buildLyricSearchText({
    lyrics_translation: JSON.stringify(['Falling blossoms']),
    all_translations: [JSON.stringify(['落下する花']), JSON.stringify(['落花'])],
  });
  assert.match(text, /falling blossoms/);
  assert.match(text, /落下する花/);
  assert.match(text, /落花/);
  // SQLite json_group_array returns a JSON string in raw SQL projections.
  assert.match(buildLyricSearchText({ all_translations: '[["one"],["two"]]' }), /one two/);
});

test('ISSUE #628: verified artist readings become search-only romaji aliases', () => {
  const song = {
    title: '歌',
    artist: '花譜, 現実みろ, 未知名義, Aimer',
    search_aliases: buildSongSearchAliases({
      artist: '花譜, 現実みろ, 未知名義, Aimer',
      lyrics_furigana: null,
    }),
  };
  // Verified readings (#608/#611): 花譜→kafu, 現実みろ→riarumiro.
  for (const query of ['kafu', 'KAFU', 'ｋａｆｕ', 'riaru', 'riarumiro']) {
    assert.ok(matchesSongSearch(song, searchTerms(query)), query);
  }
  // Unknown kanji and ordinary Latin names are not guessed or fuzzed.
  for (const query of ['michishimegi', 'aimeru', 'kahu', 'kafuX']) {
    assert.equal(matchesSongSearch(song, searchTerms(query)), false, query);
  }
  // Formal credits and visible romanization are untouched.
  assert.equal(songSearchText(song), '歌 花譜, 現実みろ, 未知名義, aimer');
  assert.equal(song.search_aliases.length > 0, true);
});

test('ISSUE #628: long vowels, geminates and n variants of verified kana readings match', () => {
  const lyrics_furigana = JSON.stringify([
    { segments: [{ text: '東京', reading: 'とうきょう' }] },
    { segments: [{ text: '特急', reading: 'とっきゅう' }] },
    { segments: [{ text: '権現', reading: 'ごんげん' }] },
    { segments: [{ text: '京', reading: 'きょう' }] },
  ]);
  const song = { title: '曲', artist: '未知', search_aliases: buildSongSearchAliases({ artist: '未知', lyrics_furigana }) };
  const hit = (query: string) => matchesSongSearch(song, searchTerms(query));
  // Long vowel: Hepburn ou/oo, macron and compact o all spell the same reading.
  for (const query of ['toukyou', 'tookyoo', 'tōkyō', 'tokyo']) assert.ok(hit(query), query);
  // Geminate っ: doubled or single consonant.
  for (const query of ['tokkyuu', 'tokkyu']) assert.ok(hit(query), query);
  // 拨音 ん: gongen / gonngen and the n' boundary.
  for (const query of ['gongen', 'gonngen']) assert.ok(hit(query), query);
  // Negative fixtures: plausible but wrong spellings never match.
  for (const query of ['kahu', 'tokiyou', 'gonnenn', 'swagga', 'wong', 'kyoko']) {
    assert.equal(hit(query), false, query);
  }
});

test('ISSUE #628: only trusted kana readings alias; Latin, kanji and damaged caches stay literal', () => {
  const song = (lyrics_furigana: string, artist = 'Unknown') => ({
    title: '曲', artist, search_aliases: buildSongSearchAliases({ artist, lyrics_furigana }),
  });
  // Latin and unread kanji have no verified reading: no alias is invented.
  const plain = { ...song(JSON.stringify([{ segments: [{ text: '未知名義', reading: '未知名義' }] }])), search_text: 'seaglass' };
  assert.deepEqual(plain.search_aliases, []);
  assert.equal(matchesSongSearch(plain, searchTerms('seaglass')), true); // literal haystack still works
  assert.equal(matchesSongSearch(plain, searchTerms('mizukimei')), false);
  // A damaged cache yields no aliases and never throws.
  assert.deepEqual(song('{broken').search_aliases, []);
  assert.deepEqual(song('').search_aliases, []);
  // Formal display text is unaffected by whether aliases were built.
  assert.equal(songSearchText({ ...plain, spotify_album: 'Dive iN' }), '曲 unknown dive in seaglass');
});
