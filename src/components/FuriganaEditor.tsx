'use client';

import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import type { FuriganaLine, FuriganaSegment, ReadingScheme } from '@/lib/types';
import { useI18n } from '@/lib/i18n';
import ConfirmDialog from '@/components/ConfirmDialog';
import { getCantoneseReadingCandidates } from '@/lib/lyrics-reading';
import { getJapaneseReadingContext } from '@/lib/japanese-reading-context';
import { isImeComposing } from '@/lib/ime';
import { sourceLineVisibleNumber } from '@/lib/shared-line';

interface FuriganaEditorProps {
  lines: FuriganaLine[];
  rawLines?: string[];
  onChange: (lines: FuriganaLine[]) => void;
  readingScheme?: ReadingScheme;
  /** Optional source-line index to auto-locate on mount (from `?line=N`). */
  focusLine?: number;
  /**
   * Optional subset of line indexes to render. The single-line dialog passes one
   * index while still holding the complete array, so splitting/merging keeps the
   * whole-song payload intact on save.
   */
  visibleLines?: number[];
  /**
   * Render line cards without their own border/background frame. The single-line
   * dialog already provides the card surface, so the nested frame doubled it.
   */
  embedded?: boolean;
}

type EditTarget = { lineIndex: number; segIndex: number } | null;

const NON_EDITABLE_SEGMENT_RE = /^[\s\p{P}\p{S}\p{N}\p{Script=Latin}]+$/u;
const isNonEditableDisplaySegment = (text: string) => NON_EDITABLE_SEGMENT_RE.test(text);

type EditorDisplayPart =
  | { kind: 'plain'; key: number; text: string }
  | { kind: 'editable'; key: number; segment: FuriganaSegment; segmentIndex: number };

function groupEditorDisplaySegments(segments: FuriganaSegment[]): EditorDisplayPart[] {
  const parts: EditorDisplayPart[] = [];

  segments.forEach((segment, segmentIndex) => {
    if (isNonEditableDisplaySegment(segment.text)) {
      const previous = parts[parts.length - 1];
      if (previous?.kind === 'plain') {
        previous.text += segment.text;
      } else {
        parts.push({ kind: 'plain', key: segmentIndex, text: segment.text });
      }
      return;
    }

    parts.push({ kind: 'editable', key: segmentIndex, segment, segmentIndex });
  });

  return parts;
}

