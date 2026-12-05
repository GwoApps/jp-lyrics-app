import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * Issue #280: the kuromoji tokenizer is a module-level singleton promise.
 *
 * Originally the promise was memoized on creation only, so once a load failed
 * (module import or the ~17MB dictionary download) the rejected promise was
 * returned forever: the UI "retry" button re-ran the effect, hit the same
 * promise and failed again with the same message — only a full page reload
 * could try again.
 *
 * The CDN load itself is unreachable from the test runner (and this repo has no
 * DOM test setup), so these tests exercise the memoization contract directly by
 * stubbing the shared `loadTokenizerFromCdn` seam.
 */
type Loader = () => Promise<unknown>;

interface TokenizerModule {
  getTokenizer: () => Promise<unknown>;
  resetTokenizer: () => void;
  __setTokenizerLoaderForTest: (loader: Loader) => void;
}

const mod = (await import('./kuroshiro-client.ts')) as unknown as TokenizerModule & {
  convertToFuriganaClient: (source: string) => Promise<{ segments: { text: string; reading: string }[] }[]>;
};
const { getTokenizer, resetTokenizer, __setTokenizerLoaderForTest, convertToFuriganaClient } = mod;
const { validateFuriganaPayload } = await import('./furigana-validation.ts');

function useLoader(loader: Loader): void {
  resetTokenizer();
  __setTokenizerLoaderForTest(loader);
}

test('a failed tokenizer load is not memoized: the next call retries', async () => {
  let attempts = 0;
  const tokenizer = { tokenize: () => [] };
  useLoader(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('dictionary download failed');
    return tokenizer;
  });

  await assert.rejects(getTokenizer(), /dictionary download failed/);
  assert.equal(attempts, 1);

  // Before the fix this returned the memoized rejection without calling the loader again.
  assert.equal(await getTokenizer(), tokenizer);
  assert.equal(attempts, 2, 'retry must start a new load attempt');
});

test('a successful tokenizer load is still cached across calls', async () => {
  let attempts = 0;
  const tokenizer = { tokenize: () => [] };
  useLoader(async () => {
    attempts += 1;
    return tokenizer;
  });

  assert.equal(await getTokenizer(), tokenizer);
  assert.equal(await getTokenizer(), tokenizer);
  assert.equal(attempts, 1, 'a loaded tokenizer must be cached, not reloaded');
});

test('concurrent calls share one in-flight load attempt', async () => {
  let attempts = 0;
  const tokenizer = { tokenize: () => [] };
  useLoader(async () => {
    attempts += 1;
    await Promise.resolve();
    return tokenizer;
  });

  const [first, second] = await Promise.all([getTokenizer(), getTokenizer()]);
  assert.equal(first, tokenizer);
  assert.equal(second, tokenizer);
  assert.equal(attempts, 1, 'parallel callers must not each download the dictionary');
});

test('a retry cleared by resetTokenizer drops even a successful memoized tokenizer', async () => {
  let attempts = 0;
  const tokenizer = { tokenize: () => [] };
  useLoader(async () => {
    attempts += 1;
    return tokenizer;
  });

  await getTokenizer();
  resetTokenizer();
  await getTokenizer();
  assert.equal(attempts, 2);
});

test('issue #606: Chinese credit lines stay plain while Japanese lyrics keep their readings', async () => {
  useLoader(async () => ({
    tokenize: (line: string) => [{ surface_form: line, reading: line ? 'サクシ' : '' }],
  }));

  const source = [
    '作词：周杰伦',
    '作曲：林俊杰',
    '桜が舞う',
    '',
    '作詞：秋元康',
  ].join('\n');
  const lines = await convertToFuriganaClient(source);

  // Credit lines we are confident are non-Japanese: original text only, no ruby.
  assert.deepEqual(lines[0], { segments: [{ text: '作词：周杰伦', reading: '' }] });
  assert.deepEqual(lines[1], { segments: [{ text: '作曲：林俊杰', reading: '' }] });
  // Japanese / ambiguous credit rows are untouched — they still get readings.
  assert.ok(lines[2].segments.some((segment) => segment.reading), 'body keeps generated ruby');
  assert.ok(lines[4].segments.some((segment) => segment.reading), 'Japanese credit keeps ruby');

  assert.equal(validateFuriganaPayload(lines, source).ok, true, 'line/segment reconstruction unchanged');
});

test('issue #606: credit word in body text and no-colon credit-like rows are not suppressed', async () => {
  useLoader(async () => ({
    tokenize: (line: string) => [{ surface_form: line, reading: line ? 'サクシ' : '' }],
  }));

  const source = ['歌词里写着作词', '作词 周杰伦', '作词和作曲：A'].join('\n');
  const lines = await convertToFuriganaClient(source);
  for (const line of lines) {
    assert.ok(line.segments.some((segment) => segment.reading), 'tokenizer path still ran');
  }
  assert.equal(validateFuriganaPayload(lines, source).ok, true);
});

test('CRLF and whitespace-only lyric rows reconstruct the exact source on save', async () => {
  useLoader(async () => ({
    tokenize: (line: string) => [{ surface_form: line, reading: '' }],
  }));

  const source = '空\r\n\r\n \t\r\n\n次\r';
  const lines = await convertToFuriganaClient(source);
  assert.deepEqual(lines[1], { segments: [{ text: '\r', reading: '' }] });
  assert.deepEqual(lines[2], { segments: [{ text: ' \t\r', reading: '' }] });
  assert.deepEqual(lines[3], { segments: [] });
  assert.equal(validateFuriganaPayload(lines, source).ok, true);
});

test.after(() => {
  // Leave the module with its real CDN loader so other suites see no stub.
  resetTokenizer();
});
