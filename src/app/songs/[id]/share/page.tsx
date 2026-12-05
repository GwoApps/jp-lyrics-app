/* eslint-disable react-hooks/set-state-in-effect */
'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import QRCode from 'qrcode';
import { AlertCircle, ArrowLeft, ClipboardCopy, Download, Link2, Loader2, Check, Smartphone, Monitor, RefreshCw } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { useAuthSession } from '@/lib/auth-session';
import { useCoverTheme } from '@/hooks/useCoverPalette';
import { drawCard, getLyricLines, type Orientation, type ShareCardFit, type ShareSong } from '@/lib/share-card';
import { resolveTranslationLang, targetLangDisplay } from '@/lib/target-lang';
import { translationLangState } from '@/lib/translation-lang-match';
import { copyToClipboard } from '@/lib/clipboard';
import { buildShareCopyText } from '@/lib/share-card-copy';
import { buildSharedSongUrl } from '@/lib/shared-line';
import { resolveShareSelection } from '@/lib/lyric-range';
import Toast from '@/components/Toast';
import ShareCardPreview from '@/components/share/ShareCardPreview';
import ShareCopyFeedback from '@/components/share/ShareCopyFeedback';
import '@/components/share/share-controls.css';
import { usePublishSongFontTags } from '@/lib/song-font-tags';
import { fetchMeSettings } from '@/lib/sync-settings';

