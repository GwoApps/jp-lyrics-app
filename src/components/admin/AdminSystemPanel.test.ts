/**
 * ISSUE #665 — the restore dialog must accept a backup file (picker or
 * drag-drop) and filter the song list instead of forcing admins to paste
 * multi-megabyte JSON into a textarea and scroll a 5-row list.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import React from 'react';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('./AdminSystemPanel.tsx', import.meta.url), 'utf8');
type Element = React.ReactElement<Record<string, unknown>>;

const SYSTEM_DATA = {
  translation: { provider: null, model: null, base_url: null, source: 'none', has_api_key: false, api_key_masked: null },
  ai_usage: { scope: 'workers-ai', status: 'not-applicable', date: '2026-01-01', used: 0, requests: 0, limit: 0 },
  import_jobs: [],
  recent_activity: [],
};

const PLAN = {
  version: 2,
  exported_at: '2026-01-01T00:00:00.000Z',
  mode: 'merge',
  counts: { songs: 2, songs_new: 2, songs_changed: 0, songs_skipped: 0, songs_excluded: 0, favorites: 0, collections: 0, covers: 0 },
  changes: [
    { kind: 'song_add', id: 's1', detail: 'Alpha — Singer A', reason: 'included' },
    { kind: 'song_add', id: 's2', detail: 'Beta — Singer B', reason: 'included' },
  ],
  availableSongs: [{ id: 's1', detail: 'Alpha — Singer A' }, { id: 's2', detail: 'Beta — Singer B' }],
};

/** Hook shim: `states` is ordered by the useState calls in the component. */
function mount(options: { fetchImpl?: () => Promise<unknown> } = {}) {
  const states: unknown[] = [];
  let cursor = 0;
  let tree: Element;
  const hooks = {
    useState(initial: unknown) {
      const i = cursor++;
      if (!(i in states)) states[i] = initial;
      return [states[i], (next: unknown) => {
        states[i] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(states[i]) : next;
        tree = render();
      }];
    },
    useCallback(fn: unknown) { return fn; },
    useRef(initial: unknown) { return { current: initial ?? null }; },
    useEffect() {},
  };
  const context: Record<string, unknown> = {
    exports: {},
    console,
    process,
    setTimeout,
    clearTimeout,
    fetch: options.fetchImpl ?? (async () => ({ ok: true, json: async () => PLAN })),
    FileReader: class {
      result: string | null = null;
      onerror: (() => void) | null = null;
      onload: (() => void) | null = null;
      readAsText(file: { content: string }) {
        this.result = file.content;
        this.onload?.();
      }
    },
    React: { ...React, ...hooks },
    require(specifier: string) {
      if (specifier === 'react') return { ...React, ...hooks };
      if (specifier === 'lucide-react') return new Proxy({}, { get: (_t, name) => name });
      if (specifier === '@/lib/i18n') return { useI18n: () => ({ t: (key: string) => key, locale: 'en' }) };
      if (specifier === '@/components/ui/dialog') {
        return { __esModule: true, default: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children) };
      }
      if (specifier === './admin-types') return { localeToBCP47: () => 'en-US' };
      if (specifier === '@/lib/db-time') return { formatDbDateTime: () => '' };
      if (specifier === './TranslationConfigPanel' || specifier === './LyricsProvidersPanel') {
        return { __esModule: true, default: () => null };
      }
      if (specifier === '@/lib/library-backup-limits' || specifier === '@/lib/library-restore-error-keys') {
        return require(specifier.replace('@/lib/', '../../lib/') + '.ts');
      }
      if (specifier === '@/lib/admin-routing') {
        return { ADMIN_SYSTEM_SECTION_TARGET: { translation: 't', 'lyrics-providers': 'l' } };
      }
      return require(specifier);
    },
  };
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  runInNewContext(code, context);

  function render(): Element {
    cursor = 0;
    return (context.exports as { default: (props: Record<string, unknown>) => Element }).default({}) as Element;
  }

  // No state setter runs during render, so the hook order observed above is
  // stable and matches the source order of useState calls.
  // data(0), loading(1), error(2), configOpen(3), exporting(4), restoreOpen(5),
  // lyricsProvidersOpen(6), backupText(7), restoreMode(8), includeFavorites(9),
  // includeCovers(10), selectedSongIds(11), availableSongs(12), songFilter(13),
  // restoreFile(14), restoreFileBusy(15), restoreFileDragging(16), restorePlan(17),
  // restoreBusy(18), restoreError(19), flashSection(20), exportError(21)
  states[0] = SYSTEM_DATA;
  states[1] = false;
  states[5] = true;
  tree = render();
  return {
    tree: () => tree,
    states,
  };
}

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

function find(tree: Element, predicate: (node: Element) => boolean): Element {
  const node = nodes(tree).find(predicate);
  assert.ok(node, 'expected element not found');
  return node;
}

test('restore dialog offers a JSON file picker and drag-drop target', async () => {
  const app = mount();
  const fileInput = find(app.tree(), (n) => n.type === 'input' && n.props.type === 'file');
  assert.ok(String(fileInput.props.accept).includes('.json'));
  assert.equal(fileInput.props.className, 'hidden');

  const dropZone = find(app.tree(), (n) => typeof n.props.onDrop === 'function');
  (dropZone.props.onDrop as (e: unknown) => void)({
    preventDefault() {},
    dataTransfer: { files: [{ name: 'backup.json', size: 12, content: '{"songs":[]}' }] },
  });
  const textarea = find(app.tree(), (n) => n.type === 'textarea');
  assert.equal(textarea.props.value, '{"songs":[]}');
});

