import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { parseAdminTodoCount } from './admin-todo-count';

const src = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('admin todo count parses only numeric server counts', () => {
  assert.equal(parseAdminTodoCount({ count: 7 }), 7);
  assert.equal(parseAdminTodoCount({ count: 0 }), 0);
  assert.equal(parseAdminTodoCount({ count: '7' }), null);
  assert.equal(parseAdminTodoCount({}), null);
  assert.equal(parseAdminTodoCount(null), null);
});

test('topbar and admin page share the same count event', () => {
  const shell = readFileSync(resolve(src, 'components/AppShell.tsx'), 'utf8');
  const admin = readFileSync(resolve(src, 'app/admin/AdminPageClient.tsx'), 'utf8');
  assert.match(shell, /addEventListener\(ADMIN_TODO_COUNT_EVENT/);
  assert.match(admin, /addEventListener\(ADMIN_TODO_COUNT_EVENT/);
  assert.match(admin, /refreshAdminTodoCount\(\)/);
});
