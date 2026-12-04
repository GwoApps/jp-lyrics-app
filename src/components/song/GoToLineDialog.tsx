'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { CornerDownRight } from 'lucide-react';
import Dialog from '@/components/ui/dialog';
import { useI18n } from '@/lib/i18n';
import { resolveVisibleLineToSource, type VisibleLineResolution } from '@/lib/shared-line';

/** Jump to a human-facing 1-based lyric line without touching playback. */
export default function GoToLineDialog({ open, lyricsRaw, totalLines, onClose, onJump }: {
  open: boolean;
  lyricsRaw: string | null | undefined;
  totalLines: number;
  onClose: () => void;
  onJump: (sourceLine: number) => void;
}) {
  const { t } = useI18n();
  const inputId = useId();
  const errorId = `${inputId}-error`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState('');
  const [resolution, setResolution] = useState<VisibleLineResolution | null>(null);

  // Radix keeps the last content mounted through the close animation, so a
  // fresh opening must rebuild from scratch. Keying the dialog from the parent
  // does that without setting state inside an effect.
  useEffect(() => {
    if (!open) return;
    // Let Radix finish its open-focus pass before taking over the input.
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const error = resolution && !resolution.ok
    ? resolution.reason === 'noLyrics'
      ? t('song.goToLineNoLyrics')
      : resolution.reason === 'outOfRange'
        ? t('song.goToLineOutOfRange', { max: String(totalLines) })
        : t('song.goToLineInvalid')
    : null;

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const next = resolveVisibleLineToSource(draft, lyricsRaw);
    setResolution(next);
    if (!next.ok) return;
    onJump(next.sourceLine);
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('song.goToLineTitle')}
      initialFocusRef={inputRef}
      className="w-full max-w-sm overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--card)] p-0 shadow-2xl"
    >
      <form onSubmit={submit}>
        <header className="flex items-center gap-3 border-b border-[var(--border)] px-4 py-3">
          <span className="song-accent-surface inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full">
            <CornerDownRight className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold">{t('song.goToLineTitle')}</h2>
            <p className="truncate text-xs text-[var(--muted-foreground)]">
              {t('song.goToLineHint', { total: String(totalLines) })}
            </p>
          </div>
        </header>
        <div className="px-4 pb-4 pt-3 sm:px-5">
          <div className="flex items-center gap-2">
            <input
              ref={inputRef}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={draft}
              onChange={(event) => { setDraft(event.target.value); setResolution(null); }}
              placeholder={t('song.goToLinePlaceholder')}
              id={inputId}
              aria-label={t('song.goToLinePlaceholder')}
              aria-invalid={!!error}
              aria-describedby={errorId}
              className="h-10 min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--input)] px-3 text-sm tabular-nums outline-none focus:border-[var(--song-accent)]"
            />
            <button type="submit" className="song-accent-button inline-flex h-10 shrink-0 items-center gap-1.5 rounded-md px-3 text-xs font-medium">
              {t('song.goToLineAction')}
            </button>
          </div>
          <p id={errorId} role="alert" aria-live="polite" className="mt-2 min-h-4 text-xs text-[var(--destructive)]">{error}</p>
        </div>
      </form>
    </Dialog>
  );
}