test('oversized backups are rejected before reading', () => {
  const app = mount();
  const fileInput = find(app.tree(), (n) => n.type === 'input' && n.props.type === 'file');
  (fileInput.props.onChange as (e: unknown) => void)({ target: { files: [{ name: 'big.json', size: 60 * 1024 * 1024, content: '{}' }], value: '' } });
  assert.ok(nodes(app.tree()).some((n) => textOf(n) === 'admin.restoreFileTooLarge'));
  const textarea = find(app.tree(), (n) => n.type === 'textarea');
  assert.equal(textarea.props.value, '');
});

test('song list has a search input that filters and a select-all that respects it', async () => {
  const app = mount();
  const previewButton = find(app.tree(), (n) => n.type === 'button' && textOf(n) === 'admin.restorePreviewButton');
  await (previewButton.props.onClick as () => Promise<void>)();
  await new Promise((resolve) => setTimeout(resolve, 0));
  app.tree();

  const search = find(app.tree(), (n) => n.type === 'input' && n.props.type === 'search');
  (search.props.onChange as (e: unknown) => void)({ target: { value: 'beta' } });
  // The song rows are the labelled checkboxes whose sibling text is a song detail.
  const rows = nodes(app.tree()).filter((n) => n.type === 'label' && (
    textOf(n).includes('Alpha') || textOf(n).includes('Beta')
  )).filter((n) => !textOf(n).includes('admin.restoreFileChoose'));
  assert.equal(rows.length, 1, `expected one matching song row, got ${rows.length}`);
  assert.ok(textOf(rows[0]!).includes('Beta'));

  const selectAll = find(app.tree(), (n) => n.type === 'button' && textOf(n) === 'admin.restoreSelectAll');
  (selectAll.props.onClick as () => void)();
  // selectedSongIds is the 12th useState call.
  assert.deepEqual(app.states[11], ['s2']);
});

test('a refused preview/restore shows the server error code, not a generic message', async () => {
  const app = mount({
    fetchImpl: async () => ({ ok: false, json: async () => ({ error: 'backup_too_large' }) }),
  });
  const previewButton = find(app.tree(), (n) => n.type === 'button' && textOf(n) === 'admin.restorePreviewButton');
  await (previewButton.props.onClick as () => Promise<void>)();
  await new Promise((resolve) => setTimeout(resolve, 0));
  // restoreError is the 20th useState call; `t` echoes the key it was given.
  assert.equal(app.states[19], 'admin.restoreFileTooLarge');

  const confirmButton = find(app.tree(), (n) => n.type === 'button' && textOf(n) === 'admin.restoreConfirmButton');
  await (confirmButton.props.onClick as () => Promise<void>)();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(app.states[19], 'admin.restoreFileTooLarge');
});

test('an unknown server error code falls back to the generic restore message', async () => {
  const app = mount({
    fetchImpl: async () => ({ ok: false, json: async () => ({ error: 'import_failed' }) }),
  });
  const previewButton = find(app.tree(), (n) => n.type === 'button' && textOf(n) === 'admin.restorePreviewButton');
  await (previewButton.props.onClick as () => Promise<void>)();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(app.states[19], 'admin.restoreInvalidBackup');

  const confirmButton = find(app.tree(), (n) => n.type === 'button' && textOf(n) === 'admin.restoreConfirmButton');
  await (confirmButton.props.onClick as () => Promise<void>)();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(app.states[19], 'admin.restoreFailed');
});

/**
 * ISSUE #714 — a failed full-backup export must stay visible to the admin.
 * The page previously swallowed both a non-2xx response and a network error,
 * leaving the retry button looking normal with no clue anything went wrong.
 */
test('a non-2xx export shows a localized error and lets the button retry', async () => {
  const app = mount({
    fetchImpl: async () => ({ ok: false, json: async () => ({ error: 'export_failed' }) }),
  });
  const exportButton = find(app.tree(), (n) => n.type === 'button' && textOf(n) === 'admin.systemBackupButton');
  await (exportButton.props.onClick as () => Promise<void>)();
  await new Promise((resolve) => setTimeout(resolve, 0));
  // exportError is the last useState call; an unknown code uses the generic key.
  assert.equal(app.states[21], 'admin.systemBackupExportFailed');
  assert.equal(app.states[4], false);
  assert.ok(nodes(app.tree()).some((n) => n.props.role === 'alert' && textOf(n) === 'admin.systemBackupExportFailed'));
});

test('a network failure shows the export error; a known code maps to its own copy', async () => {
  const network = mount({ fetchImpl: async () => { throw new Error('offline'); } });
  const firstButton = find(network.tree(), (n) => n.type === 'button' && textOf(n) === 'admin.systemBackupNoCoversButton');
  await (firstButton.props.onClick as () => Promise<void>)();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(network.states[21], 'admin.systemBackupExportFailed');

  const forbidden = mount({
    fetchImpl: async () => ({ ok: false, json: async () => ({ error: 'forbidden' }) }),
  });
  const secondButton = find(forbidden.tree(), (n) => n.type === 'button' && textOf(n) === 'admin.systemBackupButton');
  await (secondButton.props.onClick as () => Promise<void>)();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(forbidden.states[21], 'admin.systemBackupExportForbidden');
});