export default function FuriganaEditor({ lines, rawLines, onChange, readingScheme = 'ja-kana', focusLine, visibleLines, embedded = false }: FuriganaEditorProps) {
  const { t } = useI18n();
  const [active, setActive] = useState<EditTarget>(null);
  const [draft, setDraft] = useState('');
  const [readingCandidates, setReadingCandidates] = useState<string[]>([]);
  const [readingCandidatesLoading, setReadingCandidatesLoading] = useState(false);
  const [candidatesError, setCandidatesError] = useState(false);
  const [candidatesRetry, setCandidatesRetry] = useState(0);
  const [confirmApplyAll, setConfirmApplyAll] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);
  const locatedRef = useRef(false);

  useEffect(() => {
    if (active && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [active]);

  const activeSeg = useMemo<FuriganaSegment | null>(() => {
    if (!active) return null;
    return lines[active.lineIndex]?.segments[active.segIndex] ?? null;
  }, [active, lines]);

  const activeText = activeSeg?.text ?? '';
  const hasActiveKanji = /\p{Script=Han}/u.test(activeText);
  const readingContext = useMemo(() => active && activeSeg
    ? getJapaneseReadingContext(lines[active.lineIndex].segments, active.segIndex)
    : { word: '', start: 0 }, [active, activeSeg, lines]);
  const { word: activeWord, start: activeWordStart } = readingContext;

  useEffect(() => {
    if (!hasActiveKanji) return;

    const controller = new AbortController();
    // Only the Japanese (network) path has a real loading state; the Cantonese
    // path is a local synchronous computation, so it never shows a spinner.
    // The loading state is armed by startEdit/splitSegment/mergeNext and the
    // retry handler, then cleared in `.finally()` below — never synchronously
    // in this effect (see react-hooks/set-state-in-effect).
    const isNetworkPath = readingScheme !== 'yue-jyutping';
    const loadCandidates = isNetworkPath
      ? fetch(`/api/furigana/readings?${new URLSearchParams({ text: activeText, word: activeWord, start: String(activeWordStart) })}`, { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error('readings request failed');
          const payload = await response.json() as { candidates?: unknown };
          if (!Array.isArray(payload.candidates) || payload.candidates.some((candidate) => typeof candidate !== 'string')) {
            throw new Error('invalid readings response');
          }
          return payload.candidates as string[];
        })
      : getCantoneseReadingCandidates(activeText);

    void loadCandidates
      .then((candidates) => {
        if (!controller.signal.aborted) {
          setReadingCandidates(candidates);
          setCandidatesError(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setReadingCandidates([]);
          setCandidatesError(true);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setReadingCandidatesLoading(false);
      });

    return () => controller.abort();
  }, [activeText, activeWord, activeWordStart, hasActiveKanji, readingScheme, candidatesRetry]);

  const selectableReadings = useMemo(() => {
    if (!activeSeg || !hasActiveKanji) return [];
    return [...new Set([activeSeg.reading, ...readingCandidates].filter(Boolean))];
  }, [activeSeg, hasActiveKanji, readingCandidates]);

  const updateSegment = useCallback((lineIndex: number, segIndex: number, nextSeg: FuriganaSegment) => {
    const next = lines.map((line, li) =>
      li === lineIndex
        ? { ...line, segments: line.segments.map((seg, si) => (si === segIndex ? nextSeg : seg)) }
        : line
    );
    onChange(next);
  }, [lines, onChange]);

  const updateLineSegments = useCallback((lineIndex: number, segments: FuriganaSegment[]) => {
    const next = lines.map((line, li) => (li === lineIndex ? { ...line, segments } : line));
    onChange(next);
  }, [lines, onChange]);

  const startEdit = useCallback((li: number, si: number) => {
    const segment = lines[li].segments[si];
    setActive({ lineIndex: li, segIndex: si });
    setDraft(segment.reading);
    setReadingCandidates([]);
    setCandidatesError(false);
    setCandidatesRetry((attempt) => attempt + 1);
    setReadingCandidatesLoading(
      readingScheme !== 'yue-jyutping' && /\p{Script=Han}/u.test(segment.text)
    );
  }, [lines, readingScheme]);

  // Auto-locate the `?line=N` deep-link target once lines are ready: scroll the
  // row into view, focus its first editable segment (which also highlights the
  // line via the active ring), then never re-run on subsequent edits.
  useEffect(() => {
    if (locatedRef.current) return;
    if (focusLine === undefined || lines.length === 0) return;
    const li = focusLine;
    if (li < 0 || li >= lines.length) return;
    locatedRef.current = true;
    const row = lineRefs.current[li];
    if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    const firstEditable = lines[li].segments.findIndex((seg) => !isNonEditableDisplaySegment(seg.text));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mount-time auto-focus for `?line=N` deep link
    if (firstEditable >= 0) startEdit(li, firstEditable);
  }, [focusLine, lines, startEdit]);

  const commitReading = useCallback(() => {
    if (!active) return;
    const reading = draft.trim();
    updateSegment(active.lineIndex, active.segIndex, { ...lines[active.lineIndex].segments[active.segIndex], reading });
    setActive(null);
  }, [active, draft, lines, updateSegment]);

  const selectReading = useCallback((reading: string) => {
    if (!active) return;
    updateSegment(active.lineIndex, active.segIndex, {
      ...lines[active.lineIndex].segments[active.segIndex],
      reading,
    });
    setActive(null);
  }, [active, lines, updateSegment]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // 读音本来就要用假名/粤拼输入法打，组字期的 Enter（确认候选）与 Escape（取消候选）
    // 必须留给输入法，否则确认候选会被当成「提交读音」并关闭整条编辑栏。
    if (isImeComposing(e)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      commitReading();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setActive(null);
    }
  };

  const removeReading = useCallback(() => {
    if (!active) return;
    updateSegment(active.lineIndex, active.segIndex, { ...lines[active.lineIndex].segments[active.segIndex], reading: '' });
    setActive(null);
  }, [active, lines, updateSegment]);

  const splitSegment = useCallback(() => {
    if (!active) return;
    const seg = lines[active.lineIndex].segments[active.segIndex];
    if ([...seg.text].length <= 1) return;
    const chars = [...seg.text].map((ch, index) => ({
      ...seg, text: ch, reading: '', joinPrev: index > 0 || seg.joinPrev === true,
    }));
    const line = lines[active.lineIndex];
    const nextSegments = [
      ...line.segments.slice(0, active.segIndex),
      ...chars,
      ...line.segments.slice(active.segIndex + 1),
    ];
    updateLineSegments(active.lineIndex, nextSegments);
    setActive({ lineIndex: active.lineIndex, segIndex: active.segIndex });
    setDraft('');
    setReadingCandidates([]);
    setCandidatesError(false);
    setCandidatesRetry((attempt) => attempt + 1);
    setReadingCandidatesLoading(
      readingScheme !== 'yue-jyutping' && /\p{Script=Han}/u.test(chars[0].text)
    );
  }, [active, lines, updateLineSegments, readingScheme]);

  const mergeNext = useCallback(() => {
    if (!active) return;
    const line = lines[active.lineIndex];
    if (active.segIndex >= line.segments.length - 1) return;
    const current = line.segments[active.segIndex];
    const next = line.segments[active.segIndex + 1];
    if (isNonEditableDisplaySegment(next.text)) return;
    const merged: FuriganaSegment = {
      ...current,
      text: current.text + next.text,
      reading: current.reading && next.reading
        ? current.reading + next.reading
        : current.reading || next.reading,
    };
    const nextSegments = [
      ...line.segments.slice(0, active.segIndex),
      merged,
      ...line.segments.slice(active.segIndex + 2),
    ];
    updateLineSegments(active.lineIndex, nextSegments);
    setActive({ lineIndex: active.lineIndex, segIndex: active.segIndex });
    setDraft(merged.reading);
    setReadingCandidates([]);
    setCandidatesError(false);
    setCandidatesRetry((attempt) => attempt + 1);
    setReadingCandidatesLoading(
      readingScheme !== 'yue-jyutping' && /\p{Script=Han}/u.test(merged.text)
    );
  }, [active, lines, updateLineSegments, readingScheme]);

  // Batch-apply guard: spreading one reading across every identical kanji
  // segment is dangerous because the same kanji may read differently in
  // different contexts (e.g. 「生」 in 人生 / 生まれる / 生きる). We keep the
  // default scope tight to the current line (where context is consistent),
  // and gate whole-song application behind an explicit confirmation that
  // warns about multi-reading kanji and shows how many segments will be
  // rewritten. See issue #245.
  const { lineWordCount, otherLineWordCount } = useMemo(() => {
    if (!activeSeg || !active) return { lineWordCount: 0, otherLineWordCount: 0 };
    const currentReading = draft.trim();
    let lineCount = 0;
    let otherCount = 0;
    lines.forEach((lineData, li) => {
      lineData.segments.forEach((seg, si) => {
        if (seg.text !== activeSeg.text) return;
        if (seg.reading === currentReading) return;
        if (li === active.lineIndex && si === active.segIndex) return;
        if (li === active.lineIndex) lineCount += 1;
        else otherCount += 1;
      });
    });
    return { lineWordCount: lineCount, otherLineWordCount: otherCount };
  }, [active, activeSeg, draft, lines]);

  const reading = draft.trim();

  // Apply the edited reading to every identical segment *within the current
  // line only* — the safe default. Cross-line context may differ, so this is
  // deliberately scoped to the line being edited (issue #245 recommendation 3).
  const applyLine = useCallback(() => {
    if (!active || !activeSeg || !reading) return;
    const li = active.lineIndex;
    const next = lines.map((line, index) =>
      index === li
        ? { ...line, segments: line.segments.map((seg) =>
            seg.text === activeSeg.text && seg.reading !== reading ? { ...seg, reading } : seg
          ) }
        : line
    );
    onChange(next);
    setActive(null);
  }, [active, activeSeg, reading, lines, onChange]);

  // Apply the edited reading to every identical segment across the whole song.
  // Reached only through the confirmation dialog below (recommendation 2).
  const applyAll = useCallback(() => {
    if (!active || !activeSeg || !reading) return;
    const next = lines.map((line) => ({
      ...line,
      segments: line.segments.map((seg) =>
        seg.text === activeSeg.text && seg.reading !== reading ? { ...seg, reading } : seg
      ),
    }));
    onChange(next);
    setActive(null);
  }, [active, activeSeg, reading, lines, onChange]);

  const hasAnyReading = lines.some((line) => line.segments.some((seg) => seg.reading));
  const lineNumbers = useMemo(
    () => lines.map((_, li) => sourceLineVisibleNumber(rawLines?.join('\n'), li)),
    [lines, rawLines],
  );

  return (
    <div className="space-y-4">
      {!hasAnyReading && (
        <p className="text-sm text-[var(--muted-foreground)]">{t('furigana.empty')}</p>
      )}
      {lines.map((line, li) => {
        const raw = rawLines?.[li];
        // Whitespace-only source rows still need a segment for exact-source
        // validation, but should not become editable blank cards.
        if (line.segments.length === 0 || (raw !== undefined && !raw.trim())) return null;
        if (visibleLines && !visibleLines.includes(li)) return null;

        const isActiveLine = active?.lineIndex === li;
        return (
          <div
            key={li}
            ref={(el) => { lineRefs.current[li] = el; }}
            className={`${
              embedded
                ? 'rounded-lg p-0'
                : 'rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 sm:p-4'
            } transition-colors ${
              // In the single-line dialog this card is the only line, so the
              // active-line ring/frame would just read as a second border.
              isActiveLine && !embedded ? 'ring-1 ring-[var(--song-accent)]/30' : ''
            }`}
          >
            <div className="mb-2 flex items-center justify-between gap-3">
              <span className="shrink-0 text-[10px] font-medium uppercase tracking-wider text-[var(--muted-foreground)]">
                {t('furigana.line', { n: String(lineNumbers[li] ?? li + 1) })}
              </span>
              {raw !== undefined && (
                <span className="truncate text-xs text-[var(--muted-foreground)]/70">{raw}</span>
              )}
            </div>

            <div className="flex flex-wrap items-baseline gap-2">
              {groupEditorDisplaySegments(line.segments).map((part) => {
                if (part.kind === 'plain') {
                  return (
                    <span
                      key={part.key}
                      className="whitespace-pre-wrap text-sm leading-7 text-[var(--muted-foreground)]"
                    >
                      {part.text}
                    </span>
                  );
                }

                const { segment: seg, segmentIndex: si } = part;
                const isActive = isActiveLine && active?.segIndex === si;

                return (
                  <button
                    key={part.key}
                    type="button"
                    onClick={() => startEdit(li, si)}
                    className={`rounded-md border px-2 py-1 text-left text-sm transition-all ${
                      isActive
                        ? 'song-editor-token--active'
                        : seg.reading
                          ? 'song-editor-token--reading text-[var(--foreground)]'
                          : 'border-transparent bg-[var(--accent)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    }`}
                  >
                    <span className="block">{seg.text}</span>
                    {seg.reading ? (
                      <span className="song-editor-reading block text-[10px] leading-normal">{seg.reading}</span>
                    ) : (
                      <span aria-hidden="true" className="block select-none text-[10px] leading-normal text-transparent">
                        &nbsp;
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {isActiveLine && activeSeg && (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--muted)] p-2 sm:p-3">
                <span className="text-xs text-[var(--muted-foreground)]">{activeSeg.text}</span>
                {hasActiveKanji && (
                  <div className="flex w-full flex-wrap items-center gap-1.5">
                    <span className="mr-1 text-[11px] text-[var(--muted-foreground)]">{t('furigana.suggestions')}</span>
                    {readingCandidatesLoading ? (
                      <span className="text-[11px] text-[var(--muted-foreground)]">{t('furigana.suggestionsLoading')}</span>
                    ) : candidatesError ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-[var(--destructive)]">{t('furigana.suggestionsError')}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setReadingCandidatesLoading(readingScheme !== 'yue-jyutping');
                            setCandidatesError(false);
                            setCandidatesRetry((n) => n + 1);
                          }}
                          className="rounded-md border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[11px] text-[var(--foreground)] hover:border-[var(--song-accent)]/40 hover:bg-[var(--accent)] transition-colors"
                        >
                          {t('furigana.retry')}
                        </button>
                      </div>
                    ) : selectableReadings.map((reading) => (
                      <button
                        key={reading}
                        type="button"
                        onClick={() => selectReading(reading)}
                        className={`rounded-md border px-2 py-1 text-xs font-medium transition-colors ${
                          reading === activeSeg.reading
                            ? 'song-editor-choice--active'
                            : 'border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:border-[var(--song-accent)]/40 hover:bg-[var(--accent)]'
                        }`}
                      >
                        {reading}
                      </button>
                    ))}
                    {!readingCandidatesLoading && !candidatesError && readingCandidates.length === 0 && (
                      <span className="text-[11px] text-[var(--muted-foreground)]">{t('furigana.suggestionsEmpty')}</span>
                    )}
                    {readingScheme === 'ja-kana' && (
                      <a
                        href="https://www.edrdg.org/edrdg/licence.html"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="w-full text-[10px] text-[var(--muted-foreground)] underline underline-offset-2"
                      >
                        KANJIDIC2 / JMdict · EDRDG · CC BY-SA 4.0
                      </a>
                    )}
                  </div>
                )}
                <span className="text-[11px] text-[var(--muted-foreground)]">{t('furigana.manualReading')}</span>
                <input
                  ref={inputRef}
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder={t(readingScheme === 'yue-jyutping' ? 'furigana.jyutpingPlaceholder' : 'furigana.readingPlaceholder')}
                  className="min-w-[120px] flex-1 rounded-md border border-[var(--border)] bg-[var(--input)] px-2 py-1.5 text-sm outline-none song-editor-input"
                />
                <button
                  type="button"
                  onClick={commitReading}
                  className="song-editor-primary-button rounded-md px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90"
                >
                  {t('common.save')}
                </button>
                <button
                  type="button"
                  onClick={() => setActive(null)}
                  className="rounded-md px-3 py-1.5 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
                >
                  {t('common.cancel')}
                </button>
                {activeSeg.reading && (
                  <button
                    type="button"
                    onClick={removeReading}
                    className="rounded-md px-3 py-1.5 text-xs text-[var(--destructive)] hover:bg-[var(--destructive)]/10 transition-colors"
                  >
                    {t('furigana.remove')}
                  </button>
                )}
                {activeSeg.text.length > 1 && (
                  <button
                    type="button"
                    onClick={splitSegment}
                    className="rounded-md px-3 py-1.5 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors"
                  >
                    {t('furigana.split')}
                  </button>
                )}
                {active.segIndex < lines[active.lineIndex].segments.length - 1 &&
                  !isNonEditableDisplaySegment(lines[active.lineIndex].segments[active.segIndex + 1].text) && (
                  <button
                    type="button"
                    onClick={mergeNext}
                    className="rounded-md px-3 py-1.5 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--accent)] transition-colors"
                  >
                    {t('furigana.merge')}
                  </button>
                )}
                {reading !== '' && lineWordCount > 0 && (
                  <button
                    type="button"
                    onClick={applyLine}
                    className="rounded-md px-3 py-1.5 text-xs font-medium text-[var(--song-accent-text)] bg-[var(--song-accent)]/10 hover:bg-[var(--song-accent)]/20 transition-colors"
                  >
                    {t('furigana.applyToLine', { count: String(lineWordCount) })}
                  </button>
                )}
                {reading !== '' && otherLineWordCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setConfirmApplyAll(true)}
                    className="rounded-md px-3 py-1.5 text-xs font-medium text-[var(--song-accent-text)] bg-[var(--song-accent)]/10 hover:bg-[var(--song-accent)]/20 transition-colors"
                  >
                    {t('furigana.applyAll', { count: String(lineWordCount + otherLineWordCount) })}
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}

      <ConfirmDialog
        open={confirmApplyAll}
        title={t('furigana.applyAllConfirmTitle', { count: String(lineWordCount + otherLineWordCount) })}
        body={t('furigana.applyAllConfirmBody', {
          reading,
          count: String(lineWordCount + otherLineWordCount),
          line: String(lineWordCount),
          others: String(otherLineWordCount),
        })}
        confirmLabel={t('furigana.applyAllConfirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => { setConfirmApplyAll(false); applyAll(); }}
        onCancel={() => setConfirmApplyAll(false)}
      />
    </div>
  );
}
