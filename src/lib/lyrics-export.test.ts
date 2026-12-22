import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildExport,
  buildHtmlExport,
  buildReviewCsvExport,
  buildTextExport,
  ExportError,
  isEmptyAfterTrim,
  joinReadingParts,
  parseFuriganaLines,
  parseTranslations,
  renderFuriganaLineToHtml,
} from './lyrics-export.ts';
import type { FuriganaSegment } from './types.ts';

const SONG = {
  title: '桜',
  artist: 'Example',
  lyrics_raw: '桜が舞う\n\n明日へ',
  lyrics_synced: '[00:01.000]桜が舞う\n[00:05.000]明日へ',
  lyrics_furigana: JSON.stringify([
    { segments: [{ text: '桜', reading: 'さくら' }, { text: 'が', reading: '' }, { text: '舞う', reading: 'まう' }] },
    { segments: [] },
    { segments: [{ text: '明日', reading: 'あした' }, { text: 'へ', reading: '' }] },
  ]),
  lyrics_translation: JSON.stringify(['Cherry blossoms dance', '', 'Toward tomorrow']),
  reading_scheme: 'ja-kana' as const,
};

test('parseFuriganaLines handles empty and malformed JSON', () => {
  assert.deepEqual(parseFuriganaLines(''), []);
  assert.deepEqual(parseFuriganaLines('not-json'), []);
  assert.deepEqual(parseFuriganaLines('{"a":1}'), []);
  assert.deepEqual(parseFuriganaLines('[1,2]'), []);
  assert.equal(parseFuriganaLines(SONG.lyrics_furigana).length, 3);
});

test('parseTranslations keeps index alignment by replacing non-string entries with empty strings', () => {
  assert.deepEqual(parseTranslations(''), []);
  assert.deepEqual(parseTranslations('bad'), []);
  // Non-string slots are kept in place as '' (never filtered) so later
  // lines keep their source-line index.
  assert.deepEqual(parseTranslations('["a", 1, null]'), ['a', '', '']);
  assert.deepEqual(parseTranslations('["第一行", null, "第三行"]'), ['第一行', '', '第三行']);
});

test('buildTextExport emits original text by default and pairs translations', () => {
  const plain = buildTextExport(SONG, false, 'none');
  assert.equal(plain, '桜が舞う\n\n明日へ');

  const withTranslation = buildTextExport(SONG, true, 'none');
  assert.equal(withTranslation, '桜が舞う\nCherry blossoms dance\n\n明日へ\nToward tomorrow');
});

test('buildTextExport annotates the original text with furigana and romanizes for romaji', () => {
  // Issue #400: `.txt` "furigana" keeps the source kanji and appends the
  // reading, matching the `.html`/PiP ruby rendering (`<ruby>桜<rt>さくら</rt>`)
  // instead of replacing the line with kana only.
  // Segments are normalized the same way as the ruby rendering, so the saved
  // `舞う` token is split into `舞(ま)` + `う` there as well.
  const furigana = buildTextExport(SONG, false, 'furigana');
  assert.equal(furigana, '桜(さくら)が舞(ま)う\n\n明日(あした)へ');
  // The source kanji survive the annotation (the bug in #400 was kana-only).
  assert.equal(furigana.replace(/\([^)]*\)/g, ''), SONG.lyrics_raw);

  const romaji = buildTextExport(SONG, false, 'romaji');
  assert.equal(romaji, 'sakura ga mau\n\nashita he');
});

test('buildTextExport furigana keeps every source character of the line', () => {
  // #400: the exported line must stay re-readable as the original lyric —
  // stripping the `(reading)` groups has to reproduce `lyrics_raw` exactly.
  const song = {
    ...SONG,
    lyrics_raw: '夜に駆ける\n\n今日も',
    lyrics_furigana: JSON.stringify([
      {
        segments: [
          { text: '夜', reading: 'よる' }, { text: 'に', reading: '' },
          { text: '駆', reading: 'か' }, { text: 'ける', reading: '', joinPrev: true },
        ],
      },
      { segments: [] },
      { segments: [{ text: '今日', reading: 'きょう' }, { text: 'も', reading: '', joinPrev: true }] },
    ]),
  };
  const furigana = buildTextExport(song, false, 'furigana');
  assert.equal(furigana, '夜(よる)に駆(か)ける\n\n今日(きょう)も');
  assert.equal(furigana.replace(/\([^)]*\)/g, ''), song.lyrics_raw);
  // Both the kanji and their readings survive, unlike the old kana-only output.
  for (const part of ['夜', 'よる', '駆', 'か', '今日', 'きょう']) {
    assert.ok(furigana.includes(part), `missing ${part}`);
  }
});

