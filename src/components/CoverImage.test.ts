import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import React from 'react';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('./CoverImage.tsx', import.meta.url), 'utf8');
type Element = React.ReactElement<Record<string, unknown>>;

function component() {
  const states: unknown[] = [];
  let cursor = 0;
  let coverAllowed = true;
  const exports: { default?: (props: Record<string, unknown>) => Element } = {};
  runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText, {
    exports,
    require: (specifier: string) => {
      if (specifier === '../hooks/useUploadCoverAccess.ts') return { useUploadCoverAccess: () => coverAllowed };
      if (specifier === 'react') return {
        ...React,
        useRef: () => ({ current: null }),
        useState: (initial: unknown) => {
          const index = cursor++;
          if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
          return [states[index], (value: unknown) => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
        },
      };
      return require(specifier);
    },
  });
  const CoverImage = exports.default!;
  const render = (props: Record<string, unknown>): Element => {
    cursor = 0;
    const tree = CoverImage(props);
    return typeof tree.type === 'function' ? (tree.type as (p: object) => Element)(tree.props) : tree;
  };
  return { render, setCoverAllowed: (allowed: boolean) => { coverAllowed = allowed; } };
}

function img(tree: Element): Element {
  return React.Children.toArray(tree.props.children as React.ReactNode)
    .find((child) => React.isValidElement(child) && child.type === 'img') as Element;
}

test('cover images lazy-load, decode async and reserve size from the size prop', () => {
  const { render } = component();
  const expected: Record<string, [number, number]> = { sm: [36, 36], md: [64, 64], lg: [96, 96] };
  for (const [size, [width, height]] of Object.entries(expected)) {
    const image = img(render({ src: 'https://i.scdn.co/image/one', size }));
    assert.equal(image.props.loading, 'lazy');
    assert.equal(image.props.decoding, 'async');
    assert.equal(image.props.width, width);
    assert.equal(image.props.height, height);
  }
  const fallback = img(render({ src: 'https://i.scdn.co/image/one' }));
  assert.equal(fallback.props.width, 64);
  assert.equal(fallback.props.height, 64);
});

test('cover image keeps the fade placeholder and url-keyed remount', () => {
  const { render } = component();
  const tree = render({ src: 'https://i.scdn.co/image/one', size: 'sm' });
  const image = img(tree);
  assert.match(String(image.props.className), /transition-opacity duration-300 opacity-0/);
  assert.match(String((tree.props.children as React.ReactElement<{ className: string }>[])[0].props.className), /opacity-100/);
  assert.match(String(image.key), /i\.scdn\.co\/image\/one/);
  assert.equal((image.props.onLoad as (event: unknown) => void)({ currentTarget: {} }), undefined);
});

const original = 'https://i.scdn.co/image/ab67616d0000b273ff9ca10b55ce82ae553c8228';

test('known Spotify covers expose verified widths with a responsive size and keep the canonical src', () => {
  const { render } = component();
  const image = img(render({ src: original, size: 'sm' }));
  assert.equal(image.props.src, original);
  assert.equal(image.props.srcSet, [
    `${original.replace('0000b273', '00004851')} 64w`,
    `${original.replace('0000b273', '00001e02')} 300w`,
    `${original} 640w`,
  ].join(', '));
  assert.equal(image.props.sizes, 'auto, (min-width: 640px) 40px, 36px');
});

test('upload candidates and original fallback use fresh cache keys, keeping the version and extension', () => {
  const { render, setCoverAllowed } = component();
  const src = '/api/songs/example-id/cover-image?v=42&ext=png';
  setCoverAllowed(false);
  assert.equal(img(render({ src })), undefined);
  setCoverAllowed(true);
  const image = img(render({ src }));
  const fresh = `${src}&cv=2`;
  assert.equal(image.props.src, fresh);
  assert.match(String(image.props.srcSet), /cover-image\?v=42&ext=png&cv=2&variant=square&w=192 192w/);
  (image.props.onError as (event: unknown) => void)({ currentTarget: {
    currentSrc: `https://example.test${fresh}&w=192`, src: `https://example.test${fresh}`,
  } });
  const fallback = img(render({ src }));
  assert.equal(fallback.props.src, fresh);
  assert.equal(fallback.props.srcSet, undefined);
});

test('selected variant failure retries the original once and a new source starts fresh', () => {
  const { render } = component();
  const props = { src: original, size: 'sm' };
  const variant = img(render(props));
  const fail = (image: Element, currentSrc: string) => (image.props.onError as (event: unknown) => void)({ currentTarget: { currentSrc, src: original } });
  fail(variant, original.replace('0000b273', '00004851'));
  const fallback = img(render(props));
  assert.equal(fallback.props.src, original);
  assert.equal(fallback.props.srcSet, undefined);
  assert.notEqual(fallback.key, variant.key);
  fail(fallback, original);
  assert.equal(img(render(props)), undefined);
  const newSource = img(render({ ...props, src: original.replace(/28$/, '29') }));
  assert.ok(newSource.props.srcSet);
  assert.match(String(newSource.props.className), /opacity-0/);
});
