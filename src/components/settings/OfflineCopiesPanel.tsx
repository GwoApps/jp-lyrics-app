'use client';

import { useCallback, useEffect, useState } from 'react';
import { HardDriveDownload, Loader2, Trash2 } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import ConfirmDialog from '@/components/ConfirmDialog';
import Toast from '@/components/Toast';
import {
  clearOfflineCopies, formatOfflineSize, listOfflineCopies, type OfflineCopy,
} from '@/lib/offline-copies';

/** Owns the offline-copy section so the settings form never downloads the catalogue. */
export default function OfflineCopiesPanel() {
  const { t } = useI18n();
  const [copies, setCopies] = useState<OfflineCopy[]>([]);
  const [loading, setLoading] = useState(true);
  const [unsupported, setUnsupported] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const [confirmUrl, setConfirmUrl] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    const result = await listOfflineCopies();
    setCopies(result.copies);
    setUnsupported(result.unsupported);
    setLoading(false);
  }, []);

  useEffect(() => {
    // Cache Storage is browser-only and can only be read after hydration; the
    // state updates happen in the async callback, never in the effect body.
    void Promise.resolve().then(refresh);
  }, [refresh]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const remove = useCallback(async (url?: string) => {
    setBusy(true);
    try {
      const removed = await clearOfflineCopies(url);
      if (removed === 0) throw new Error('no_copy');
      setToast({ type: 'success', msg: t('settings.offlineCleared', { count: String(removed) }) });
      await refresh();
    } catch {
      setToast({ type: 'error', msg: t('settings.offlineClearFailed') });
    } finally {
      setBusy(false);
      setConfirmAll(false);
      setConfirmUrl(null);
    }
  }, [refresh, t]);

  const total = copies.reduce((sum, copy) => sum + copy.bytes, 0);
  const confirmedCopy = copies.find((copy) => copy.url === confirmUrl);

  return (
    <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
      <h2 className="mb-2 text-sm font-semibold">{t('settings.offlineSection')}</h2>
      <p className="mb-3 text-xs text-[var(--muted-foreground)]">{t('settings.offlineHint')}</p>
      {loading ? (
        <p className="text-xs text-[var(--muted-foreground)]">{t('settings.offlineLoading')}</p>
      ) : unsupported ? (
        <p className="text-xs text-[var(--muted-foreground)]">{t('settings.offlineUnavailable')}</p>
      ) : copies.length === 0 ? (
        <p className="text-xs text-[var(--muted-foreground)]">{t('settings.offlineEmpty')}</p>
      ) : (
        <>
          <div className="mb-3 flex items-center justify-between gap-3 text-xs">
            <span className="text-[var(--muted-foreground)]">
              {t('settings.offlineTotal', { count: String(copies.length), size: formatOfflineSize(total) })}
            </span>
            <button
              type="button"
              onClick={() => setConfirmAll(true)}
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] px-2.5 py-1.5 text-[var(--destructive)] transition-colors hover:bg-[var(--destructive)]/10 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t('settings.offlineClearAll')}
            </button>
          </div>
          <ul className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)]">
            {copies.map((copy) => (
              <li key={copy.url} className="flex items-center gap-3 px-3 py-2 text-xs">
                <HardDriveDownload className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate" title={copy.title}>{copy.title}</span>
                <span className="shrink-0 text-[var(--muted-foreground)]">{formatOfflineSize(copy.bytes)}</span>
                <button
                  type="button"
                  onClick={() => setConfirmUrl(copy.url)}
                  disabled={busy}
                  aria-label={t('settings.offlineClearOne', { title: copy.title })}
                  title={t('settings.offlineClearOne', { title: copy.title })}
                  className="shrink-0 rounded p-1 text-[var(--muted-foreground)] transition-colors hover:text-[var(--destructive)] disabled:opacity-50"
                >
                  {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <ConfirmDialog
        open={confirmUrl !== null && !!confirmedCopy}
        title={t('settings.offlineClearOneTitle')}
        body={t('settings.offlineClearOneBody', { title: confirmedCopy?.title ?? '' })}
        confirmLabel={t('settings.offlineClearOne')}
        variant="danger"
        pending={busy}
        onConfirm={() => void remove(confirmUrl ?? undefined)}
        onCancel={() => setConfirmUrl(null)}
      />
      <ConfirmDialog
        open={confirmAll}
        title={t('settings.offlineClearAllTitle')}
        body={t('settings.offlineClearAllBody')}
        confirmLabel={t('settings.offlineClearAll')}
        variant="danger"
        pending={busy}
        onConfirm={() => void remove()}
        onCancel={() => setConfirmAll(false)}
      />
      {toast && <Toast type={toast.type} message={toast.msg} />}
    </section>
  );
}