test('buildTextExport falls back to raw text when no furigana line exists', () => {
  const song = { ...SONG, lyrics_furigana: '[]' };
  assert.equal(buildTextExport(song, false, 'furigana'), SONG.lyrics_raw);
  assert.equal(buildTextExport(song, false, 'romaji'), SONG.lyrics_raw);
});

test('TXT and CSV romanize split Japanese words without changing source or translation rows', () => {
  const song = {
    ...SONG,
    lyrics_raw: '笑って\n\nマッチ！コーヒー',
    lyrics_synced: '[00:01.000]笑って\n[00:05.000]マッチ！コーヒー',
    lyrics_furigana: JSON.stringify([
      { segments: [
        { text: '笑', reading: 'わら' }, { text: 'っ', reading: '', joinPrev: true },
        { text: 'て', reading: '', joinPrev: true },
      ] },
      { segments: [] },
      { segments: [
        { text: 'マ', reading: '' }, { text: 'ッ', reading: 'ッ', joinPrev: true },
        { text: 'チ', reading: '', joinPrev: true }, { text: '！', reading: '' },
        { text: 'コ', reading: '' }, { text: 'ー', reading: '', joinPrev: true },
        { text: 'ヒ', reading: '', joinPrev: true }, { text: 'ー', reading: '', joinPrev: true },
      ] },
    ]),
    lyrics_translation: JSON.stringify(['Smile', '', 'Match and coffee']),
  };
  const options = { reading: 'romaji', includeTranslation: true } as const;
  assert.equal(buildExport(song, { ...options, format: 'text' }).body, 'waratte\nSmile\n\nmatchi！ koohii\nMatch and coffee');
  assert.equal(buildExport(song, { ...options, format: 'csv' }).body, [
    '\ufeff"Line","Original","Romaji","Translation"',
    '"1","笑って","waratte","Smile"',
    '"2","","",""',
    '"3","マッチ！コーヒー","matchi！ koohii","Match and coffee"',
    '',
  ].join('\r\n'));
  assert.equal(buildExport(song, { ...options, format: 'lrc' }).body,
    '[ti:桜]\n[ar:Example]\n[00:01.000]笑って\n[00:01.000]Smile\n[00:05.000]マッチ！コーヒー\n[00:05.000]Match and coffee');
});

test('TXT and CSV stop Japanese romanization context at word, punctuation and line boundaries', () => {
  const rows: { segments: FuriganaSegment[]; expected: string }[] = [
    { segments: [{ text: 'あっ', reading: '' }, { text: 'て', reading: '' }], expected: 'a te' },
    { segments: [{ text: 'あ', reading: '' }, { text: 'っ', reading: '', joinPrev: true }, { text: 'そう', reading: '', joinPrev: false }], expected: 'a sou' },
    { segments: [{ text: 'あ', reading: '' }, { text: 'っ', reading: '', joinPrev: true }, { text: 'そう', reading: '' }], expected: 'a sou' },
    { segments: [{ text: 'あっ', reading: '' }, { text: 'あ', reading: '', joinPrev: true }, { text: 'て', reading: '', joinPrev: true }], expected: 'aate' },
    { segments: [{ text: 'あ', reading: '' }, { text: 'っ', reading: '', joinPrev: true }, { text: '、', reading: '' }, { text: 'て', reading: '' }], expected: 'a、 te' },
    { segments: [{ text: 'あっ', reading: '' }, { text: '・', reading: '', joinPrev: true }, { text: 'て', reading: '', joinPrev: true }], expected: 'a・te' },
    { segments: [{ text: 'あ', reading: '' }, { text: 'っ', reading: '', joinPrev: true }], expected: 'a' },
    { segments: [{ text: 'て', reading: '', joinPrev: true }], expected: 'te' },
  ];
  const originals = rows.map(({ segments }) => segments.map(({ text }) => text).join(''));
  const song = { ...SONG, lyrics_raw: originals.join('\n'), lyrics_furigana: JSON.stringify(rows.map(({ segments }) => ({ segments }))) };
  assert.equal(buildTextExport(song, false, 'romaji'), rows.map(({ expected }) => expected).join('\n'));
  assert.deepEqual(buildReviewCsvExport(song, false, 'romaji').trimEnd().split('\r\n').slice(1),
    rows.map(({ expected }, index) => `"${index + 1}","${originals[index]}","${expected}"`));
});

test('Romaji exports retain particle pronunciation, Hangul, Latin text and missing readings', () => {
  const song = {
    ...SONG,
    lyrics_raw: 'これは 사랑 Latin 未\nNo reading cache',
    lyrics_furigana: JSON.stringify([
      { segments: [
        { text: 'これ', reading: '' }, { text: 'は', reading: '', pos: '助詞' },
        { text: '사랑', reading: '' }, { text: 'Latin', reading: '' }, { text: '未', reading: '' },
      ] },
    ]),
  };
  assert.equal(buildTextExport(song, false, 'romaji'), 'kore wa sarang Latin 未\nNo reading cache');
  assert.match(buildReviewCsvExport(song, false, 'romaji'), /"1","これは 사랑 Latin 未","kore wa sarang Latin 未"\r\n"2","No reading cache",""/);
});

