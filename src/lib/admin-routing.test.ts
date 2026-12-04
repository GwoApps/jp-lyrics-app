import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ADMIN_SYSTEM_SECTION_TARGET,
  adminLocationFromPathname,
  buildAdminUrl,
  viewFromAdminPathname,
} from './admin-routing.ts';

test('admin paths map to the correct internal tab', () => {
  assert.equal(viewFromAdminPathname('/admin/todo'), 'queue');
  assert.equal(viewFromAdminPathname('/admin/content'), 'content');
  assert.equal(viewFromAdminPathname('/admin/users'), 'people');
  assert.equal(viewFromAdminPathname('/admin/system'), 'system');
});

test('admin root and unknown paths fall back to todo', () => {
  assert.equal(viewFromAdminPathname('/admin'), 'queue');
  assert.equal(viewFromAdminPathname('/admin/not-a-tab'), 'queue');
});

test('admin tab identity is encoded in the path, not query', () => {
  assert.equal(buildAdminUrl('queue'), '/admin/todo');
  assert.equal(buildAdminUrl('content'), '/admin/content');
  assert.equal(buildAdminUrl('people'), '/admin/users');
  assert.equal(buildAdminUrl('system'), '/admin/system');
  assert.equal(
    buildAdminUrl('content', new URLSearchParams({ q: '夜', status: 'public' })),
    '/admin/content?q=%E5%A4%9C&status=public',
  );
});

test('system-config deep links resolve to the 系统 tab, not 待办', () => {
  assert.deepEqual(adminLocationFromPathname('/admin/translation'), {
    view: 'system',
    section: 'translation',
  });
  assert.deepEqual(adminLocationFromPathname('/admin/lyrics-providers'), {
    view: 'system',
    section: 'lyrics-providers',
  });
});

test('legacy and misspelled system-config slugs keep working', () => {
  assert.equal(adminLocationFromPathname('/admin/lyrics-provider').section, 'lyrics-providers');
  assert.equal(adminLocationFromPathname('/admin/lyrics-sources').section, 'lyrics-providers');
  assert.equal(adminLocationFromPathname('/Admin/Translation').section, 'translation');
  assert.equal(adminLocationFromPathname('/admin/TRANSLATION').section, 'translation');
});

test('surrounding slashes and trailing segments do not change the target', () => {
  assert.deepEqual(adminLocationFromPathname('/admin/translation/'), {
    view: 'system',
    section: 'translation',
  });
  assert.deepEqual(adminLocationFromPathname('/admin/lyrics-providers/extra'), {
    view: 'system',
    section: 'lyrics-providers',
  });
});

test('ordinary tabs carry no section', () => {
  assert.deepEqual(adminLocationFromPathname('/admin/system'), { view: 'system', section: null });
  assert.deepEqual(adminLocationFromPathname('/admin/todo'), { view: 'queue', section: null });
  assert.deepEqual(adminLocationFromPathname('/admin/unknown'), { view: 'queue', section: null });
});

test('a malformed escape falls back instead of throwing', () => {
  assert.deepEqual(adminLocationFromPathname('/admin/%E0%A4%A'), {
    view: 'queue',
    section: null,
  });
});

test('system sections keep their own canonical path', () => {
  assert.equal(
    buildAdminUrl('system', new URLSearchParams(), 'translation'),
    '/admin/translation',
  );
  assert.equal(
    buildAdminUrl('system', new URLSearchParams(), 'lyrics-providers'),
    '/admin/lyrics-providers',
  );
  // A section only affects the 系统 tab; other tabs keep their slug.
  assert.equal(buildAdminUrl('content', new URLSearchParams(), 'translation'), '/admin/content');
});

test('every system section has a scroll target', () => {
  assert.ok(ADMIN_SYSTEM_SECTION_TARGET.translation);
  assert.ok(ADMIN_SYSTEM_SECTION_TARGET['lyrics-providers']);
  assert.notEqual(
    ADMIN_SYSTEM_SECTION_TARGET.translation,
    ADMIN_SYSTEM_SECTION_TARGET['lyrics-providers'],
  );
});
