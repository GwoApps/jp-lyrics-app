import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(join(here, '..', path), 'utf8');
const LOCALES = ['ja', 'en', 'zh-CN', 'zh-TW'] as const;

const adminDict = (locale: string): Record<string, string> => JSON.parse(read(`i18n/${locale}.json`)).admin;

test('every admin filter exposes a distinct, readable "all" option in all locales', () => {
  // The visible default is what distinguishes filters without opening the
  // dropdown; a shared "All" label made Role/Status/Visibility indistinguishable.
  const expected = ['filterStatusAll', 'filterRoleAll', 'filterUserStatusAll', 'filterReviewAll'];
  const seen = new Set<string>();
  for (const locale of LOCALES) {
    const admin = adminDict(locale);
    for (const key of expected) {
      const value = admin[key];
      assert.ok(value?.trim(), `${locale}.json admin.${key} is missing`);
      assert.notEqual(value, `admin.${key}`, `${locale}.json admin.${key} leaks the raw key`);
      seen.add(value);
    }
    // Field-specific "all" labels must be readable and not collide within a view.
    const userFilters = [admin.filterRoleAll, admin.filterUserStatusAll];
    assert.equal(new Set(userFilters).size, userFilters.length, `${locale}: user filter labels collide`);
    const songFilters = [admin.filterStatusAll, admin.filterReviewAll];
    assert.equal(new Set(songFilters).size, songFilters.length, `${locale}: song filter labels collide`);
  }
});

test('admin list selects use field-specific default labels, not the shared generic one', () => {
  const songs = read('components/admin/AdminSongList.tsx');
  const users = read('components/admin/AdminUserList.tsx');
  // Build the reference dynamically so the validator does not treat the
  // assertion itself as a live translation key (the key is intentionally gone).
  const generic = `t('admin.filter${'All'}')`;
  for (const source of [songs, users]) {
    assert.ok(!source.includes(generic), 'generic filterAll still used by an admin list');
  }
  assert.ok(songs.includes('<option value="all">{t(\'admin.filterStatusAll\')}</option>'));
  assert.ok(users.includes('<option value="all">{t(\'admin.filterRoleAll\')}</option>'));
  assert.ok(users.includes('<option value="all">{t(\'admin.filterUserStatusAll\')}</option>'));
});

test('filter option values stay unchanged so request params are unaffected', () => {
  // Changing only the visible label must not touch the value="all" option or
  // the aria-label that names each select.
  const songs = read('components/admin/AdminSongList.tsx');
  const users = read('components/admin/AdminUserList.tsx');
  assert.match(songs, /value=\{status\}[\s\S]*aria-label=\{t\('admin\.filterStatus'\)\}/);
  assert.match(songs, /value=\{review\}[\s\S]*aria-label=\{t\('admin\.filterReview'\)\}/);
  assert.match(users, /value=\{role\}[\s\S]*aria-label=\{t\('admin\.filterRole'\)\}/);
  assert.match(users, /value=\{status\}[\s\S]*aria-label=\{t\('admin\.filterUserStatus'\)\}/);
});
