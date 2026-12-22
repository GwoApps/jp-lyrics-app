/**
 * ISSUE #702: the restore endpoint's `error` codes must reach the admin panel
 * as concrete localized copy, and the backup size limit the picker enforces
 * must be the same number the server enforces and the copy advertises.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { LIBRARY_BACKUP_MAX_BYTES, LIBRARY_BACKUP_MAX_MB } from './library-backup-limits.ts';
import { LIBRARY_RESTORE_ERROR_KEYS, libraryRestoreErrorKey } from './library-restore-error-keys.ts';

const here = dirname(fileURLToPath(import.meta.url));
const i18nDir = join(here, '..', 'i18n');
const routePath = join(here, '..', 'app', 'api', 'admin', 'import', 'route.ts');
const LOCALES = ['ja', 'en', 'zh-CN', 'zh-TW'] as const;

type Dict = Record<string, Record<string, string>>;

const loadDict = (locale: string): Dict =>
  JSON.parse(readFileSync(join(i18nDir, `${locale}.json`), 'utf8'));

const dictionaryValue = (dict: Dict, dottedKey: string): string | undefined => {
  const [namespace, ...rest] = dottedKey.split('.');
  return dict[namespace]?.[rest.join('.')];
};

test('every mapped restore code resolves to a human-readable value in all four locales', () => {
  for (const locale of LOCALES) {
    const dict = loadDict(locale);
    for (const [code, dottedKey] of Object.entries(LIBRARY_RESTORE_ERROR_KEYS)) {
      const value = dictionaryValue(dict, dottedKey);
      assert.ok(value, `${locale}.json is missing ${dottedKey} (code ${code})`);
      assert.notEqual(value, dottedKey, `${locale}.json ${dottedKey} leaks the raw key`);
      assert.ok(value.trim().length > 0, `${locale}.json ${dottedKey} is empty`);
    }
  }
});

test('the map covers every code the import route and the restore planner can answer with', () => {
  const route = readFileSync(routePath, 'utf8');
  const literals = [...route.matchAll(/error:\s*'([^']+)'/g)].map((match) => match[1]);
  assert.ok(literals.includes('backup_has_no_covers'), 'route should answer backup_has_no_covers');
  assert.ok(literals.includes('invalid_song_ids'), 'route should answer invalid_song_ids');
  for (const code of literals) {
    assert.ok(Object.hasOwn(LIBRARY_RESTORE_ERROR_KEYS, code), `mapping is missing the route code "${code}"`);
  }
  const planner = readFileSync(join(here, 'library-import.ts'), 'utf8');
  const thrown = [...planner.matchAll(/new LibraryImportError\('([^']+)'\)/g)].map((match) => match[1]);
  assert.ok(thrown.includes('backup_too_large'), 'planner should throw backup_too_large');
  for (const code of thrown) {
    assert.ok(Object.hasOwn(LIBRARY_RESTORE_ERROR_KEYS, code), `mapping is missing the planner code "${code}"`);
  }
});

test('unknown or missing codes resolve to null so the caller can fall back', () => {
  assert.equal(libraryRestoreErrorKey(undefined), null);
  assert.equal(libraryRestoreErrorKey(''), null);
  assert.equal(libraryRestoreErrorKey('import_failed'), null);
  // Prototype keys must not resolve through the lookup.
  assert.equal(libraryRestoreErrorKey('constructor'), null);
});

test('the shared size limit and the four locale strings agree on the same megabyte value', () => {
  assert.equal(LIBRARY_BACKUP_MAX_MB, 50);
  for (const locale of LOCALES) {
    const copy = dictionaryValue(loadDict(locale), 'admin.restoreFileTooLarge') ?? '';
    assert.ok(
      copy.includes(`${LIBRARY_BACKUP_MAX_MB} MB`),
      `${locale}.json admin.restoreFileTooLarge should mention ${LIBRARY_BACKUP_MAX_MB} MB, got: ${copy}`,
    );
  }
});

test('the restore planner holds the request to exactly the shared limit', async () => {
  const { LibraryImportError, planLibraryImport } = await import('./library-import.ts');
  const { buildLibraryExport } = await import('./library-export.ts');
  const song = {
    id: 'song-1',
    title: 'Song',
    artist: 'Artist',
    lyrics_raw: 'line',
    lyrics_furigana: '[]',
    reading_scheme: 'ja-kana',
    lyrics_synced: '',
    lyrics_translation: '[]',
    lyrics_translation_lang: null,
    lyrics_glossary: null,
    lyrics_source: 'manual',
    lyrics_confidence: 100,
    lyrics_fetched_at: null,
    spotify_track_id: null,
    spotify_album: null,
    spotify_duration_ms: null,
    created_by: 'owner@example.com',
    created_by_name: 'Owner',
    is_public: 0,
    created_at: '2026-12-14T00:00:00.000Z',
    updated_at: '2026-12-14T00:00:00.000Z',
  };
  const base = JSON.stringify(buildLibraryExport([song], new Date('2026-12-14T00:00:00.000Z'), {
    favorites: [], collections: [], covers: [],
  }));
  // Pad with whitespace so the document stays valid JSON of a chosen byte size.
  const padded = (bytes: number) => base + ' '.repeat(bytes - base.length);
  const options = { mode: 'merge' as const, includeFavorites: true, includeCovers: true };

  // 45 MB used to pass the picker and be refused by a 40 MB server limit.
  assert.doesNotThrow(() => planLibraryImport(padded(45 * 1024 * 1024), options, []));
  assert.throws(
    () => planLibraryImport(padded(LIBRARY_BACKUP_MAX_BYTES + 1), options, []),
    (error: unknown) => error instanceof LibraryImportError && error.code === 'backup_too_large',
  );
});
