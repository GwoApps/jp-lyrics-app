/**
 * Issue #592 — guests must not land on an editable song form (or a create
 * form they cannot submit). The detail page already hides editor entries from
 * readers; the editor pages themselves must enforce the same boundary.
 *
 * These are source-level invariants (the repo has no React test renderer) and
 * are asserted with RegExp.test so a failure prints the rule, not a whole file.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const editPage = read('src/app/songs/[id]/edit/page.tsx');
const newPage = read('src/app/songs/new/page.tsx');
const locales = ['en', 'ja', 'zh-CN', 'zh-TW'] as const;

test('song edit page: 401/403 loads render a permission state, never the form', () => {
  assert.match(editPage, /response\.status === 401 \|\| response\.status === 403/);
  assert.match(editPage, /setForbidden\(true\)/);
  assert.match(editPage, /data\.permissions\?\.can_edit !== true\) return \{ forbidden: true \}/);
  assert.match(editPage, /if \(forbidden\) \{[\s\S]*?return \([\s\S]*?t\('apiErrors\.forbidden'\)/);
  // The permission state returns before SongForm is ever mounted.
  const forbiddenBranch = editPage.slice(editPage.indexOf('if (forbidden) {'), editPage.indexOf('if (!song) {'));
  assert.doesNotMatch(forbiddenBranch, /<SongForm/);
});

test('song edit page: still renders the form for permitted editors', () => {
  assert.match(editPage, /<SongForm[\s\S]*?mode="edit"/);
  assert.match(editPage, /editable=\{song\.permissions\?\.can_edit === true\}/);
});

test('song edit page: destructive clear controls are editors-only', () => {
  assert.match(editPage, /const canEdit = song\.permissions\?\.can_edit === true;/);
  const section = editPage.slice(
    editPage.indexOf('{/* 歌词相关子数据清除区'),
    editPage.indexOf('{toast && <Toast'),
  );
  assert.match(section, /\{canEdit && \(/);
});

test('new song page: confirmed guests get a sign-in state instead of the form', () => {
  assert.match(newPage, /useAuthSession\(\)/);
  assert.match(newPage, /session !== null && !session\.user/);
  const guestBranch = newPage.slice(newPage.indexOf('if (session !== null'), newPage.indexOf('const handleSave'));
  assert.match(guestBranch, /t\('new\.loginRequired'\)/);
  assert.doesNotMatch(guestBranch, /<SongForm/);
  assert.match(newPage, /const handleSave[\s\S]*?<SongForm/);
});

test('all locales carry new.loginRequired', () => {
  for (const locale of locales) {
    const dict = JSON.parse(read(`src/i18n/${locale}.json`)) as Record<string, Record<string, string>>;
    const value = dict.new?.loginRequired;
    assert.ok(value, `${locale} missing new.loginRequired`);
    assert.notEqual(value, 'new.loginRequired', `${locale} leaks raw key`);
  }
});
