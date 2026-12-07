/* eslint-disable react-hooks/set-state-in-effect */

'use client';

import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useRouter, useParams } from 'next/navigation';
import Link from 'next/link';
import { AlertTriangle, ArrowLeft, RefreshCw, RotateCcw, Sparkles } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import Toast from '@/components/Toast';
import ConfirmDialog from '@/components/ConfirmDialog';
import GlossaryPanel from '@/components/song/GlossaryPanel';
import SpotifyLoginButton from '@/components/SpotifyLoginButton';
import { useAuthSession } from '@/lib/auth-session';
import { useCoverTheme } from '@/hooks/useCoverPalette';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { parseTranslationCache } from '@/lib/translation/parse';
import { computeLineEdits, countAdoptedLines, reconcileDraft } from '@/lib/translation-line-edits';
import { translationLineInputId, translationLineLabel, translationSourceLineId } from '@/lib/translation-line-a11y';
import { mergeTranslatedSlice, shouldConfirmRetranslate } from '@/lib/translation-draft';
import { isImeComposing } from '@/lib/ime';
import { computeCoverage } from '@/lib/translation-progress';
import { TRANSLATION_ERROR_KEYS } from '@/lib/translation-errors';
import { GLOSSARY_LANG, type GlossaryEntry } from '@/lib/lyrics-glossary';
import type { SongData } from '@/lib/types';
import { usePublishSongFontTags } from '@/lib/song-font-tags';
import { fetchMeSettings } from '@/lib/sync-settings';

interface AuthState {
  authenticated: boolean;
  isAdmin?: boolean;
}

/**
 * Group ascending line indices into contiguous runs so each run maps to one
 * `start`/`count` slice request on the translate endpoint (issue #125).
 */
function groupConsecutiveRuns(indices: number[]): { start: number; length: number }[] {
  const runs: { start: number; length: number }[] = [];
  for (const idx of indices) {
    const last = runs[runs.length - 1];
    if (last && idx === last.start + last.length) last.length += 1;
    else runs.push({ start: idx, length: 1 });
  }
  return runs;
}

/**
 * Shape-check a `glossary` field from a translate response before caching it
 * (issue #405). Only `{ original, translation }` pairs are kept; anything else
 * (an older server, a partially shaped entry) degrades to "no table" so the
 * next request simply falls back to a server-side extraction.
 */
function sessionGlossaryOf(value: unknown): GlossaryEntry[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const entries: GlossaryEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const { original, translation } = item as Partial<GlossaryEntry>;
    if (typeof original !== 'string' || typeof translation !== 'string') return null;
    entries.push({ original, translation });
  }
  return entries;
}