test('Romaji exports preserve a source line and its translation if the entire reading is silent', () => {
  const song = {
    ...SONG, lyrics_raw: 'っ', lyrics_translation: '["Translation"]',
    lyrics_furigana: '[{"segments":[{"text":"っ","reading":""}]}]',
  };
  assert.equal(buildTextExport(song, true, 'romaji'), 'っ\nTranslation');
  assert.match(buildReviewCsvExport(song, true, 'romaji'), /"1","っ","っ","Translation"/);
});

/**
 * Cantonese songs: `to-jyutping` returns one segment per character, so the raw
 * readings are bare latin syllables with no separator (`gam1tin1tin1hei3han2hou2`).
 * Issue #311: the `furigana` ("注音") text mode must reuse the same space
 * separation + punctuation gluing as the `romaji` mode, so the exported `.txt`
 * carries syllable boundaries like the `.html`/PiP ruby rendering does.
 */
const YUE_SONG = {
  title: '今天天氣很好',
  artist: 'Example',
  lyrics_raw: '今天天氣很好\n\n我哋去咗公園',
  lyrics_synced: '',
  lyrics_furigana: JSON.stringify([
    {
      segments: [
        { text: '今', reading: 'gam1' }, { text: '天', reading: 'tin1' },
        { text: '天', reading: 'tin1' }, { text: '氣', reading: 'hei3' },
        { text: '很', reading: 'han2' }, { text: '好', reading: 'hou2' },
      ],
    },
    { segments: [] },
    {
      segments: [
        { text: '我', reading: 'ngo5' }, { text: '哋', reading: 'dei6' },
        { text: '去', reading: 'heoi3' }, { text: '咗', reading: 'zo2' },
        { text: '公', reading: 'gung1' }, { text: '園', reading: 'jyun2' },
      ],
    },
  ]),
  lyrics_translation: '[]',
  reading_scheme: 'yue-jyutping' as const,
};

test('buildTextExport space-separates jyutping syllables in BOTH reading modes', () => {
  // Issue #400: the furigana mode now annotates the original characters, so
  // the syllables are separated inside the parentheses instead of forming the
  // bare latin line the mode used to emit.
  const furigana = buildTextExport(YUE_SONG, false, 'furigana');
  assert.equal(
    furigana,
    '今(gam1)天(tin1)天(tin1)氣(hei3)很(han2)好(hou2)\n\n我(ngo5)哋(dei6)去(heoi3)咗(zo2)公(gung1)園(jyun2)',
  );
  // Same syllable boundaries as the romaji mode (issue #311), which still
  // emits readings only — the two modes now differ in wording AND layout.
  const romaji = buildTextExport(YUE_SONG, false, 'romaji');
  assert.equal(romaji, 'gam1 tin1 tin1 hei3 han2 hou2\n\nngo5 dei6 heoi3 zo2 gung1 jyun2');
});

test('buildTextExport still glues punctuation to jyutping readings', () => {
  const song = {
    ...YUE_SONG,
    lyrics_raw: '好！',
    lyrics_furigana: JSON.stringify([
      { segments: [{ text: '好', reading: 'hou2' }, { text: '！', reading: '！' }] },
    ]),
  };
  assert.equal(buildTextExport(song, false, 'furigana'), '好(hou2)！');
  assert.equal(buildTextExport(song, false, 'romaji'), 'hou2！');
});

test('joinReadingParts keeps annotated parts concatenated and splits latin readings', () => {
  const parts = ['桜(さくら)', 'が', '舞(ま)う'];
  // Issue #400: furigana parts carry the original text, so the line stays
  // continuous — no word separators are introduced between segments.
  assert.equal(joinReadingParts(parts, 'ja-kana', 'furigana'), '桜(さくら)が舞(ま)う');
  // romaji mode always splits
  assert.equal(joinReadingParts(['sakura', 'ga', 'mau'], 'ja-kana', 'romaji'), 'sakura ga mau');
  // jyutping syllables are separated inside the parentheses (issue #311) while
  // the surrounding line stays glued to the source characters.
  assert.equal(joinReadingParts(['今(gam1 tin1)', '天(tin1)'], 'yue-jyutping', 'furigana'), '今(gam1tin1)天(tin1)');
  // A space that belongs to the original text is never swallowed.
  assert.equal(joinReadingParts(['hello ', 'world(わーるど)'], 'ja-kana', 'furigana'), 'hello world(わーるど)');
  // 'none' mode never reaches the splitter, but must stay a plain join
  assert.equal(joinReadingParts(parts, 'yue-jyutping', 'none'), '桜(さくら)が舞(ま)う');
});

