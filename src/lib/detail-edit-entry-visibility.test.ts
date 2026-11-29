/**
 * Guests must not see editor entry points at all.
 *
 * A disabled row still advertises "there is an editor here you cannot use" and
 * invites clicks that can only 403. Every editor entry in the song detail page
 * therefore has to be *conditional*, not `disabled`.
 *
 * These are source-level invariants (the repo has no React test renderer) and
 * are asserted with `RegExp.test` so a failure prints the rule, not the whole
 * 1763-line page.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const pageSource = read('src/app/songs/[id]/page.tsx');
const toolbarSource = read('src/components/song/ToolbarMenu.tsx');
const lineSource = read('src/components/FuriganaLine.tsx');
const mobileSource = read('src/components/song/MobileMenu.tsx');
const translationHookSource = read('src/hooks/useTranslation.ts');

const mustMatch = (source: string, pattern: RegExp, message: string) => {
  assert.ok(pattern.test(source), message);
};
const mustNotMatch = (source: string, pattern: RegExp, message: string) => {
  assert.ok(!pattern.test(source), message);
};

test('detail page: no editor menu item is rendered as disabled for guests', () => {
  mustNotMatch(pageSource, /disabled:\s*!canEdit/, '编辑项仍以 disabled 形式出现在游客界面');
  mustNotMatch(pageSource, /disabled:\s*data\.syncing\s*\|\|\s*!canEdit/, '同步项仍把权限并进 disabled');
});

test('detail page: the edit menu only renders when it has something to offer', () => {
  mustMatch(pageSource, /\{\(canEdit \|\| data\.debug\) && \(\s*<ToolbarMenu/, '编辑菜单缺少整体条件渲染');
  mustMatch(
    pageSource,
    /\.\.\.\(canEdit \? \[[^]{0,240}?t\('common\.edit'\)/,
    '编辑项没有被 canEdit 包住',
  );
});

test('detail page: delete is owner/admin only and not a disabled row', () => {
  mustMatch(
    pageSource,
    /\.\.\.\(canEdit \? \[[^]{0,240}?t\('common\.delete'\)/,
    '删除项没有被 canEdit 包住',
  );
});

test('detail page: the entity-repair banner is editor-only', () => {
  mustMatch(
    pageSource,
    /\{canEdit && data\.lyricsEntityRepair\.needsRepair && \(/,
    '修复横幅对游客仍可见（点了只会 403）',
  );
});

test('reading menu: translate / re-translate actions are not shown to readers', () => {
  mustMatch(
    toolbarSource,
    /\.\.\.\(data\.hasTranslation \|\| canEdit \? \[/,
    '无译文时游客仍会看到「翻译为…」死行',
  );
  mustMatch(
    toolbarSource,
    /\.\.\.\(canEdit && data\.hasTranslation && !data\.translating \? \[[^]{0,240}?song\.reTranslate/,
    '「重新翻译」没有按 canEdit 隐藏',
  );
  mustNotMatch(toolbarSource, /disabled:\s*data\.translating \|\| \(!canEdit/, '翻译项仍按权限 disabled');
});

test('lyrics line context menu: furigana correction is hidden for readers', () => {
  mustNotMatch(lineSource, /disabled=\{!canCorrectFurigana\}/, '假名校对项仍是 disabled');
  mustMatch(lineSource, /\{canCorrectFurigana && \(/, '假名校对项没有条件渲染');
});

test('mobile menu keeps its own edit submenu guard', () => {
  mustMatch(mobileSource, /\{canEdit && \(/, '移动端编辑子菜单缺少 canEdit 守卫');
});

test('the "translate it now?" toast is not offered to readers', () => {
  // A reader cannot translate; the toast action would only 403.
  mustMatch(
    translationHookSource,
    /song\?\.permissions\?\.can_edit === true/,
    '翻译提示没有按 can_edit 收口（游客会看到只触发 403 的「翻译」按钮）',
  );
});