export default function SharePage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t, bcp47: uiLanguage } = useI18n();
  const id = (params?.id as string) || '';
  const lineParam = searchParams?.get('line') ?? null;
  const lineEndParam = searchParams?.get('lineEnd') ?? null;
  const linesParam = searchParams?.get('lines') ?? null;

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [song, setSong] = useState<ShareSong | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // True when the fetch failed for a retryable reason (network/5xx/429) rather
  // than a genuine 404 — the error screen then offers a retry button.
  const [isLoadError, setIsLoadError] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  // Which copy action just succeeded, so each button flashes its own state.
  const [copiedKind, setCopiedKind] = useState<'link' | 'lyrics' | 'lyricsWithTranslation' | null>(null);
  const [toast, setToast] = useState<{ type: 'error'; msg: string } | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [orientation, setOrientation] = useState<Orientation>('landscape');
  const [previewOrientation, setPreviewOrientation] = useState<Orientation>('landscape');
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyRequestRef = useRef(0);
  const [showQrCode, setShowQrCode] = useState(true);
  const [showSourceText, setShowSourceText] = useState(true);
  const [includeTranslation, setIncludeTranslation] = useState(true);
  // Effective target language, so the page can tell the user when the card's
  // translation is in a different language than the one they asked for
  // (issue #281). Best-effort: an anonymous visitor has no settings, and an
  // unknown target simply means "no warning".
  const [targetLang, setTargetLang] = useState<string | null>(null);
  // Issue #285: what actually fit into the last drawn frame, tagged with the
  // selection it was drawn for, so a stale frame never marks the wrong rows.
  const [cardFit, setCardFit] = useState<{ key: string; fit: ShareCardFit } | null>(null);

  // Anonymous visitors have no saved target language; don't hit an endpoint
  // that only returns 401 for them (issue #438).
  const { session } = useAuthSession();
  useEffect(() => {
    if (!session?.user) return;
    let cancelled = false;
    void fetchMeSettings().then((data) => {
      if (!cancelled && data?.effective_target_lang) setTargetLang(data.effective_target_lang);
    });
    return () => { cancelled = true; };
  }, [session?.user]);

  // Issue #463: copied link and QR share one URL, carrying the same source-line
  // deep link that pinned the card so the recipient lands on that line.
  const pageUrl = typeof window !== 'undefined'
    ? buildSharedSongUrl(window.location.origin, id, lineParam)
    : '';
  usePublishSongFontTags(song);
  const coverTheme = useCoverTheme(song?.cover_url);

  const lyricLines = useMemo(() => (song ? getLyricLines(song) : []), [song]);
  // Issue #274: the translation preview must be language-annotated like the
  // detail page, otherwise the browser reads it with the UI language's rules.
  const translationLanguage = resolveTranslationLang(song?.lyrics_translation_lang);

  useEffect(() => {
    if (!id) {
      setError(t('share.error'));
      setLoading(false);
      return;
    }
    fetch(`/api/songs/${id}`)
      .then((res) => {
        if (res.status === 404) {
          setIsLoadError(false);
          throw new Error('not found');
        }
        if (!res.ok) {
          setIsLoadError(true);
          throw new Error('load failed');
        }
        return res.json();
      })
      .then((data: ShareSong) => {
        setIsLoadError(false);
        setSong(data);
      })
      .catch(() => setError(t('share.error')))
      .finally(() => setLoading(false));
  }, [id, t]);

  const retryLoad = () => {
    setError('');
    setLoading(true);
    // Re-trigger the fetch effect by re-running the same request inline.
    fetch(`/api/songs/${id}`)
      .then((res) => {
        if (res.status === 404) {
          setIsLoadError(false);
          throw new Error('not found');
        }
        if (!res.ok) {
          setIsLoadError(true);
          throw new Error('load failed');
        }
        return res.json();
      })
      .then((data: ShareSong) => {
        setIsLoadError(false);
        setSong(data);
      })
      .catch(() => setError(t('share.error')))
      .finally(() => setLoading(false));
  };

  // URL indices refer to source rows; the card's buttons skip blank rows.
  const sourceRowCount = (song?.lyrics_raw || song?.lyrics_synced || '').split('\n').length;
  const initialRows = resolveShareSelection(lyricLines, lineParam, lineEndParam, sourceRowCount, linesParam);
  const sharedLine = initialRows[0] ?? -1;
  const initialRowKey = initialRows.join(',');
  useEffect(() => {
    setSelected(new Set(initialRowKey ? initialRowKey.split(',').map(Number) : []));
  }, [id, initialRowKey, lineParam, lineEndParam, linesParam]);

  useEffect(() => {
    if (!pageUrl) return;
    let cancelled = false;
    QRCode.toDataURL(pageUrl, { width: 360, margin: 2, color: { dark: '#0f172a', light: '#ffffff' } })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => setQrDataUrl(null));
    return () => { cancelled = true; };
  }, [pageUrl]);

  // Identifies the frame's inputs: a fit measured for a different selection or
  // layout must never mark the rows the user is looking at right now.
  const selectionKey = useMemo(
    () => `${[...selected].sort((a, b) => a - b).join(',')}|${orientation}|${includeTranslation}`,
    [selected, orientation, includeTranslation],
  );

  // Issue #285: only trust the fit drawn for the current selection/layout.
  const fit = cardFit?.key === selectionKey ? cardFit.fit : null;
  // Selected rows that the last frame left out (a contiguous window is kept, so
  // this also covers rows before the window when a shared line slid it down).
  const droppedIdx = useMemo(() => {
    if (!fit) return new Set<number>();
    const dropped = new Set(fit.dropped.map((line) => line.index));
    return new Set(lyricLines.flatMap((line, i) => (selected.has(i) && dropped.has(line.index) ? [i] : [])));
  }, [fit, lyricLines, selected]);

  const renderCard = useCallback(async (canvas: HTMLCanvasElement) => {
    if (!song) return;
    const selectedLines = lyricLines.filter((_, i) => selected.has(i));
    // The shared line is pinned inside the selection, so a lyric window that has
    // to slide still contains the line the link asked for (issue #285).
    const pinned = sharedLine >= 0 && selected.has(sharedLine)
      ? [...selected].filter((i) => i < sharedLine).length
      : -1;
    const fit = await drawCard(
      canvas,
      song,
      qrDataUrl || '',
      t('share.scan'),
      t('share.site', { site: window.location.host }),
      selectedLines,
      orientation,
      showQrCode,
      showSourceText,
      includeTranslation,
      // Issue #336: the card's canvas does not inherit CSS, so the UI-owned
      // strings (title, artist, scan hint, site) need the UI language here.
      uiLanguage,
      { pinned },
    );
    // Redraws repeat the same measurement; only publish a real change.
    if (fit) {
      setCardFit((prev) => (prev
        && prev.key === selectionKey
        && prev.fit.rendered === fit.rendered
        && prev.fit.total === fit.total
        && prev.fit.dropped.length === fit.dropped.length
        ? prev
        : { key: selectionKey, fit }));
    }
  }, [song, qrDataUrl, t, uiLanguage, selected, lyricLines, orientation, showQrCode, showSourceText, includeTranslation, selectionKey, sharedLine, setCardFit]);

  const handlePreviewReady = useCallback((value: boolean) => {
    setReady(value);
    if (value) setPreviewOrientation(orientation);
  }, [orientation, setReady, setPreviewOrientation]);

  const toggleLine = (idx: number) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const clearSelection = () => setSelected(new Set());

  const handleDownload = () => {
    const canvas = canvasRef.current;
    if (!canvas || !song) return;
    try {
      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `share-${song.title || id}-${orientation}.png`;
        a.click();
        URL.revokeObjectURL(url);
      }, 'image/png');
    } catch {
      const url = canvas.toDataURL('image/png');
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  // Issue #266: a failed clipboard write must be surfaced instead of silently
  // returning, matching the other copy paths across the app.
  const flashCopied = (kind: 'link' | 'lyrics' | 'lyricsWithTranslation') => {
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    setCopiedKind(kind);
    copiedTimerRef.current = setTimeout(() => {
      copiedTimerRef.current = null;
      setCopiedKind(null);
    }, 1500);
  };

  const copyText = async (text: string, kind: 'link' | 'lyrics' | 'lyricsWithTranslation') => {
    const request = ++copyRequestRef.current;
    const ok = await copyToClipboard(text);
    if (request !== copyRequestRef.current) return;
    if (!ok) {
      setToast({ type: 'error', msg: t('song.copyFailed') });
      return;
    }
    flashCopied(kind);
  };

  useEffect(() => () => {
    copyRequestRef.current += 1;
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
  }, []);

  const handleCopyLink = () => copyText(pageUrl, 'link');

  // Share-page text copies reuse the card's already-parsed lyric lines, so LRC
  // timestamps are always stripped and the translation pairing matches what the
  // card renders (Issue: copy lyrics / lyrics+translation as plain text).
  const handleCopyLyrics = (kind: 'lyrics' | 'lyricsWithTranslation') => {
    void copyText(buildShareCopyText(lyricLines, kind === 'lyricsWithTranslation'), kind);
  };

  // Issue #266: auto-dismiss the copy-failure toast, same lifetime as the
  // shared toast used by the other copy paths.
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(timer);
  }, [toast]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--background)] text-[var(--foreground)]">
        <Loader2 className="h-8 w-8 animate-spin text-[var(--muted-foreground)]" />
      </div>
    );
  }

  if (error || !song) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-[var(--background)] text-[var(--foreground)] px-6">
        <p className="text-[var(--muted-foreground)]">{isLoadError ? t('share.loadError') : (error || t('share.notFound'))}</p>
        <div className="flex items-center gap-3">
          {isLoadError && (
            <button
              onClick={retryLoad}
              className="song-editor-primary-button inline-flex items-center gap-2 rounded-lg px-4 py-2"
            >
              <RefreshCw className="h-4 w-4" />
              {t('share.retry')}
            </button>
          )}
          <button
            onClick={() => router.push('/')}
            className="song-editor-primary-button inline-flex items-center gap-2 rounded-lg px-4 py-2"
          >
            <ArrowLeft className="h-4 w-4" />
            {t('share.back')}
          </button>
        </div>
      </div>
    );
  }

  const hasLyrics = lyricLines.length > 0;
  // Only offer the translation copy when at least one line actually has one.
  const hasTranslation = lyricLines.some((line) => line.translation);
  // Issue #281: the card and the copy buttons use whatever translation is
  // stored, so the page must say so when that is not the current target
  // language — otherwise a shared image silently ships the old language.
  const translationLang = translationLangState(song?.lyrics_translation_lang, targetLang, hasTranslation);

  return (
    <div className={`song-view song-editor-page min-h-screen text-[var(--foreground)]${coverTheme.isThemed ? ' song-view--accented' : ''}`} style={coverTheme.style}>
      <div className="share-page-content mx-auto px-3 py-3 sm:px-4 sm:py-6" data-orientation={previewOrientation}>
        {/* Align navigation and heading scale with the song-detail page. */}
        <div className="mb-3 flex items-center gap-1.5 text-xs text-[var(--muted-foreground)] sm:mb-8">
          <button onClick={() => router.push(`/songs/${id}`)} className="inline-flex items-center gap-1 transition-colors hover:text-[var(--foreground)]">
            <ArrowLeft className="h-3 w-3" />
            <span className="max-w-[200px] truncate sm:max-w-[320px]">{song.title}</span>
          </button>
          <span className="opacity-40">/</span>
          <span className="text-[var(--foreground)]">{t('share.title')}</span>
        </div>

        <div className="mb-3 flex items-center justify-between gap-2 sm:mb-6 sm:gap-3">
          <h1 className="text-base font-semibold tracking-tight sm:text-xl">{t('share.title')}</h1>

          <div className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] p-1">
            <button
              onClick={() => setOrientation('landscape')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                orientation === 'landscape'
                  ? 'song-editor-primary-button'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
              title={t('share.landscape')}
            >
              <Monitor className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t('share.landscape')}</span>
            </button>
            <button
              onClick={() => setOrientation('portrait')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                orientation === 'portrait'
                  ? 'song-editor-primary-button'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
              title={t('share.portrait')}
            >
              <Smartphone className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t('share.portrait')}</span>
            </button>
          </div>
        </div>

        <div className="mb-3 flex flex-wrap items-center gap-2 sm:mb-4">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-xs text-[var(--foreground)] transition-colors hover:bg-[var(--accent)]">
            <input
              type="checkbox"
              checked={showQrCode}
              onChange={(event) => setShowQrCode(event.target.checked)}
              className="h-4 w-4 accent-[var(--song-accent)]"
            />
            {t('share.showQrCode')}
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-xs text-[var(--foreground)] transition-colors hover:bg-[var(--accent)]">
            <input
              type="checkbox"
              checked={showSourceText}
              onChange={(event) => setShowSourceText(event.target.checked)}
              className="h-4 w-4 accent-[var(--song-accent)]"
            />
            {t('share.showSourceText')}
          </label>
          {hasLyrics && (
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-xs text-[var(--foreground)] transition-colors hover:bg-[var(--accent)]">
              <input
                type="checkbox"
                checked={includeTranslation}
                onChange={(event) => setIncludeTranslation(event.target.checked)}
                className="h-4 w-4 accent-[var(--song-accent)]"
              />
              {t('share.includeTranslation')}
            </label>
          )}
        </div>

        {hasTranslation && translationLang.mismatch && (
          <p className="mb-3 flex items-start gap-1.5 text-xs text-[var(--warning)] sm:mb-4">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {t('share.translationLangMismatch', {
                current: targetLangDisplay(translationLang.storedLang),
                target: targetLangDisplay(translationLang.targetLang),
              })}
            </span>
          </p>
        )}

        <ShareCardPreview
          key={id}
          canvasRef={canvasRef}
          draw={renderCard}
          enabled={!showQrCode || !!qrDataUrl}
          onReadyChange={handlePreviewReady}
        />

        <p className="mt-2 text-center text-sm text-[var(--muted-foreground)] sm:mt-4">
          {t('share.hint')}
        </p>

        {fit && fit.dropped.length > 0 && (
          <div className="share-card-fit-warning mt-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-xs text-[var(--warning)] sm:mt-3" role="status">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {t('share.cardTruncated', {
                rendered: fit.rendered,
                total: fit.total,
                orientation: orientation === 'portrait' ? t('share.portrait') : t('share.landscape'),
              })}
            </span>
            {/* Portrait holds the fewest lines, so offer the wider layout right here. */}
            {orientation === 'portrait' && (
              <button
                onClick={() => setOrientation('landscape')}
                className="font-medium underline underline-offset-2 hover:no-underline"
              >
                {t('share.tryLandscape')}
              </button>
            )}
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2 sm:mt-6 sm:gap-3">
          <button
            onClick={handleDownload}
            disabled={!ready}
            className="song-editor-primary-button inline-flex items-center gap-2 rounded-xl px-5 py-2.5 font-medium disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            {t('share.download')}
          </button>
          <button
            onClick={() => void handleCopyLink()}
            className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-5 py-2.5 font-medium text-[var(--foreground)] hover:bg-[var(--muted)]"
          >
            <Link2 className="h-4 w-4" />
            {copiedKind === 'link' ? t('share.copied') : t('share.copyLink')}
          </button>
        </div>

        {hasLyrics && (
          <div className="mt-2 flex flex-wrap items-center justify-center gap-2 sm:mt-3 sm:gap-3">
            <button
              onClick={() => handleCopyLyrics('lyrics')}
              className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-5 py-2.5 font-medium text-[var(--foreground)] hover:bg-[var(--muted)]"
            >
              <ShareCopyFeedback copied={copiedKind === 'lyrics'} label={t('share.copyLyrics')} copiedLabel={t('share.copied')} icon={<ClipboardCopy className="h-4 w-4" />} />
            </button>
            {hasTranslation && (
              <button
                onClick={() => handleCopyLyrics('lyricsWithTranslation')}
                className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-5 py-2.5 font-medium text-[var(--foreground)] hover:bg-[var(--muted)]"
              >
                <ShareCopyFeedback copied={copiedKind === 'lyricsWithTranslation'} label={t('share.copyLyricsWithTranslation')} copiedLabel={t('share.copied')} icon={<ClipboardCopy className="h-4 w-4" />} />
              </button>
            )}
          </div>
        )}

        {hasLyrics && (
          <div className="mt-5 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-3 sm:mt-8 sm:p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-medium text-[var(--muted-foreground)]">
                {t('share.selectLyrics')}
                {selected.size > 0 && (
                  <span className="ml-2 font-normal text-[var(--muted-foreground)]">
                    {t('share.selectedCount', { selected: selected.size })}
                  </span>
                )}
              </h2>
              {selected.size > 0 && (
                <button
                  onClick={clearSelection}
                  className="text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
                >
                  {t('share.clear')}
                </button>
              )}
            </div>
            <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
              {lyricLines.map((line, idx) => {
                // Issue #285: a selected row the last frame could not fit is
                // marked here, so the gap is visible before exporting.
                const isDropped = droppedIdx.has(idx);
                return (
                  <button
                    key={idx}
                    onClick={() => toggleLine(idx)}
                    aria-pressed={selected.has(idx)}
                    data-selected={selected.has(idx)}
                    data-dropped={isDropped || undefined}
                    className={`share-lyric-item flex w-full items-start gap-3 rounded-xl px-3 py-2 text-left ${
                      selected.has(idx)
                        ? 'song-editor-choice--active'
                        : 'bg-[var(--accent)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`share-lyric-item__checkbox mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                        selected.has(idx)
                          ? 'border-[var(--song-accent)] song-editor-primary-button'
                          : 'border-[var(--border)] bg-[var(--background)]'
                      }`}
                    >
                      <Check className="share-lyric-item__check h-3.5 w-3.5" />
                    </span>
                    <span
                      aria-hidden="true"
                      className="share-lyric-item__index mt-0.5 w-6 shrink-0 text-right text-xs tabular-nums text-[var(--muted-foreground)]"
                    >
                      {idx + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 block text-sm">{line.text}</span>
                      {includeTranslation && line.translation && (
                        <span lang={translationLanguage} className="line-clamp-2 mt-0.5 block text-xs text-[var(--muted-foreground)]">{line.translation}</span>
                      )}
                      {isDropped && (
                        <span className="share-lyric-item__dropped-note mt-1 block text-xs text-[var(--warning)]">
                          {t('share.notInCard')}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {!hasLyrics && (
          <p className="mt-5 text-center text-sm text-[var(--muted-foreground)] sm:mt-8">
            {t('share.noLyrics')}
          </p>
        )}
      </div>
      {toast && <Toast type={toast.type} message={toast.msg} />}
    </div>
  );
}