test('renderFuriganaLineToHtml honours reading mode', () => {
  const line = { segments: [{ text: '桜', reading: 'さくら' }, { text: 'が', reading: '' }] };
  assert.equal(
    renderFuriganaLineToHtml(line, 'none', 'ja-kana'),
    '<p>桜が</p>',
  );
  assert.match(renderFuriganaLineToHtml(line, 'furigana', 'ja-kana'), /<ruby>桜<rp>\(<\/rp><rt>さくら<\/rt><rp>\)<\/rp><\/ruby>/);
  assert.match(renderFuriganaLineToHtml(line, 'romaji', 'ja-kana'), /<rt>sakura<\/rt>/);
  assert.match(renderFuriganaLineToHtml(line, 'furigana', 'yue-jyutping'), /<rt lang="yue-Latn">/);
  assert.equal(renderFuriganaLineToHtml({ segments: [] }, 'furigana', 'ja-kana'), '<p class="empty">&nbsp;</p>');
});

test('buildHtmlExport pairs translations below source lines', () => {
  const html = buildHtmlExport(SONG, true, 'furigana');
  assert.match(html, /<title>桜<\/title>/);
  assert.match(html, /<p class="artist">Example<\/p>/);
  // Issue #274: every translation paragraph carries the stored target language
  // (defaulting to zh-CN when the row has none).
  assert.match(html, /<p class="translation" lang="zh-CN">Cherry blossoms dance<\/p>/);
  assert.match(html, /<p class="translation" lang="zh-CN">Toward tomorrow<\/p>/);
  // Blank separator line stays empty with no translation pair
  assert.match(html, /<p class="empty">&nbsp;<\/p>/);
  // Only one translation paragraph per non-empty source line
  assert.equal((html.match(/<p class="translation"/g) ?? []).length, 2);
});

test('buildHtmlExport annotates translations with the stored target language', () => {
  for (const [tag, expected] of [
    ['zh-TW', 'zh-TW'],
    ['zh-HK', 'zh-HK'],
    ['en-US', 'en-US'],
    ['zh-cn', 'zh-CN'],
    ['not a tag', 'zh-CN'],
    ['', 'zh-CN'],
    [null, 'zh-CN'],
  ] as const) {
    const html = buildHtmlExport({ ...SONG, lyrics_translation_lang: tag }, true, 'furigana');
    assert.match(
      html,
      new RegExp(`<p class="translation" lang="${expected}">Cherry blossoms dance</p>`),
      `lang for ${JSON.stringify(tag)}`,
    );
  }
});

test('buildHtmlExport sets the document language from the reading scheme', () => {
  assert.match(buildHtmlExport(SONG, false, 'none'), /<html lang="ja">/);
  const cantonese = buildHtmlExport({ ...SONG, reading_scheme: 'yue-jyutping' }, false, 'none');
  assert.match(cantonese, /<html lang="yue-Hant">/);
});

test('buildHtmlExport omits translations when disabled', () => {
  const html = buildHtmlExport(SONG, false, 'furigana');
  assert.equal((html.match(/<p class="translation"/g) ?? []).length, 0);
});

test('buildHtmlExport escapes lyrics and falls back to plain lines', () => {
  const song = { ...SONG, lyrics_furigana: '[]', lyrics_raw: 'A & B <C>' };
  const html = buildHtmlExport(song, false, 'none');
  assert.match(html, /A &amp; B &lt;C&gt;/);
});

test('buildExport routes formats and extensions', () => {
  const text = buildExport(SONG, { format: 'text', includeTranslation: false, reading: 'none' });
  assert.equal(text.extension, 'txt');
  assert.equal(text.contentType, 'text/plain; charset=utf-8');

  const lrc = buildExport(SONG, { format: 'lrc', includeTranslation: true, reading: 'furigana' });
  assert.equal(lrc.extension, 'lrc');
  assert.equal(lrc.contentType, 'text/plain; charset=utf-8');
  // LRC ignores the reading option but injects missing [ti:]/[ar:] metadata and
  // pairs each timed row with its translation on the same timestamp.
  assert.equal(
    lrc.body,
    `[ti:${SONG.title}]\n[ar:${SONG.artist}]\n[00:01.000]桜が舞う\n[00:01.000]Cherry blossoms dance\n[00:05.000]明日へ\n[00:05.000]Toward tomorrow`,
  );

  const html = buildExport(SONG, { format: 'html', includeTranslation: true, reading: 'furigana' });
  assert.equal(html.extension, 'html');
  assert.equal(html.contentType, 'text/html; charset=utf-8');
});

