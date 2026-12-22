/**
 * ISSUE #723 — a network interruption during a chunked playlist import must
 * keep the resume point and the "continue import" hint, matching the alert's
 * promise that progress is saved. Only completion, cancellation or an explicit
 * clear removes it.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import React from 'react';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('./PlaylistImportDialog.tsx', import.meta.url), 'utf8');
type Element = React.ReactElement<Record<string, unknown>>;

const RESUME_KEY = 'jplrc-playlist-import-resume';
const INITIAL_RESUME = { jobId: 'job-test-1', total: 40, offset: 10, processed: 10 };
const JOB = { id: 'job-test-1', status: 'running', total: 40, processed: 10, imported: 10, skipped: 0, failed: 0 };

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

/** Minimal hook shim to drive the component's async handlers without a DOM. */
function mount(options: { fetchImpl?: typeof fetch; calls?: string[] } = {}) {
  const storage = new Map<string, string>([[RESUME_KEY, JSON.stringify(INITIAL_RESUME)]]);
  const writes: Array<string | null> = [];
  const states: unknown[] = [];
  let cursor = 0;
  let tree: Element;
  const useState = (initial: unknown) => {
    const i = cursor++;
    // `previousOpen` (9) matches `open` so the render-phase form reset stays a
    // no-op; `resumeState` (5) needs its initializer evaluated on every render.
    if (i === 9) states[i] = true;
    else if (i === 5) states[i] = typeof initial === 'function' ? (initial as () => unknown)() : null;
    else if (!(i in states)) states[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    return [states[i], (next: unknown) => {
      states[i] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(states[i]) : next;
      tree = render();
    }];
  };
  const hooks = {
    useState,
    useCallback: (fn: unknown) => fn,
    useRef: (initial: unknown) => ({ current: initial ?? null }),
    useEffect: () => {},
    useId: () => 'hint',
  };
  const context: Record<string, unknown> = {
    exports: {},
    window: { localStorage: { getItem: (key: string) => storage.get(key) ?? null } },
    console,
    process,
    // Fast-forward the retry backoff without relying on real timer ordering.
    setTimeout: (fn: () => void) => queueMicrotask(fn),
    clearTimeout,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); writes.push(value); },
      removeItem: (key: string) => { storage.delete(key); writes.push(null); },
    },
    fetch: (input: unknown, init?: RequestInit) => {
      options.calls?.push(`${init?.method ?? 'GET'} ${String(input)}`);
      return options.fetchImpl
        ? options.fetchImpl(input as RequestInfo, init)
        : fetch(input as RequestInfo, init);
    },
    React: Object.assign({}, React, hooks),
    require(specifier: string) {
      if (specifier === 'react') return Object.assign({}, React, hooks);
      if (specifier === 'lucide-react') return new Proxy({}, { get: (_t, name) => name });
      if (specifier === '@/lib/i18n') return { useI18n: () => ({ t: (key: string) => key }) };
      if (specifier === '@/lib/import-errors') return { importErrorMsg: () => 'home.playlistImportError' };
      if (specifier === '@/lib/playlist-import-constants') return { PLAYLIST_CHUNK_HOP: 10 };
      if (specifier === '@/components/ui/dialog') {
        return { __esModule: true, default: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children) };
      }
      if (specifier === '@/components/ConfirmDialog') return { __esModule: true, default: () => null };
      if (specifier === '@/components/Toast') return { __esModule: true, default: () => null };
      if (specifier === '@/components/ArtistLinks') return { __esModule: true, default: () => null };
      return require(specifier);
    },
  };
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  runInNewContext(code, context);

  function render(): Element {
    cursor = 0;
    return (context.exports as { default: (props: Record<string, unknown>) => Element }).default({
      open: true,
      onImported: () => {},
      onClose: () => {},
    }) as Element;
  }

  tree = render();
  const button = (label: string) => {
    const found = nodes(tree).find((n) => n.type === 'button' && textOf(n) === label);
    assert.ok(found, `button ${label} not found`);
    return found;
  };
  return {
    tree: () => tree,
    states,
    writes,
    storage,
    button,
    hasResumeHint: () => nodes(tree).some((n) => textOf(n) === 'home.playlistImportResumeHint'),
  };
}

function jsonResponse(data: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => data } as Response;
}

test('network failure keeps the resume point and shows the continue hint', async () => {
  const appCalls: string[] = [];
  const app = mount({
    calls: appCalls,
    fetchImpl: (async (_input: unknown, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'GET') {
        return jsonResponse({ job: JOB, tracks: [], resumeOffset: 10 });
      }
      throw new Error('network down');
    }) as unknown as typeof fetch,
  });

  assert.equal(app.hasResumeHint(), true, 'initial render has resume hint');
  assert.equal(JSON.stringify(app.states[5]), JSON.stringify(INITIAL_RESUME), 'resumeState seeded from localStorage');
  await (app.button('home.playlistImportResume').props.onClick as () => Promise<void>)();
  // 6 PUT attempts: 1 initial + 5 retries (issue #723 reproduction);
  // backoff timers are fast-forwarded in the shim above.
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(appCalls.filter((c) => c.startsWith('PUT ')).length, 6);

  assert.equal(app.writes.includes(null), false, 'resume point must not be cleared on network failure');
  assert.equal(app.storage.get(RESUME_KEY), JSON.stringify(INITIAL_RESUME));
  assert.equal((app.states[6] as { message: string }).message, 'home.playlistImportNetworkError', 'alert is shown');
  assert.equal(app.hasResumeHint(), true, 'the continue-import hint remains visible');
  // importing is the second useState call.
  assert.equal(app.states[1], false);

  // Dismissing the alert reveals the confirm form with the resume hint intact.
  const dialog = nodes(app.tree()).find((n) => typeof n.props.onConfirm === 'function');
  assert.ok(dialog);
  (dialog.props.onConfirm as () => void)();
  assert.equal(app.hasResumeHint(), true);
  assert.ok(app.button('home.playlistImportResume'));
});

test('job completion still deletes the resume point', async () => {
  const app = mount({
    fetchImpl: (async (_input: unknown, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      if (method === 'GET') return jsonResponse({ job: JOB, tracks: [], resumeOffset: 10 });
      if (method === 'PUT') {
        return jsonResponse({
          job: { ...JOB, status: 'completed', processed: 40, imported: 40 },
          tracks: [],
          nextOffset: 40,
          done: true,
        });
      }
      return jsonResponse({});
    }) as unknown as typeof fetch,
  });

  await (app.button('home.playlistImportResume').props.onClick as () => Promise<void>)();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(app.writes.includes(null), true, 'completion clears the resume point');
  assert.equal(app.storage.has(RESUME_KEY), false);
  assert.equal(app.hasResumeHint(), false);
});

test('explicit clear deletes the resume point', () => {
  const app = mount();
  (app.button('common.clear').props.onClick as () => void)();
  assert.equal(app.writes.includes(null), true);
  assert.equal(app.storage.has(RESUME_KEY), false);
  assert.equal(app.hasResumeHint(), false);
});
