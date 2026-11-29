import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const src = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const page = readFileSync(resolve(src, 'app/admin/AdminPageClient.tsx'), 'utf8');
const queueList = readFileSync(resolve(src, 'components/admin/AdminQueueList.tsx'), 'utf8');

test('empty queue renders the no-pending notice once in the list column', () => {
  assert.match(queueList, /t\('admin\.noPending'\)/);
  assert.doesNotMatch(page, /t\('admin\.noPending'\)/);
});
