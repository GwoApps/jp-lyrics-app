import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(join(here, '..', path), 'utf8');

const adminDict = (locale: string): Record<string, string> => JSON.parse(read(`i18n/${locale}.json`)).admin;
const LOCALES = ['en', 'ja', 'zh-CN', 'zh-TW'];

// Mirrors the derivation in /api/admin/system (ISSUE #630). Kept here as a
// pure function because the route needs request auth + DB and cannot be
// imported in a plain node test.
type Status = 'ok' | 'not-applicable' | 'unavailable';
function statusOf(workersAiEnabled: boolean, ledgerOk: boolean): Status {
  if (!ledgerOk) return 'unavailable';
  if (!workersAiEnabled) return 'not-applicable';
  return 'ok';
}

test('the four AI usage cases map to distinct states', () => {
  assert.equal(statusOf(true, true), 'ok');
  assert.equal(statusOf(false, true), 'not-applicable');
  assert.equal(statusOf(true, false), 'unavailable');
  const route = read('app/api/admin/system/route.ts');
  assert.match(route, /status: !usage\.ok\s*\? 'unavailable'\s*: !workersAiEnabled\s*\? 'not-applicable'\s*: 'ok'/);
});

test('the panel renders the zero-records hint only in the ok state', () => {
  const panel = read('components/admin/AdminSystemPanel.tsx');
  assert.ok(panel.includes("status === 'not-applicable'"));
  assert.ok(panel.includes("status === 'unavailable'"));
  assert.ok(panel.includes("data.ai_usage.used === 0 && data.ai_usage.requests === 0"));
  assert.ok(!panel.includes("status === 'applicable'"), 'no phantom applicable state');
});

test('all locales distinguish scope, period, zero and failure states', () => {
  const keys = [
    'systemAiUsage', 'aiUsageScopeWorkersAi', 'aiUsageScopeHint',
    'aiUsageNotApplicable', 'aiUsageUnavailable', 'aiUsageNoRecords',
    'aiUsageUnit', 'aiUsagePeriod',
  ];
  for (const locale of LOCALES) {
    const admin = adminDict(locale);
    for (const key of keys) {
      assert.ok(admin[key]?.trim(), `${locale}.json admin.${key} is missing`);
      assert.notEqual(admin[key], `admin.${key}`, `${locale}.json admin.${key} leaks the raw key`);
    }
    assert.ok(admin.aiUsagePeriod.includes('{date}'), `${locale}: period must name the UTC day`);
    assert.notEqual(admin.aiUsageUnavailable, admin.aiUsageNoRecords, `${locale}: failure must not read as zero`);
    assert.notEqual(admin.aiUsageNotApplicable, admin.aiUsageNoRecords, `${locale}: external-only must not read as zero`);
  }
});
