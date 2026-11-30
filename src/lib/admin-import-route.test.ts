/**
 * POST /api/admin/import (ISSUE #560) — admin-only restore boundary tests.
 * Dependencies are faked; the real planner is used through the loader.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import * as libraryExport from './library-export.ts';
import * as libraryImport from './library-import.ts';

const ROUTE = 'src/app/api/admin/import/route.ts';
const SONG = {
  id: 'song-1', title: 'Song', artist: 'Artist', lyrics_raw: 'line', lyrics_furigana: '[]',
  reading_scheme: 'ja-kana', lyrics_synced: '', lyrics_translation: '[]',
  lyrics_translation_lang: null, lyrics_glossary: null, lyrics_source: 'manual',
  lyrics_confidence: 100, lyrics_fetched_at: null, spotify_track_id: null,
  spotify_album: null, spotify_duration_ms: null, created_by: '', created_by_name: '',
  is_public: 0, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
  metadata: {
    lyrics_source: 'manual', lyrics_confidence: 100, lyrics_fetched_at: null,
    spotify_track_id: null, spotify_album: null, spotify_duration_ms: null,
    created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
  },
};

const BACKUP = JSON.stringify(libraryExport.buildLibraryExport([SONG], new Date(SONG.created_at), {
  favorites: [{ user_email: 'fan@example.com', song_id: SONG.id, in_unclassified: 1, created_at: SONG.created_at }],
  collections: [{
    id: 'col-1', user_email: 'fan@example.com', name: 'Favs',
    created_at: SONG.created_at, song_ids: [SONG.id],
  }],
  covers: [{ song_id: SONG.id, mime: 'image/png', data: libraryExport.encodeCoverData(new Uint8Array([1, 2, 3])) }],
}));

interface FakeState {
  executed: Array<{ sql: string; args?: unknown[] }>;
  audits: unknown[];
}

function loadGet(options: { isAdmin?: boolean; state?: FakeState; body?: Record<string, unknown> } = {}) {
  const exports: { POST?: (request: unknown) => Promise<Response> } = {};
  const state = options.state ?? { executed: [], audits: [] };
  const code = ts.transpileModule(readFileSync(ROUTE, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(code, {
    exports,
    console,
    process,
    require: (name: string) => {
      if (name === 'next/server') {
        return {
          NextRequest: class {},
          NextResponse: { json: (body: unknown, init?: ResponseInit) => Response.json(body, init) },
        };
      }
      if (name === '@/lib/db') {
        return {
          getDB: () => ({
            all: async () => [],
            run: async () => {},
            transaction: async (fn: (tx: unknown) => Promise<void>) => fn({
              run: async (query: unknown) => {
                const tagged = query as { sql?: string; strings?: TemplateStringsArray };
                const sqlText = typeof query === 'string' ? query
                  : tagged.sql ?? tagged.strings?.join(' ? ') ?? '';
                state.executed.push({ sql: sqlText, args: (query as { args?: unknown[] }).args });
              },
              insert: () => ({ values: (value: unknown) => ({ run: async () => { state.audits.push(value); } }) }),
            }),
          }),
          sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
        };
      }
      if (name === '@/lib/auth') {
        return { getAuthUser: async () => options.isAdmin === false ? null : { isAdmin: true, id: 'admin-1' } };
      }
      if (name === '@/lib/admin') {
        return {
          hasUnknownFields: (body: Record<string, unknown>, allowed: Set<string>) =>
            Object.keys(body).some((key) => !allowed.has(key)),
          isSameOriginRequest: () => true,
          parseStrictJson: async () => options.body ?? { action: 'preview', backup: BACKUP, mode: 'merge' },
          writeAuditLog: async (tx: unknown, entry: unknown) => {
            (tx as { insert: (t: unknown) => { values: (v: unknown) => { run: () => Promise<unknown> } } })
              .insert(null).values(entry).run();
          },
        };
      }
      if (name === '@/lib/library-export') {
        const mod: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(libraryExport)) mod[key] = value;
        mod.__esModule = false;
        mod.default = libraryExport;
        return mod;
      }
      if (name === '@/lib/library-import') {
        const mod: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(libraryImport)) mod[key] = value;
        mod.__esModule = false;
        mod.default = libraryImport;
        mod.planLibraryImport = (...args: unknown[]) => {
          const plan = libraryImport.planLibraryImport(...(args as Parameters<typeof libraryImport.planLibraryImport>));
            return plan;
        };
        return mod;
      }
      if (name === '@/lib/cover-store') return { putCover: async () => {} };
      throw new Error(`Unexpected dependency ${name}`);
    },
  });
  const request = { headers: { get: () => null }, json: async () => options.body ?? {} };
  return { post: () => exports.POST!(request), state };
}

test('only admins can preview or restore a backup', async () => {
  const res = await loadGet({ isAdmin: false }).post();
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: 'forbidden' });
});

test('preview validates and diffs without writing', async () => {
  const { post, state } = loadGet();
  const res = await post();
  assert.equal(res.status, 200);
  const body = await res.json() as { counts: { songs: number }; changes: unknown[] };
  assert.equal(body.counts.songs, 1);
  assert.equal(body.changes.length, 4);
  assert.equal(state.executed.length, 0);
});

test('restore replays the plan inside a transaction and writes an audit row', async () => {
  const state: FakeState = { executed: [], audits: [] };
  const res = await loadGet({ state, body: { action: 'restore', backup: BACKUP, mode: 'merge' } }).post();
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.equal(state.audits.length, 1);
  assert.ok(state.executed.some((entry) => entry.sql.startsWith('INSERT INTO songs')));
  assert.ok(state.executed.every((entry) => !entry.sql.includes('fan@example.com')));
});

test('restore honors include_favorites and include_covers checkboxes', async () => {
  const state: FakeState = { executed: [], audits: [] };
  const res = await loadGet({
    state,
    body: {
      action: 'restore', backup: BACKUP, mode: 'merge',
      include_favorites: false, include_covers: false,
    },
  }).post();
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.deepEqual((await res.json() as { counts: { favorites: number; collections: number; covers: number } }).counts, {
    songs: 1, songs_new: 1, songs_changed: 0, favorites: 0, collections: 0, covers: 0,
  });
  assert.ok(state.executed.some((entry) => entry.sql.startsWith('INSERT INTO songs')));
  assert.ok(state.executed.every((entry) => !entry.sql.startsWith('INSERT INTO favorites')));
  assert.ok(state.executed.every((entry) => !entry.sql.startsWith('INSERT INTO collections')));
  assert.ok(state.executed.every((entry) => !entry.sql.startsWith('INSERT INTO collection_songs')));
  assert.ok(state.executed.every((entry) => !entry.sql.includes('INSERT INTO song_covers')));
  assert.equal(state.audits.length, 1);
});

test('invalid backup and unknown fields are rejected before any write', async () => {
  const invalid = await loadGet({ body: { action: 'preview', backup: 'not json', mode: 'merge' } }).post();
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'invalid_backup_json' });
  const extra = await loadGet({ body: { action: 'preview', backup: BACKUP, mode: 'merge', drop: true } }).post();
  assert.equal(extra.status, 400);
  assert.deepEqual(await extra.json(), { error: 'invalid_fields' });
});
