/**
 * Issue #562 — the cover section used the "change cover" copy even on the
 * create page, where no artwork exists yet. The section title must be neutral
 * and the button must distinguish upload (create) from replace (edit).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import React from 'react';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('./SongForm.tsx', import.meta.url), 'utf8');
type Element = React.ReactElement<Record<string, unknown>>;

function nodes(root: React.ReactNode): Element[] {
  if (!React.isValidElement(root)) return [];
  const node = root as Element;
  return [node, ...React.Children.toArray(node.props.children as React.ReactNode).flatMap(nodes)];
}

function textOf(node: Element): string {
  return React.Children.toArray(node.props.children as React.ReactNode)
    .map((child) => typeof child === 'string' ? child : React.isValidElement(child) ? textOf(child as Element) : '')
    .join('');
}

function render(mode: 'create' | 'edit'): Element {
  const exports: { default?: (props: Record<string, unknown>) => React.ReactNode } = {};
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  runInNewContext(code, {
    exports,
    require: (specifier: string) => {
      if (specifier === 'react') return {
        ...React,
        useState: (initial: unknown) => [
          typeof initial === 'function' ? (initial as () => unknown)() : initial,
          () => {},
        ],
        useRef: () => ({ current: null }),
        useEffect: () => {},
      };
      if (specifier === 'next/navigation') return { useRouter: () => ({ push: () => {} }) };
      if (specifier === 'lucide-react') return new Proxy({}, { get: (_target, name) => name });
      if (specifier === '@/lib/i18n') return { useI18n: () => ({ t: (key: string) => key }) };
      if (specifier === '@/lib/lyrics-reading') return { detectCantoneseLyrics: () => null };
      if (specifier === '@/lib/cover-compress') {
        return { isCoverRejected: () => false, MAX_COVER_BYTES: 1_500_000, prepareCoverFile: async () => null };
      }
      if (specifier === '@/lib/linkcore-error-keys') return { linkcoreErrorKey: () => '' };
      if (specifier === '@/components/Toast') return { __esModule: true, default: () => null };
      return require(specifier);
    },
  });
  return exports.default!({
    ns: mode === 'create' ? 'new' : 'edit',
    mode,
    initialTitle: 'Song',
    initialArtist: 'Artist',
    canManageCover: true,
    onSave: async () => ({ id: 'song-1' }),
    cancelHref: '/',
  }) as Element;
}

function coverLabel(tree: Element): string {
  const label = nodes(tree).find((node) => node.type === 'label' && textOf(node) === 'song.coverSection')!;
  return textOf(label);
}

function coverButton(tree: Element): string {
  const button = nodes(tree).find((node) => node.type === 'button' && /^song\.(addCover|uploadCover|coverUploading)$/.test(textOf(node)))!;
  return textOf(button);
}

test('create page shows a neutral section title and an upload button', () => {
  const tree = render('create');
  assert.equal(coverLabel(tree), 'song.coverSection');
  assert.equal(coverButton(tree), 'song.addCover');
});

test('edit page keeps the change-cover button', () => {
  const tree = render('edit');
  assert.equal(coverLabel(tree), 'song.coverSection');
  assert.equal(coverButton(tree), 'song.uploadCover');
});