export default function TranslationEditPage() {
  const router = useRouter();
  const params = useParams();
  const { t } = useI18n();
  const id = params?.id as string;

  const [song, setSong] = useState<SongData | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [draft, setDraft] = useState<string[]>([]);
  const [original, setOriginal] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [lastFocusedLine, setLastFocusedLine] = useState<number | null>(null);
  // Line index waiting for the user to confirm overwriting its existing
  // translation (「重新翻译此行」); null while no confirmation is pending.
  const [pendingRetranslate, setPendingRetranslate] = useState<number | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; msg: string } | null>(null);
  // Terminology used to be reachable only from the song editor, so proofreading
  // a mistranslated name meant leaving the page and losing the draft. The same
  // panel lives here behind a collapsed toggle (issue #597).
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const { session } = useAuthSession();
  // The proofreading editor always works on the effective target language's
  // cache (ISSUE #485). `/api/me/settings` resolves user > admin > default.
  const [targetLang, setTargetLang] = useState<string | null>(null);
  // #558: only Chinese output consumes the terminology table. For other target
  // languages the panel is read-only so nobody edits a table that cannot affect
  // the translations they are proofreading.
  const glossaryEditable = (targetLang ?? GLOSSARY_LANG).trim() === GLOSSARY_LANG;
  usePublishSongFontTags(song);
  const coverTheme = useCoverTheme(song?.cover_url);
  const coverColor = coverTheme.palette;
  const inputRefs = useRef<(HTMLTextAreaElement | null)[]>([]);
  // Terminology table this editing session already paid for (issue #405).
  // The first draft request of a song whose glossary is empty runs a
  // whole-song extraction the server must NOT persist (`persist: false`, #251),
  // so without this cache every later slice —「AI 补全缺失行」sends one request
  // per contiguous run,「重新翻译此行」one per click — would re-extract the same
  // table (extra model calls, quota, latency, drifting proper-noun renderings).
  // The server hands the table back on each response; we keep the latest and
  // send it along, and the server reuses it instead of extracting again.
  const sessionGlossaryRef = useRef<GlossaryEntry[] | null>(null);
  const sessionGlossaryLangRef = useRef<string | null>(null);
  const auth: AuthState | null = session === null ? null : {
    authenticated: session.user !== null,
    isAdmin: session.user?.isAdmin === true,
  };

  const showToast = useCallback((type: 'success' | 'error' | 'info', msg: string) => {
    setToast({ type, msg });
    setTimeout(() => setToast(null), 3000);
  }, []);

  /**
   * `onRawSaved` stores the whole language-keyed column so editing one language
   * never wipes the others (issue #605). Separately, an edit must drop the AI
   * session cache — otherwise the next 「AI 补全缺失行」/「重新翻译此行」run
   * keeps feeding the OLD terms back and the correction never takes effect
   * (issue #597).
   */
  const applyGlossaryRaw = useCallback((raw: string | null) => {
    setSong((prev) => prev ? { ...prev, lyrics_glossary: raw } : prev);
  }, []);

  const applyGlossary = useCallback(() => {
    if (glossaryEditable) {
      sessionGlossaryRef.current = null;
      sessionGlossaryLangRef.current = null;
    }
  }, [glossaryEditable]);

  const loadSong = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    let wasNotFound = false;
    try {
      const res = await fetch(`/api/songs/${id}?translation_lang=${encodeURIComponent(targetLang || 'zh-CN')}`);
      if (res.status === 404) {
        wasNotFound = true;
        setLoadError(false);
        throw new Error('not found');
      }
      if (!res.ok) {
        setLoadError(true);
        throw new Error('load failed');
      }
      const data = (await res.json()) as SongData;
      setLoadError(false);
      setSong(data);
      const rawLines = data.lyrics_raw.split('\n');
      // Index-aligned to the current lyric lines; stale non-string slots become
      // '' and extra entries are dropped instead of shifting later lines.
      const aligned = parseTranslationCache(data.lyrics_translation, rawLines.length);
      setOriginal(aligned);
      setDraft(aligned);
    } catch {
      showToast('error', t(wasNotFound ? 'song.notFound' : 'song.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [id, targetLang, showToast, t]);

  useEffect(() => {
    if (targetLang === null) return;
    loadSong();
    // loadSong already depends on targetLang; listing it here as well makes the
    // guard explicit for exhaustive-deps.
  }, [loadSong, targetLang]);

  useEffect(() => {
    let cancelled = false;
    void fetchMeSettings().then((data) => {
      if (!cancelled) setTargetLang(data?.effective_target_lang || 'zh-CN');
    });
    return () => { cancelled = true; };
  }, []);

  const sourceLyrics = song?.lyrics_raw ?? '';
  const rawLines = useMemo(() => sourceLyrics.split('\n'), [sourceLyrics]);
  // Issue #414: both halves of「已填 N / M 行」come from `computeCoverage`, the
  // same NON-EMPTY-source-line measure as `missingLines` below and the server's
  // `coverage.coverable`. Counting blank lines in the denominator made a fully
  // translated song read "43 / 53" forever — blank lines are never translatable.
  const { covered: filledCount, coverable: coverableCount } = useMemo(
    () => computeCoverage(rawLines, draft),
    [rawLines, draft],
  );
  // Indices whose source line is non-empty but the draft translation is blank
  // — the targets for the one-click「AI 补全缺失行」action (issue #125).
  const missingLines = useMemo(
    () => rawLines
      .map((raw, i) => ({ raw, i }))
      .filter(({ raw, i }) => raw.trim() && !(draft[i] ?? '').trim())
      .map(({ i }) => i),
    [rawLines, draft],
  );
  // The lines this session actually changed, diffed against the baseline the
  // editor loaded. Only these travel to the server on save (issue #272) — a
  // whole-snapshot PUT rolled back lines written by another session (AI resume
  // / another tab) while the user was proofreading.
  const changes = useMemo(() => computeLineEdits(draft, original), [draft, original]);
  const isDirty = useMemo(() => changes.length > 0, [changes]);

  // Unified unsaved-changes guard covering in-app <Link> clicks (breadcrumbs,
  // AppShell navigation), browser back/forward, `router.push` and unload. The
  // dialog is rendered at the bottom of this page.
  const { dialog: unsavedDialog, guard: guardNavigate } = useUnsavedChangesGuard({
    confirmHref: `/songs/${id}`,
    dirty: isDirty,
  });
  const handleSave = useCallback(async () => {
    if (!id) return;
    // Recompute at call time: the memo may be one render behind the keystroke
    // that triggered the save.
    const edits = computeLineEdits(draft, original);
    if (edits.length === 0) return;
    // Snapshot both sides so the reconciliation below can tell "this line is
    // exactly what we sent" from "the user typed while the save was in flight".
    const submitted = draft.slice();
    const baseline = original;
    setSaving(true);
    try {
      const res = await fetch(`/api/songs/${id}/translation`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          changes: edits,
          source_lyrics: sourceLyrics,
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (res.status === 401) throw new Error(t('translation.loginRequired'));
        if (res.status === 403) throw new Error(t('translation.forbidden'));
        if (data.error === 'stale_annotation_source') throw new Error(t('translation.staleSource'));
        if (data.error === 'write_contention') throw new Error(t('translation.writeContention'));
        throw new Error(data.error === 'song_not_found' ? t('song.notFound') : t('translation.saveFailed'));
      }
      const data = (await res.json().catch(() => ({}))) as { translations?: string[] };
      // The server's merged cache is authoritative: it contains this save's
      // edits AND whatever another session wrote meanwhile.
      if (Array.isArray(data.translations)) {
        const merged = data.translations;
        const adopted = countAdoptedLines(baseline, edits, merged);
        setOriginal(merged);
        setDraft((prev) => reconcileDraft(prev, submitted, merged));
        if (adopted > 0) {
          // Not a conflict to resolve — the concurrent lines are kept — but the
          // user should know the page just changed under them.
          showToast('info', t('translation.savedWithConcurrent', { count: String(adopted) }));
        } else {
          showToast('success', t('translation.saved'));
        }
      } else {
        setOriginal(submitted);
        showToast('success', t('translation.saved'));
      }
    } catch (e: unknown) {
      showToast('error', e instanceof Error ? e.message : t('translation.saveFailed'));
    } finally {
      setSaving(false);
    }
  }, [id, draft, original, sourceLyrics, showToast, t]);

  const handleCancel = useCallback(() => {
    guardNavigate(`/songs/${id}`);
  }, [guardNavigate, id]);

  /**
   * One non-streaming slice request against /api/songs/[id]/translate.
   * `force: true` disables the server's cache reuse so the requested lines are
   * re-translated even when a previous translation is stored — the draft, not
   * the stored cache, decides what is missing (issue #125).
   * `persist: false` returns the slice without writing it into the stored cache,
   * so the editor's AI fill / re-translate stays inside the draft
   * 「保存/放弃」boundary — the user persists the whole draft via PUT
   * /translation on save (issue #251).
   * `glossary` carries the session's table back (issue #405) so only the FIRST
   * slice of the session can trigger an extraction; the response refreshes the
   * cache for the next one.
   */
  const runAiSlice = useCallback(async (start: number, count: number): Promise<string[]> => {
    // Issue #605: the session cache is only reusable for the SAME target
    // language. Switching languages must not feed one language's terms into
    // another language's prompt (the server also ignores a mismatched table).
    const sessionLang = sessionGlossaryLangRef.current;
    if (sessionLang && targetLang && sessionLang !== targetLang) {
      sessionGlossaryRef.current = null;
      sessionGlossaryLangRef.current = null;
    }
    const res = await fetch(`/api/songs/${id}/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        start,
        count,
        force: true,
        persist: false,
        ...(sessionGlossaryRef.current ? { glossary: sessionGlossaryRef.current } : {}),
      }),
    });
    if (!res.ok) {
      // Surface the same localized error codes as the song page (quota,
      // not-configured, stale source, …) instead of failing silently.
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      const code = data.error ?? 'translation_failed';
      const key = TRANSLATION_ERROR_KEYS[code];
      throw new Error(key ? t(key) : t('song.translationFailed'));
    }
    const data = (await res.json()) as { translations?: string[]; glossary?: unknown; glossary_lang?: string | null };
    // Cache whatever table the run used (extracted now, or the stored one) —
    // the next slice hands it straight back. A run with no terms caches the
    // empty state as null, so nothing useless is sent. Remember the language
    // so a user switching targets cannot cross-contaminate the tables.
    sessionGlossaryRef.current = sessionGlossaryOf(data.glossary);
    sessionGlossaryLangRef.current = data.glossary_lang ?? targetLang ?? null;
    return Array.isArray(data.translations) ? data.translations : [];
  }, [id, t, targetLang]);

  /** One-click「AI 补全缺失行」: translate every blank draft line in place. */
  const handleAiFillMissing = useCallback(async () => {
    if (aiBusy || !id) return;
    if (missingLines.length === 0) {
      showToast('info', t('translation.fillMissingEmpty'));
      return;
    }
    setAiBusy(true);
    let filled = 0;
    try {
      for (const run of groupConsecutiveRuns(missingLines)) {
        const translations = await runAiSlice(run.start, run.length);
        // Count the target lines that actually received a non-empty translation.
        translations.forEach((value) => { if (value.trim()) filled += 1; });
        // Merge only the requested slice back into the draft; other lines the
        // user is typing in are left untouched. The merge is shared with
        //「重新翻译此行」so both AI entry points obey the same protection rules
        // (blank model output never written, lines with content never
        // overwritten here) — see mergeTranslatedSlice (issue #269).
        setDraft((prev) => mergeTranslatedSlice(prev, run.start, translations, { onlyFillBlank: true }));
      }
      showToast('success', t('translation.fillMissingDone', { count: String(filled) }));
    } catch (e: unknown) {
      showToast('error', e instanceof Error ? e.message : t('song.translationFailed'));
    } finally {
      setAiBusy(false);
    }
  }, [aiBusy, id, missingLines, runAiSlice, showToast, t]);

  /**
   * Re-translate one line and merge the result into the draft.
   *
   * A blank model answer never clears the line: mergeTranslatedSlice drops it
   * and we report that the existing translation was kept instead of showing the
   * usual success toast (issue #269).
   */
  const runAiRetranslateLine = useCallback(async (lineIndex: number) => {
    setAiBusy(true);
    try {
      const translations = await runAiSlice(lineIndex, 1);
      const value = translations[0] ?? '';
      if (!value.trim()) {
        showToast('info', t('translation.retranslateLineEmpty'));
        return;
      }
      setDraft((prev) => mergeTranslatedSlice(prev, lineIndex, translations, { onlyFillBlank: false }));
      showToast('success', t('translation.retranslateLineDone'));
    } catch (e: unknown) {
      showToast('error', e instanceof Error ? e.message : t('song.translationFailed'));
    } finally {
      setAiBusy(false);
    }
  }, [runAiSlice, showToast, t]);

  /**
   * 「重新翻译此行」(issue #125). Runs immediately for a still-empty line, and
   * asks first when the line already holds a translation — the result replaces
   * it outright, so an accidental click would silently discard content (issue #269).
   */
  const handleAiRetranslateLine = useCallback((lineIndex: number) => {
    if (aiBusy || !id) return;
    if (lineIndex < 0 || lineIndex >= draft.length) return;
    if (shouldConfirmRetranslate(draft[lineIndex])) {
      setPendingRetranslate(lineIndex);
      return;
    }
    void runAiRetranslateLine(lineIndex);
  }, [aiBusy, id, draft, runAiRetranslateLine]);

  if (loading || auth === null) {
    return (
      <div className="flex items-center justify-center py-32">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-[var(--muted-foreground)]/30 border-t-[var(--muted-foreground)]" />
      </div>
    );
  }

  if (!song) {
    if (loadError) {
      return (
        <div className="flex flex-col items-center justify-center py-32 text-center">
          <RefreshCw className="h-10 w-10 mb-4 text-[var(--muted-foreground)] opacity-20" />
          <p className="text-sm text-[var(--muted-foreground)]">{t('song.loadFailed')}</p>
          <div className="mt-4 flex items-center gap-3">
            <button
              onClick={() => loadSong()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
            >
              <RefreshCw className="h-3.5 w-3.5" /> {t('song.retry')}
            </button>
            <button
              onClick={() => router.push('/')}
              className="inline-flex items-center gap-1 text-xs text-[var(--song-accent-text)] hover:underline"
            >
              <ArrowLeft className="h-3 w-3" /> {t('song.backToList')}
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="flex flex-col items-center justify-center py-32 text-center">
        <p className="text-sm text-[var(--muted-foreground)]">{t('song.notFound')}</p>
        <button
          onClick={() => router.push('/')}
          className="mt-4 inline-flex items-center gap-1 text-xs text-[var(--song-accent-text)] hover:underline"
        >
          <ArrowLeft className="h-3 w-3" /> {t('song.backToList')}
        </button>
      </div>
    );
  }

  if (!auth.authenticated) {
    return (
      <div className="fade-in max-w-2xl">
        <div className="mb-6 flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
          <Link href="/" className="hover:text-[var(--foreground)] transition-colors">{t('common.list')}</Link>
          <span className="opacity-40">/</span>
          <Link href={`/songs/${id}`} className="hover:text-[var(--foreground)] transition-colors truncate max-w-[180px]">{song.title}</Link>
          <span className="opacity-40">/</span>
          <span className="text-[var(--foreground)]">{t('translation.editBreadcrumb')}</span>
        </div>
        <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-6 text-center">
          <p className="text-sm text-[var(--muted-foreground)]">{t('translation.loginRequired')}</p>
          <SpotifyLoginButton
            className="song-editor-primary-button mt-4 inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-sm font-medium transition-opacity hover:opacity-90"
          >
            {t('song.spotify')}
          </SpotifyLoginButton>
        </div>
      </div>
    );
  }

  // Server-authoritative edit right (`permissions.can_edit`) already accounts
  // for the admin exception. An authenticated non-editor must not reach the form.
  const canEdit = song.permissions?.can_edit === true;
  if (!canEdit) {
    return (
      <div className="fade-in max-w-2xl">
        <div className="mb-6 flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
          <Link href="/" className="hover:text-[var(--foreground)] transition-colors">{t('common.list')}</Link>
          <span className="opacity-40">/</span>
          <Link href={`/songs/${id}`} className="hover:text-[var(--foreground)] transition-colors truncate max-w-[180px]">{song.title}</Link>
          <span className="opacity-40">/</span>
          <span className="text-[var(--foreground)]">{t('translation.editBreadcrumb')}</span>
        </div>
        <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-6 text-center">
          <AlertTriangle className="mx-auto mb-3 h-8 w-8 text-[var(--warning)]" />
          <p className="text-sm text-[var(--muted-foreground)]">{t('translation.forbidden')}</p>
          <div className="mt-4 flex items-center justify-center gap-3">
            <SpotifyLoginButton
              className="song-editor-primary-button inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-sm font-medium transition-opacity hover:opacity-90"
            >
              {t('song.spotify')}
            </SpotifyLoginButton>
            <Link href={`/songs/${id}`} className="inline-flex items-center gap-1 text-xs text-[var(--song-accent-text)] hover:underline">
              <ArrowLeft className="h-3 w-3" /> {t('song.backToList')}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const songThemeStyle = coverTheme.style;

  return (
    <div className={`song-view song-editor-page fade-in max-w-3xl${coverColor ? ' song-view--accented' : ''}`} style={songThemeStyle}>
      {/* Breadcrumb */}
      <div className="mb-6 flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
        <Link href="/" className="hover:text-[var(--foreground)] transition-colors">{t('common.list')}</Link>
        <span className="opacity-40">/</span>
        <Link href={`/songs/${id}`} className="hover:text-[var(--foreground)] transition-colors truncate max-w-[140px] sm:max-w-[180px]">
          {song.title}
        </Link>
        <span className="opacity-40">/</span>
        <span className="text-[var(--foreground)]">{t('translation.editBreadcrumb')}</span>
      </div>

      <div className="sticky top-11 z-40 -mx-4 mb-6 flex flex-col gap-3 border-b border-[var(--border)] bg-[var(--background)]/95 px-4 py-3 backdrop-blur-sm sm:-mx-6 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">{t('translation.title')}</h1>
          <p className="text-xs text-[var(--muted-foreground)]">{t('translation.lineSummary', { count: String(filledCount), total: String(coverableCount) })}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {missingLines.length > 0 && (
            <button
              onClick={() => void handleAiFillMissing()}
              disabled={aiBusy}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--accent)] px-3 py-2 text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors disabled:opacity-50"
            >
              {aiBusy ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" /> : <Sparkles className="h-3.5 w-3.5" />}
              {aiBusy ? t('common.loading') : t('translation.fillMissing', { count: String(missingLines.length) })}
            </button>
          )}
          {lastFocusedLine !== null && (
            <button
              onClick={() => void handleAiRetranslateLine(lastFocusedLine)}
              disabled={aiBusy}
              onMouseDown={(e) => e.preventDefault()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--accent)] px-3 py-2 text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t('translation.retranslateLine')}
            </button>
          )}
          <button
            onClick={handleSave}
            disabled={saving || !isDirty || aiBusy}
            className="song-editor-primary-button inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-sm font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {saving ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" /> : null}
            {saving ? t('common.loading') : t('common.save')}
          </button>
          <button
            onClick={handleCancel}
            className="rounded-md px-4 py-2 text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
          >
            {t('common.cancel')}
          </button>
        </div>
      </div>

      {/* Terminology — the same panel as the song editor, scoped to the target
          language being proofread (issue #597). Collapsed by default: this page
          already carries a lot of controls. */}
      <section className="mb-6">
        <button
          type="button"
          onClick={() => setGlossaryOpen((open) => !open)}
          aria-expanded={glossaryOpen}
          aria-controls="translation-glossary-panel"
          className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]"
        >
          {glossaryOpen ? '▾' : '▸'}
          {t('translation.glossaryToggle')}
        </button>
        {glossaryOpen && (
          <div id="translation-glossary-panel" className="mt-2">
            <p className="mb-2 px-3 text-[11px] text-[var(--muted-foreground)]">
              {t(glossaryEditable ? 'translation.glossaryProofreadHint' : 'translation.glossaryNonChineseHint')}
            </p>
            <GlossaryPanel
              songId={id}
              value={song.lyrics_glossary}
              lang={targetLang ?? undefined}
              editable={song.permissions?.can_edit === true && glossaryEditable}
              onSaved={applyGlossary}
              onRawSaved={applyGlossaryRaw}
              onNotify={showToast}
            />
          </div>
        )}
      </section>

      {/* Column headers */}
      <div className="mb-2 hidden grid-cols-[1fr_1.2fr] gap-3 px-3 text-[11px] font-medium uppercase tracking-wide text-[var(--muted-foreground)] sm:grid">
        <span>{t('translation.sourceColumn')}</span>
        <span>{t('translation.translatedColumn')}</span>
      </div>

      <p className="mb-2 px-3 text-[11px] text-[var(--muted-foreground)]">
        {t('translation.keyboardHint')}
      </p>

      <div className="space-y-1.5 pb-24">
        {rawLines.map((raw, i) => {
          const isEmptyLine = !raw.trim();
          // Programmatic label pair: the source cell names the input of its own
          // line so screen readers read the original line while editing.
          const sourceLineId = translationSourceLineId(i);
          const lineInputId = translationLineInputId(i);
          return (
            <div key={i} className={`grid gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--card)]/50 p-2.5 sm:grid-cols-[1fr_1.2fr] sm:gap-3 ${isEmptyLine ? 'opacity-50' : ''}`}>
              <div id={sourceLineId} className="min-w-0 break-words text-sm leading-relaxed text-[var(--foreground)]">
                {raw || <span className="text-xs text-[var(--muted-foreground)]">{t('translation.emptyLine')}</span>}
              </div>
              <textarea
                id={lineInputId}
                ref={(el) => { inputRefs.current[i] = el; }}
                rows={1}
                wrap="soft"
                value={draft[i] ?? ''}
                onFocus={() => setLastFocusedLine(i)}
                onChange={(e) => {
                  const next = draft.slice();
                  next[i] = e.target.value;
                  setDraft(next);
                }}
                onKeyDown={(e) => {
                  // 组字期（中日文输入法）的 Enter/Escape 属于输入法本身：Enter 确认候选、
                  // Escape 取消候选，都不是本页的快捷键。这里挡在最前面，保证候选确认
                  // 不会把焦点跳到下一行；组字结束后同一套 Enter / Shift+Enter 跳行照旧。
                  if (isImeComposing(e)) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (e.shiftKey) {
                      // 向上跳转到上一个有内容的行
                      for (let j = i - 1; j >= 0; j -= 1) {
                        if (rawLines[j].trim()) {
                          inputRefs.current[j]?.focus();
                          break;
                        }
                      }
                    } else {
                      // 向下跳转（现有行为）
                      for (let j = i + 1; j < rawLines.length; j += 1) {
                        if (rawLines[j].trim()) {
                          inputRefs.current[j]?.focus();
                          break;
                        }
                      }
                    }
                  }
                }}
                disabled={isEmptyLine}
                placeholder={isEmptyLine ? '' : t('translation.inputPlaceholder')}
                className="w-full resize-none rounded-md border border-[var(--border)] bg-[var(--input)] px-2.5 py-1.5 text-sm leading-relaxed outline-none transition-colors focus:border-[var(--primary)] disabled:opacity-50"
                style={{ fieldSizing: 'content', maxHeight: '12rem', overflowY: 'auto' }}
                aria-labelledby={sourceLineId}
                aria-label={translationLineLabel(i, t('translation.translatedColumn'))}
              />
            </div>
          );
        })}
      </div>

      {toast && <Toast type={toast.type} message={toast.msg} />}
      <ConfirmDialog
        open={pendingRetranslate !== null}
        title={t('translation.retranslateConfirmTitle')}
        body={t('translation.retranslateConfirmBody')}
        confirmLabel={t('translation.retranslateLine')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          const lineIndex = pendingRetranslate;
          setPendingRetranslate(null);
          if (lineIndex !== null) void runAiRetranslateLine(lineIndex);
        }}
        onCancel={() => setPendingRetranslate(null)}
      />
      {unsavedDialog}
    </div>
  );
}