test('isEmptyAfterTrim treats invisible whitespace as empty', () => {
  assert.equal(isEmptyAfterTrim(''), true);
  assert.equal(isEmptyAfterTrim(null), true);
  assert.equal(isEmptyAfterTrim(undefined), true);
  assert.equal(isEmptyAfterTrim('   '), true);
  assert.equal(isEmptyAfterTrim('\t\n\r'), true);
  assert.equal(isEmptyAfterTrim('\u00a0\u3000\u200b\u200c\u200d\ufeff'), true);
  assert.equal(isEmptyAfterTrim('  [00:01.00]桜が舞う\n  '), false);
});

test('buildExport LRC rejects blank synced lyrics (incl. invisible whitespace)', () => {
  for (const blank of ['', '   ', '\t\n', '\u00a0\u200b\ufeff']) {
    const song = { ...SONG, lyrics_synced: blank };
    assert.throws(
      () => buildExport(song, { format: 'lrc', includeTranslation: false }),
      (error: unknown) => error instanceof ExportError && error.code === 'lrc_no_synced_lyrics',
    );
  }
});

test('buildTextExport keeps line alignment when a stale null slot exists mid-cache', () => {
  const song = {
    ...SONG,
    // Line 2 (null slot) must not cause line 3's translation to shift up.
    lyrics_translation: JSON.stringify(['Cherry blossoms dance', null, 'Toward tomorrow']),
  };
  const withTranslation = buildTextExport(song, true, 'none');
  // Even though index 1 is a null slot, "Toward tomorrow" stays on the THIRD
  // source line (index 2) — it is not printed under line 2.
  assert.equal(
    withTranslation,
    '桜が舞う\nCherry blossoms dance\n\n明日へ\nToward tomorrow',
  );
});

test('buildExport LRC injects [ti:]/[ar:] metadata when missing', () => {
  const lrc = buildExport(SONG, { format: 'lrc', includeTranslation: false });
  assert.match(lrc.body, /^\[ti:桜\]\n/);
  assert.match(lrc.body, /^\[ar:Example\]\n/m);
  // Original synced rows are preserved after the injected tags
  assert.match(lrc.body, /\[00:01\.000\]桜が舞う/);
});

test('buildExport LRC does not duplicate existing metadata tags', () => {
  const synced = '[ti:原曲名]\n[ar:原歌手]\n[00:01.000]桜が舞う';
  const lrc = buildExport({ ...SONG, lyrics_synced: synced }, { format: 'lrc', includeTranslation: false });
  assert.equal(lrc.body, synced);
});

