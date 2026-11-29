/**
 * Diff preview truncation (issue #552).
 *
 * The server returns every change row; this component decides how many are
 * visible, so expanding must reveal late rows and the "…" hint must stay while
 * any rows are still hidden.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import React from 'react';
import ts from 'typescript';
import type { LyricsDiff } from '@/lib/lyrics-diff';

const require = createRequire(import.meta.url);

type Element = React.ReactElement<Record<string, unknown>>;
type TCall = (key: string, params?: Record<string, string>) => string;

function nodes(root: React.ReactNode): Element[] {
  if (!React.isValidElement(root)) return [];
  const node = root as Element;
  return [node, ...React.Children.toArray(node.props.children as React.ReactNode).flatMap(nodes)];
}

function texts(root: React.ReactNode): string[] {
  const out: string[] = [];
  const visit = (node: React.ReactNode) => {
    if (typeof node === 'string' || typeof node === 'number') out.push(String(node));
    else if (React.isValidElement(node)) {
      React.Children.toArray((node as Element).props.children as React.ReactNode).forEach(visit);
    }
  };
  visit(root);
  return out;
}

function render(diff: LyricsDiff, t: TCall = (key, params) => `${key}:${params?.count ?? ''}`) {
  const exports: Record<string, unknown> = {};
  const states: unknown[] = [];
  let stateIndex = 0;
  let tree: React.ReactNode = null;

  const code = ts.transpileModule(readFileSync('src/components/song/LyricsDiffPreview.tsx', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;

  runInNewContext(code, {
    exports,
    require: (name: string) => {
      if (name === 'react') {
        return {
          ...React,
          useState: (initial: unknown) => {
            const index = stateIndex++;
            if (!(index in states)) states[index] = initial;
            return [states[index], (next: unknown) => {
              states[index] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(states[index]) : next;
              rerender();
            }];
          },
        };
      }
      if (name === 'react/jsx-runtime') return require(name);
      if (name === '@/lib/i18n') return { useI18n: () => ({ t }) };
      throw new Error(`Unexpected dependency ${name}`);
    },
  });

  const Component = exports.default as (input: object) => React.ReactNode;
  const rerender = () => {
    stateIndex = 0;
    tree = Component({ diff });
  };
  rerender();

  return {
    tree: () => tree,
    texts: () => texts(tree),
    buttons: () => nodes(tree).filter((node) => node.type === 'button'),
    click: (node: Element) => { (node.props.onClick as () => void)(); },
  };
}

const ROWS = Array.from({ length: 10 }, (_, i) => ({
  newLine: i + 1, oldLine: i + 1, type: 'changed' as const, text: `new${i}`, oldText: `old${i}`,
}));
const DIFF: LyricsDiff = { added: 0, removed: 0, changed: 10, totalChanges: 10, rows: ROWS };

test('collapsed view shows only the first four rows plus an ellipsis', () => {
  const h = render(DIFF);
  const shown = h.texts().filter((s) => s.includes(' → '));
  assert.deepEqual(shown, ['old0 → new0', 'old1 → new1', 'old2 → new2', 'old3 → new3']);
  assert.ok(h.texts().includes('…'));
  assert.equal(h.buttons().length, 1);
});

test('expanding reveals every row from the full server payload', () => {
  const h = render(DIFF);
  h.click(h.buttons()[0]);
  const shown = h.texts().filter((s) => s.includes(' → '));
  assert.equal(shown.length, 10, 'late rows (5–10) are reachable');
  assert.ok(shown.includes('old9 → new9'));
  assert.ok(!h.texts().includes('…'), 'no rows remain hidden');
});

test('expand count uses all rows, not the truncated 8-row server cap', () => {
  const h = render(DIFF, (key, params) => (key === 'song.syncDiffExpand' ? `Expand ${params?.count}` : key));
  assert.ok(h.texts().includes('Expand 10'), 'button promises all 10 changes');
});

test('a short diff has neither ellipsis nor expand button', () => {
  const h = render({ ...DIFF, rows: ROWS.slice(0, 3), totalChanges: 3 });
  assert.ok(!h.texts().includes('…'));
  assert.equal(h.buttons().length, 0);
});
