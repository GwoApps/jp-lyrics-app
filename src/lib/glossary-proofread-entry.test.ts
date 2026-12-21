/**
 * Issue #597: the terminology table must be reachable from the translation
 * proofreading page, not just from the song editor. Source-level invariants
 * keep the collapsible entry, the current target language and the session AI
 * cache invalidation from silently drifting apart.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const proofread = read('src/app/songs/[id]/translation/edit/page.tsx');
const mustMatch = (pattern: RegExp, message: string) => assert.ok(pattern.test(proofread), message);

test('the proofreading page renders the shared glossary panel behind a toggle', () => {
  mustMatch(/import GlossaryPanel from '@\/components\/song\/GlossaryPanel';/, 'GlossaryPanel not imported');
  mustMatch(/aria-expanded=\{glossaryOpen\}/, 'no accessible toggle state');
  mustMatch(/<GlossaryPanel\s+songId=\{id\}/, 'shared panel not rendered');
  mustMatch(/editable=\{song\.permissions\?\.can_edit === true && glossaryEditable\}/, 'panel ignores permissions / language');
});

test('the panel is scoped to the effective target language (#558, #605)', () => {
  mustMatch(/lang\={targetLang \?\? undefined}/, 'current target language not passed to the panel');
  mustMatch(/const glossaryEditable = isGlossaryLang\(targetLang \?\? 'zh-CN'\);/, 'glossary languages other than zh-CN are still treated as read-only');
});

test('a glossary edit invalidates the AI session cache so later slices use the new terms', () => {
  mustMatch(/if \(isGlossaryLang\(targetLang\)\) \{[\s\S]{0,160}sessionGlossaryRef\.current = null;/, 'unsupported-language edit clears the session glossary cache');
  mustMatch(/const applyGlossary = useCallback\(\(\) => \{[\s\S]{0,200}\}, \[targetLang\]\);/, 'cache invalidation is keyed to a stale language gate');
});