test('buildExport LRC keeps existing tags and only fills the missing one', () => {
  const synced = '[ar:原歌手]\n[00:01.000]桜が舞う';
  const lrc = buildExport({ ...SONG, lyrics_synced: synced }, { format: 'lrc', includeTranslation: false });
  assert.match(lrc.body, /^\[ti:桜\]\n/);
  assert.match(lrc.body, /^\[ar:原歌手\]\n/m);
  // Only one [ti:] tag total
  assert.equal((lrc.body.match(/\[ti:/g) ?? []).length, 1);
});

test('buildExport LRC omits metadata tags for missing title/artist', () => {
  const lrc = buildExport(
    { ...SONG, title: '', artist: '' },
    { format: 'lrc', includeTranslation: false },
  );
  assert.equal(lrc.body, SONG.lyrics_synced);
});

test('buildExport LRC with translation skips blank source lines and keeps index alignment', () => {
  // lyrics_raw = '桜が舞う\n\n明日へ' — the blank separator line (index 1) must
  // NOT consume a synced row, so 'Toward tomorrow' (index 2) pairs with the
  // SECOND timed row, not the first.
  const song = { ...SONG, lyrics_raw: '桜が舞う\n\n明日へ' };
  const lrc = buildExport(song, { format: 'lrc', includeTranslation: true });
  assert.equal(
    lrc.body,
    `[ti:${SONG.title}]\n[ar:${SONG.artist}]\n[00:01.000]桜が舞う\n[00:01.000]Cherry blossoms dance\n[00:05.000]明日へ\n[00:05.000]Toward tomorrow`,
  );
});

test('buildExport LRC pairs translations for colon-separated rows too', () => {
  // [00:12:34] rows used to be invisible to the export pairing regex, so the
  // translation line was silently dropped. The prefix is now re-emitted by the
  // shared timestamp syntax in lrc.ts.
  const song = {
    ...SONG,
    lyrics_synced: '[00:01:00]桜が舞う\n[00:05:00]明日へ',
  };
  const lrc = buildExport(song, { format: 'lrc', includeTranslation: true });
  assert.equal(
    lrc.body,
    `[ti:${SONG.title}]\n[ar:${SONG.artist}]\n[00:01:00]桜が舞う\n[00:01:00]Cherry blossoms dance\n[00:05:00]明日へ\n[00:05:00]Toward tomorrow`,
  );
});

test('buildExport LRC with translation does not emit a redundant line for untranslated rows', () => {
  const song = {
    ...SONG,
    // The second timed row ('明日へ') has no translation -> no extra line.
    lyrics_translation: JSON.stringify(['Cherry blossoms dance', '', '']),
  };
  const lrc = buildExport(song, { format: 'lrc', includeTranslation: true });
  assert.equal(
    lrc.body,
    `[ti:${SONG.title}]\n[ar:${SONG.artist}]\n[00:01.000]桜が舞う\n[00:01.000]Cherry blossoms dance\n[00:05.000]明日へ`,
  );
});

test('buildExport LRC with translation keeps alignment when a stale null slot sits mid-cache', () => {
  const song = {
    ...SONG,
    // Index 1 is a null slot: index 2 ('Toward tomorrow') must still pair with
    // the second timed row instead of shifting up to the first.
    lyrics_translation: JSON.stringify(['Cherry blossoms dance', null, 'Toward tomorrow']),
  };
  const lrc = buildExport(song, { format: 'lrc', includeTranslation: true });
  assert.match(lrc.body, /\[00:01\.000\]Cherry blossoms dance\n\[00:05\.000\]明日へ\n\[00:05\.000\]Toward tomorrow/);
  // The null slot must not produce a translation under the first timed row.
  assert.doesNotMatch(lrc.body, /\[00:01\.000\]\n/);
});

test('buildExport LRC with translation preserves existing metadata tags and reuses their timestamps', () => {
  const synced = '[ar:原歌手]\n[00:01.000]桜が舞う';
  const lrc = buildExport({ ...SONG, lyrics_synced: synced }, { format: 'lrc', includeTranslation: true });
  assert.equal(
    lrc.body,
    `[ti:${SONG.title}]\n[ar:原歌手]\n[00:01.000]桜が舞う\n[00:01.000]Cherry blossoms dance`,
  );
});

test('buildExport LRC with translation keeps untimed rows and multi-timestamp prefixes intact', () => {
  // Multi-timestamp row: the translation reuses the whole `[..][..]` prefix so it
  // stays lined up with the player highlight; an untimed row is left untouched.
  const synced = '[00:01.000][00:02.000]桜が舞う\n未标记行';
  const lrc = buildExport(
    { ...SONG, lyrics_synced: synced, lyrics_raw: '桜が舞う\n未标记行' },
    { format: 'lrc', includeTranslation: true },
  );
  assert.equal(
    lrc.body,
    `[ti:${SONG.title}]\n[ar:${SONG.artist}]\n[00:01.000][00:02.000]桜が舞う\n[00:01.000][00:02.000]Cherry blossoms dance\n未标记行`,
  );
});

test('buildExport LRC with translation aligns when an untimed row precedes timed rows', () => {
  // Partial timeline: 'A' is untimed (not yet marked) yet still corresponds to
  // source line 0 and must consume one source row, so '[00:10]B' pairs with
  // source line 1 (B) and '[00:20]C' with source line 2 (C) — none shifted left.
  const song = {
    title: '',
    artist: '',
    lyrics_raw: 'A\nB\nC\nD\nE',
    lyrics_synced: 'A\n[00:10.000]B\n[00:20.000]C',
    lyrics_furigana: '[]',
    lyrics_translation: JSON.stringify(['TA', 'TB', 'TC', 'TD', 'TE']),
    reading_scheme: 'ja-kana' as const,
  };
  const lrc = buildExport(song, { format: 'lrc', includeTranslation: true });
  assert.equal(
    lrc.body,
    'A\n[00:10.000]B\n[00:10.000]TB\n[00:20.000]C\n[00:20.000]TC',
  );
});

test('buildExport LRC with translation aligns when an untimed row sits between timed rows', () => {
  const song = {
    title: '',
    artist: '',
    lyrics_raw: 'A\nB\nC\nD\nE',
    lyrics_synced: '[00:10.000]A\nB\n[00:20.000]C',
    lyrics_furigana: '[]',
    lyrics_translation: JSON.stringify(['TA', 'TB', 'TC', 'TD', 'TE']),
    reading_scheme: 'ja-kana' as const,
  };
  const lrc = buildExport(song, { format: 'lrc', includeTranslation: true });
  assert.equal(
    lrc.body,
    '[00:10.000]A\n[00:10.000]TA\nB\n[00:20.000]C\n[00:20.000]TC',
  );
});

test('buildReviewCsvExport keeps one row per source line including blank separators', () => {
  const csv = buildReviewCsvExport(SONG, true, 'none');
  assert.ok(csv.startsWith('\ufeff'), 'CSV needs a UTF-8 BOM for Excel');
  const rows = csv.replace(/^\ufeff/, '').trimEnd().split('\r\n');
  assert.deepEqual(rows[0], '"Line","Original","Furigana","Translation"');
  assert.equal(rows.length, 4, 'header + 3 source lines (blank separator included)');
  // Issue #501: the blank source row stays in its own row, no paragraph is
  // merged away, and it never consumes a translation from the next line.
  // Issue #563: line numbers are 1-based, like the share page and the timeline.
  assert.equal(rows[2], '"2","","",""');
  assert.equal(rows[3], '"3","明日へ","","Toward tomorrow"');
});

test('ISSUE #716: CSV headers localize to all four UI locales', () => {
  const expected: Record<'zh-CN' | 'zh-TW' | 'ja' | 'en', [string, string, string]> = {
    'zh-CN': ['行号', '原文', '注音'],
    'zh-TW': ['行號', '原文', '注音'],
    ja: ['行番号', '原文', 'ふりがな'],
    en: ['Line', 'Original', 'Furigana'],
  };
  for (const [locale, labels] of Object.entries(expected)) {
    const csv = buildReviewCsvExport(SONG, false, 'none', locale as keyof typeof expected);
    assert.equal(csv.split('\r\n')[0], `\ufeff"${labels.join('","')}"`, `header for ${locale}`);
    // Only the header changes: rows, BOM and CRLF stay byte-identical.
    const rows = csv.split('\r\n').slice(1);
    assert.deepEqual(rows, buildReviewCsvExport(SONG, false, 'none').split('\r\n').slice(1));
  }
  // Default (no locale) keeps the historical English header for existing callers.
  assert.equal(buildReviewCsvExport(SONG, false, 'none').split('\r\n')[0], '\ufeff"Line","Original","Furigana"');
});

test('ISSUE #716: CSV reading and translation headers localize too', () => {
  const song = {
    ...SONG,
    lyrics_translation_lang: 'en-US',
    allTranslations: [{ lang: 'zh-CN', lines: JSON.stringify(['樱花飞舞', '', '向明天']) }],
  };
  const ja = buildReviewCsvExport(song, true, 'romaji', 'ja');
  assert.equal(ja.split('\r\n')[0], '\ufeff"行番号","原文","ローマ字","翻訳","翻訳 (zh-CN)"');
  const zhTw = buildReviewCsvExport(song, true, 'furigana', 'zh-TW');
  assert.equal(zhTw.split('\r\n')[0], '\ufeff"行號","原文","讀音","譯文","譯文 (zh-CN)"');
  const reading = buildReviewCsvExport(song, false, 'furigana', 'ja');
  assert.equal(reading.split('\r\n')[0], '\ufeff"行番号","原文","読み"');
  const en = buildReviewCsvExport(song, false, 'furigana', 'en');
  assert.equal(en.split('\r\n')[0], '\ufeff"Line","Original","Reading"');
});

test('ISSUE #716: buildExport passes locale through to CSV headers only', () => {
  const csv = buildExport(SONG, { format: 'csv', includeTranslation: false, reading: 'none', locale: 'ja' });
  // buildExport maps reading 'none' to furigana mode for CSV, so the header uses the 'reading' label.
  assert.equal(csv.body.split('\r\n')[0], '\ufeff"行番号","原文","読み"');
  // Other formats ignore the locale option entirely.
  const txt = buildExport(SONG, { format: 'text', includeTranslation: false, reading: 'none', locale: 'ja' });
  assert.equal(txt.body, buildTextExport(SONG, false, 'none'));
});

test('buildReviewCsvExport pairs readings with the original source line', () => {
  const furigana = buildReviewCsvExport(SONG, false, 'furigana');
  assert.match(furigana, /"1","桜が舞う","桜\(さくら\)が舞\(ま\)う"/);
  const romaji = buildReviewCsvExport(SONG, false, 'romaji');
  assert.match(romaji, /"1","桜が舞う","sakura ga mau"/);
});

test('buildReviewCsvExport escapes quotes and neutralises spreadsheet formulas', () => {
  const song = {
    ...SONG,
    lyrics_raw: '=SUM(A1:A2)\n"quoted", line',
    lyrics_furigana: '[]',
    lyrics_translation: '[]',
  };
  const csv = buildReviewCsvExport(song, false, 'none');
  assert.match(csv, /"'=SUM\(A1:A2\)"/, 'formula cell must be quoted and prefixed');
  assert.match(csv, /"""quoted"", line"/, 'embedded quotes must be doubled');
});

test('buildExport routes CSV with a BOM and text/csv content type', () => {
  const csv = buildExport(SONG, { format: 'csv', includeTranslation: false, reading: 'none' });
  assert.equal(csv.extension, 'csv');
  assert.equal(csv.contentType, 'text/csv; charset=utf-8');
  assert.ok(csv.body.startsWith('\ufeff'));
  // Even when the UI leaves reading on "none", the review table still carries
  // the aligned furigana column — the whole point of the CSV export.
  assert.match(csv.body, /"1","桜が舞う","桜\(さくら\)が舞\(ま\)う"/);
});

test('ISSUE #538: single-song exports include every stored language', () => {
  const song = {
    ...SONG,
    lyrics_translation_lang: 'en-US',
    allTranslations: [{ lang: 'zh-CN', lines: JSON.stringify(['樱花飞舞', '', '向明天']) }],
  };
  const txt = buildTextExport(song, true, 'none');
  assert.match(txt, /Cherry blossoms dance/);
  assert.match(txt, /樱花飞舞/);
  const html = buildHtmlExport(song, true, 'none');
  assert.match(html, /lang="zh-CN"/);
  assert.match(html, /樱花飞舞/);
  const lrc = buildExport(song, { format: 'lrc', includeTranslation: true });
  assert.match(lrc.body, /\[00:01\.000\]樱花飞舞/);
  const csv = buildReviewCsvExport(song, true, 'none');
  assert.match(csv, /Translation \(zh-CN\)/);
  assert.match(csv, /樱花飞舞/);
});

test('ISSUE #700: backfilled zh-CN copy of an unstamped translation is not exported twice', () => {
  // `songs.lyrics_translation_lang` is NULL on historical songs while
  // `ensureSongTranslations()` backfills a `zh-CN` row from the legacy mirror,
  // so the same translation arrived as both the mirror and an "extra" language.
  const song = {
    ...SONG,
    lyrics_translation_lang: null,
    allTranslations: [{ lang: 'zh-CN', lines: SONG.lyrics_translation }],
  };
  const txt = buildTextExport(song, true, 'none');
  assert.equal(txt, buildTextExport({ ...SONG, allTranslations: [] }, true, 'none'));
  assert.doesNotMatch(txt, /# Translations by language/);
  assert.equal(txt.match(/Cherry blossoms dance/g)?.length, 1);

  const html = buildHtmlExport(song, true, 'none');
  assert.doesNotMatch(html, /class="extra-translation"/);
  // One paragraph per translated source line (2 of the 3 lines are translated).
  assert.equal(html.match(/class="translation"/g)?.length, 2);

  const csv = buildReviewCsvExport(song, true, 'none');
  assert.equal(csv.split('\r\n')[0], '\ufeff"Line","Original","Furigana","Translation"');

  const lrc = buildExport(song, { format: 'lrc', includeTranslation: true });
  assert.equal(
    lrc.body,
    `[ti:${SONG.title}]\n[ar:${SONG.artist}]\n[00:01.000]桜が舞う\n[00:01.000]Cherry blossoms dance\n[00:05.000]明日へ\n[00:05.000]Toward tomorrow`,
  );
});

test('ISSUE #700: identical content under another language tag is deduplicated', () => {
  const song = {
    ...SONG,
    lyrics_translation_lang: 'zh-CN',
    allTranslations: [{ lang: 'zh-TW', lines: SONG.lyrics_translation }],
  };
  const txt = buildTextExport(song, true, 'none');
  assert.doesNotMatch(txt, /# Translations by language/);
  const csv = buildReviewCsvExport(song, true, 'none');
  assert.doesNotMatch(csv, /Translation \(zh-TW\)/);
});

test('ISSUE #700: LRC emits every language in one pass over the original timeline', () => {
  // Two passes used to treat the already-inserted translation rows as lyrics,
  // duplicating and shifting every language.
  const song = {
    ...SONG,
    lyrics_translation_lang: 'en-US',
    allTranslations: [{ lang: 'zh-CN', lines: JSON.stringify(['樱花飞舞', '', '向明天']) }],
  };
  const lrc = buildExport(song, { format: 'lrc', includeTranslation: true });
  assert.equal(
    lrc.body,
    `[ti:${SONG.title}]\n[ar:${SONG.artist}]`
      + '\n[00:01.000]桜が舞う\n[00:01.000]Cherry blossoms dance\n[00:01.000]樱花飞舞'
      + '\n[00:05.000]明日へ\n[00:05.000]Toward tomorrow\n[00:05.000]向明天',
  );
  assert.equal((lrc.body.match(/\[00:01\.000\]/g) ?? []).length, 3);
  assert.equal((lrc.body.match(/\[00:05\.000\]/g) ?? []).length, 3);
});
