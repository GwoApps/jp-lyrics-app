import assert from 'node:assert/strict';
import test from 'node:test';
import { extractLinkcoreLyricsFromHtml, isLinkcoreLyricsUrl } from './linkcore-lyrics.ts';

const page = `
  <section><div class="lyric_text">
    <p>First &amp; second</p><p></p><p>♪ &#x266A;</p>
  </div></section>
`;

test('accepts only HTTPS Linkcore song lyrics pages', () => {
  assert.equal(isLinkcoreLyricsUrl('https://linkco.re/HAfSh9ET/songs/2701676/lyrics'), true);
  assert.equal(isLinkcoreLyricsUrl('https://linkco.re/HAfSh9ET/songs/2701676/lyrics/'), true);
  assert.equal(isLinkcoreLyricsUrl('http://linkco.re/HAfSh9ET/songs/2701676/lyrics'), false);
  assert.equal(isLinkcoreLyricsUrl('https://evil.example/HAfSh9ET/songs/2701676/lyrics'), false);
  assert.equal(isLinkcoreLyricsUrl('https://linkco.re/HAfSh9ET'), false);
});

test('extracts Linkcore lyric paragraphs and decodes entities', () => {
  assert.equal(extractLinkcoreLyricsFromHtml(page), 'First & second\n\n♪ ♪');
  assert.equal(extractLinkcoreLyricsFromHtml('<div class="other">none</div>'), '');
});

test('keeps only the first lyrics container and preserves inline and blank paragraph text', () => {
  const html = '<div class="not_lyric_text">skip</div>'
    + '<div class="body\tlyric_text"><p>花<em>火</em><!--note--><p><p>夜&nbsp;空</div>'
    + '<div class="lyric_text"><p>ignore</p></div>';
  assert.equal(extractLinkcoreLyricsFromHtml(html), '花火\n\n夜\u00a0空');
});

test('falls back to the container text with normalized line endings when it has no paragraphs', () => {
  assert.equal(extractLinkcoreLyricsFromHtml('<div class="lyric_text"> First\r\n\r\n<em>Second</em> </div>'), 'First\n\nSecond');
});
