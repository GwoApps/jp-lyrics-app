/* eslint-disable react-hooks/set-state-in-effect, react-hooks/preserve-manual-memoization */

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity, CheckCircle2, CircleAlert, Clock, Download, FileUp, Loader2, Plug, RotateCcw, ServerCrash, Search, Settings2, X, XCircle,
} from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import Dialog from '@/components/ui/dialog';
import { localeToBCP47 } from './admin-types';
import { formatDbDateTime } from '@/lib/db-time';
import TranslationConfigPanel from './TranslationConfigPanel';
import LyricsProvidersPanel from './LyricsProvidersPanel';
import { ADMIN_SYSTEM_SECTION_TARGET, type AdminSystemSection } from '@/lib/admin-routing';
import { LIBRARY_BACKUP_MAX_BYTES } from '@/lib/library-backup-limits';
import { backupRestoreErrorMsg } from '@/lib/library-restore-error-keys';

const RESTORE_CHANGE_LABEL: Record<string, string> = {
  song_add: 'admin.restoreChange_song_add',
  song_update: 'admin.restoreChange_song_update',
  song_skip: 'admin.restoreChange_song_skip',
  favorite_add: 'admin.restoreChange_favorite_add',
  favorite_skip: 'admin.restoreChange_favorite_skip',
  collection_add: 'admin.restoreChange_collection_add',
  collection_skip: 'admin.restoreChange_collection_skip',
  cover_set: 'admin.restoreChange_cover_set',
  cover_skip: 'admin.restoreChange_cover_skip',
};

/** Export endpoint's known refusals; unknown codes use the generic copy. */
const EXPORT_ERROR_LABEL: Record<string, string> = {
  forbidden: 'admin.systemBackupExportForbidden',
};

const RESTORE_REASON_LABEL: Record<string, string> = {
  not_in_library: 'admin.restoreReason_not_in_library',
  checksum_differs: 'admin.restoreReason_checksum_differs',
  checksum_same: 'admin.restoreReason_checksum_same',
  merge_keep: 'admin.restoreReason_merge_keep',
  included: 'admin.restoreReason_included',
  excluded_by_option: 'admin.restoreReason_excluded_by_option',
  invalid_entry: 'admin.restoreReason_invalid_entry',
};

interface RestorePlan {
  version: number;
  exported_at: string;
  mode: 'merge' | 'replace';
  /** 'omitted' = a lightweight backup with no uploaded cover bytes. */
  coverMode?: 'omitted' | null;
  availableSongs: Array<{ id: string; detail: string }>;
  counts: {
    songs: number; songs_new: number; songs_changed: number; songs_skipped: number; songs_excluded: number;
    favorites: number; collections: number; covers: number;
  };
  changes: Array<{ kind: string; id: string; detail: string; reason: string }>;
  collectionPolicy: 'selected_members_only';
}

interface SystemData {
  translation: {
    provider: string | null;
    model: string | null;
    base_url: string | null;
    source: 'db' | 'env' | 'none';
    has_api_key: boolean;
    api_key_masked: string | null;
  };
  ai_usage: {
    scope: 'workers-ai';
    /** ok = Workers AI enabled and ledger readable (records or zero). */
    status: 'ok' | 'not-applicable' | 'unavailable';
    /** UTC day (YYYY-MM-DD) the counters cover. */
    date: string;
    used: number;
    requests: number;
    limit: number;
  };
  import_jobs: Array<{
    id: string;
    user_email: string;
    status: string;
    total: number;
    processed: number;
    imported: number;
    skipped: number;
    failed: number;
    created_at: string;
    updated_at: string;
  }>;
  recent_activity: Array<{
    id: string;
    actor_user_id: string;
    action: string;
    target_type: string;
    target_id: string;
    reason: string;
    result: string;
    occurred_at: string;
  }>;
}

const IMPORT_STATUS_LABEL: Record<string, string> = {
  pending: 'admin.importPending',
  running: 'admin.importRunning',
  completed: 'admin.importCompleted',
  failed: 'admin.importFailed',
  cancelled: 'admin.importCancelled',
};

/** How long the section highlight stays after a deep link lands on it. */
const SECTION_FLASH_MS = 1200;
/** File picker / drag-drop refuse backups the import endpoint would reject too (ISSUE #665/#702). */
const MAX_BACKUP_FILE_BYTES = LIBRARY_BACKUP_MAX_BYTES;

interface AdminSystemPanelProps {
  /**
   * Bookmarkable entry to focus (ISSUE #609): `/admin/translation` and
   * `/admin/lyrics-providers` scroll to their block, flash it, and open the
   * configuration dialog that block owns.
   */
  openSection?: AdminSystemSection | null;
  /** The section landed on was handled; the caller drops it from the URL. */
  onSectionHandled?: (section: AdminSystemSection) => void;
}

/**
 * Admin "系统" view (ISSUE #82): translation-service health, today's AI
 * budget, running/failed/stuck playlist imports, and the most recent admin
 * activity (from the append-only audit log).
 */
export default function AdminSystemPanel({ openSection = null, onSectionHandled }: AdminSystemPanelProps = {}) {
  const { t, locale } = useI18n();
  const bcp47 = localeToBCP47(locale);
  const [data, setData] = useState<SystemData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [lyricsProvidersOpen, setLyricsProvidersOpen] = useState(false);
  const [backupText, setBackupText] = useState('');
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');
  const [includeFavorites, setIncludeFavorites] = useState(true);
  const [includeCovers, setIncludeCovers] = useState(true);
  const [selectedSongIds, setSelectedSongIds] = useState<string[]>([]);
  const [availableSongs, setAvailableSongs] = useState<Array<{ id: string; detail: string }>>([]);
  const [songFilter, setSongFilter] = useState('');
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreFileBusy, setRestoreFileBusy] = useState(false);
  const [restoreFileDragging, setRestoreFileDragging] = useState(false);
  const [restorePlan, setRestorePlan] = useState<RestorePlan | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const configCloseRef = useRef<HTMLButtonElement>(null);
  const restoreCloseRef = useRef<HTMLButtonElement>(null);
  const backupFileRef = useRef<HTMLInputElement>(null);
  // Section a deep link asked for (ISSUE #609): scrolled to + flashed once.
  const [flashSection, setFlashSection] = useState<AdminSystemSection | null>(null);
  const [exportError, setExportError] = useState('');

  const load = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setError(false);
    }
    try {
      const res = await fetch('/api/admin/system');
      if (!res.ok) throw new Error();
      setData(await res.json());
    } catch {
      if (!silent) setError(true);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Deep link → block: open what the section owns once the panel has data, so
  // the dialog is not torn down by the loading placeholders above.
  useEffect(() => {
    if (!openSection || loading || !data) return;
    if (openSection === 'translation') setConfigOpen(true);
    if (openSection === 'lyrics-providers') setLyricsProvidersOpen(true);
    setFlashSection(openSection);
    document.getElementById(ADMIN_SYSTEM_SECTION_TARGET[openSection])
      ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [openSection, loading, data]);

  useEffect(() => {
    if (!flashSection) return;
    const timer = setTimeout(() => setFlashSection(null), SECTION_FLASH_MS);
    return () => clearTimeout(timer);
  }, [flashSection]);

  const loadBackupFile = useCallback((file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_BACKUP_FILE_BYTES) {
      setRestoreError(t('admin.restoreFileTooLarge'));
      return;
    }
    setRestoreFileBusy(true);
    setRestoreError('');
    const reader = new FileReader();
    reader.onerror = () => {
      setRestoreError(t('admin.restoreFileReadFailed'));
      setRestoreFileBusy(false);
    };
    reader.onload = () => {
      const text = reader.result;
      if (typeof text !== 'string') {
        setRestoreError(t('admin.restoreFileReadFailed'));
      } else {
        setRestoreFile(file);
        setBackupText(text);
        setRestorePlan(null);
        setSongFilter('');
      }
      setRestoreFileBusy(false);
    };
    reader.readAsText(file);
  }, [t]);

  const clearBackupFile = useCallback(() => {
    setRestoreFile(null);
    setBackupText('');
    setRestorePlan(null);
    setAvailableSongs([]);
    setSelectedSongIds([]);
    setSongFilter('');
    setRestoreError('');
  }, []);

  const handleExport = useCallback(async (lightweight: boolean) => {
    setExporting(true);
    setExportError('');
    try {
      const res = await fetch(lightweight ? '/api/admin/export?include_covers=0' : '/api/admin/export');
      if (!res.ok) {
        // The endpoint may name the refusal; never surface its raw body.
        const data = await res.json().catch(() => null);
        const code = typeof data === 'object' && data !== null
          ? (data as { error?: unknown }).error
          : undefined;
        setExportError(t(EXPORT_ERROR_LABEL[typeof code === 'string' ? code : ''] ?? 'admin.systemBackupExportFailed'));
        return;
      }
      const blob = await res.blob();
      const header = res.headers.get('Content-Disposition');
      const extended = /filename\*\s*=\s*[^']*'[^']*'([^;]+)/i.exec(header ?? '');
      const filename = extended ? decodeURIComponent(extended[1].trim()) : 'lyrics-backup.json';
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
    } catch {
      setExportError(t('admin.systemBackupExportFailed'));
    } finally {
      setExporting(false);
    }
  }, [t]);

  const restoreBody = useCallback((action: 'preview' | 'restore') => ({
    action,
    backup: backupText,
    mode: restoreMode,
    include_favorites: includeFavorites,
    include_covers: includeCovers,
    ...(selectedSongIds.length > 0 ? { song_ids: selectedSongIds } : {}),
  }), [backupText, restoreMode, includeFavorites, includeCovers, selectedSongIds]);

  const handlePreview = useCallback(async () => {
    setRestoreBusy(true);
    setRestoreError('');
    setRestorePlan(null);
    setSongFilter('');
    try {
      const res = await fetch('/api/admin/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(restoreBody('preview')),
      });
      const data = await res.json();
      if (!res.ok) {
        // The endpoint names why it refused (too large, no covers, …); show
        // that instead of a generic "invalid backup" (ISSUE #702).
        setRestoreError(backupRestoreErrorMsg(t, data, 'admin.restoreInvalidBackup'));
        return;
      }
      const plan = data as RestorePlan;
      setRestorePlan(plan);
      setAvailableSongs(plan.availableSongs);
      // A lightweight file has no cover bytes; uncheck so restore can proceed.
      if (plan.coverMode === 'omitted') setIncludeCovers(false);
    } catch {
      setRestoreError(t('admin.restoreInvalidBackup'));
    } finally {
      setRestoreBusy(false);
    }
  }, [restoreBody, t]);

  const handleRestore = useCallback(async () => {
    setRestoreBusy(true);
    setRestoreError('');
    try {
      const res = await fetch('/api/admin/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(restoreBody('restore')),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setRestoreError(backupRestoreErrorMsg(t, data, 'admin.restoreFailed'));
        return;
      }
      setRestoreOpen(false);
      setRestorePlan(null);
      setRestoreFile(null);
      setBackupText('');
      setSongFilter('');
      setSelectedSongIds([]);
      setAvailableSongs([]);
      void load(true);
    } catch {
      setRestoreError(t('admin.restoreFailed'));
    } finally {
      setRestoreBusy(false);
    }
  }, [restoreBody, t, load]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--muted-foreground)]" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center">
        <ServerCrash className="h-8 w-8 mb-3 text-[var(--muted-foreground)] opacity-20" />
        <p className="text-sm text-[var(--muted-foreground)]">{t('admin.systemLoadFailed')}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="mt-3 rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--muted)] transition-colors"
        >
          {t('admin.retry')}
        </button>
      </div>
    );
  }

  const tr = data.translation;
  const sourceLabel = tr.source === 'db'
    ? t('admin.translationSourceDb')
    : tr.source === 'env'
      ? t('admin.translationSourceEnv')
      : t('admin.translationSourceNone');

  const providerLabel = tr.provider === 'workers-ai'
    ? t('admin.translationProviderWorkersAi')
    : tr.provider === 'openai'
      ? t('admin.translationProviderOpenAi')
      : tr.provider === 'anthropic'
        ? 'Anthropic'
        : '—';

  const cardCls = 'rounded-lg border border-[var(--border)] bg-[var(--card)] p-5';
  const sectionCls = (section: AdminSystemSection) =>
    `${cardCls} scroll-mt-4 transition-shadow ${flashSection === section ? 'ring-2 ring-[var(--primary)]/40' : ''}`;

  return (
    <div className="space-y-4">
      {/* Translation service */}
      <section
        id={ADMIN_SYSTEM_SECTION_TARGET.translation}
        className={sectionCls('translation')}
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Plug className="h-4 w-4 text-[var(--primary)]" />
          <h2 className="text-sm font-semibold">{t('admin.systemTranslation')}</h2>
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfigOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] px-2.5 py-1.5 text-xs font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]"
            >
              <Settings2 className="h-3.5 w-3.5" />
              {t('admin.translationEditConfig')}
            </button>
            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
              tr.source === 'none' ? 'bg-[var(--muted-foreground)]/10 text-[var(--muted-foreground)]' : 'bg-[var(--success)]/10 text-[var(--success)]'
            }`}>
              {tr.source === 'none' ? <XCircle className="h-3 w-3" /> : <CheckCircle2 className="h-3 w-3" />}
              {sourceLabel}
            </span>
          </div>
        </div>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div className="flex items-center gap-2">
            <dt className="w-24 shrink-0 text-xs text-[var(--muted-foreground)]">{t('admin.translationProvider')}</dt>
            <dd className="font-mono text-xs">{providerLabel}</dd>
          </div>
          <div className="flex items-center gap-2">
            <dt className="w-24 shrink-0 text-xs text-[var(--muted-foreground)]">{t('admin.translationModel')}</dt>
            <dd className="font-mono text-xs">{tr.model || '—'}</dd>
          </div>
          <div className="flex items-center gap-2 sm:col-span-2">
            <dt className="w-24 shrink-0 text-xs text-[var(--muted-foreground)]">{t('admin.translationBaseUrl')}</dt>
            <dd className="truncate font-mono text-xs">{tr.provider === 'workers-ai' ? t('admin.translationWorkersAiBinding') : (tr.base_url || '—')}</dd>
          </div>
          <div className="flex items-center gap-2">
            <dt className="w-24 shrink-0 text-xs text-[var(--muted-foreground)]">{t('admin.translationApiKey')}</dt>
            <dd className="font-mono text-xs">{tr.has_api_key ? (tr.api_key_masked || '••••') : '—'}</dd>
          </div>
        </dl>
        <p className="mt-3 text-[11px] text-[var(--muted-foreground)]/70">{t('admin.systemTranslationHint')}</p>
      </section>

      {/* Lyrics sources (ISSUE #148 Phase 2) */}
      <div id={ADMIN_SYSTEM_SECTION_TARGET['lyrics-providers']} className={`rounded-lg scroll-mt-4 transition-shadow ${
        flashSection === 'lyrics-providers' ? 'ring-2 ring-[var(--primary)]/40' : ''
      }`}>
        <LyricsProvidersPanel editOpen={lyricsProvidersOpen} onEditOpenChange={setLyricsProvidersOpen} />
      </div>

      {/* AI usage */}
      <section className={cardCls}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Activity className="h-4 w-4 text-[var(--primary)]" />
          <h2 className="text-sm font-semibold">{t('admin.systemAiUsage')}</h2>
          <span className="rounded-full bg-[var(--muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--muted-foreground)]">
            {t('admin.aiUsageScopeWorkersAi')}
          </span>
        </div>
        <p className="mb-3 text-xs text-[var(--muted-foreground)]">{t('admin.aiUsageScopeHint')}</p>
        {data.ai_usage.status === 'not-applicable' ? (
          <div className="flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--muted)]/30 px-3 py-2 text-xs text-[var(--muted-foreground)]">
            <CircleAlert className="h-3.5 w-3.5 shrink-0" />
            <span>{t('admin.aiUsageNotApplicable')}</span>
          </div>
        ) : data.ai_usage.status === 'unavailable' ? (
          <div className="flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--muted)]/30 px-3 py-2 text-xs text-[var(--muted-foreground)]">
            <CircleAlert className="h-3.5 w-3.5 shrink-0 text-[var(--destructive)]" />
            <span>{t('admin.aiUsageUnavailable')}</span>
          </div>
        ) : (
          <div className="space-y-2 text-sm">
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-xs text-[var(--muted-foreground)]">{t('admin.aiUsedToday')}</span>
              <span className="font-mono text-xs">{data.ai_usage.used} / {data.ai_usage.limit}</span>
              <span className="text-[11px] text-[var(--muted-foreground)]">{t('admin.aiUsageUnit')}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-xs text-[var(--muted-foreground)]">{t('admin.aiRequestsToday')}</span>
              <span className="font-mono text-xs">{data.ai_usage.requests}</span>
            </div>
            {data.ai_usage.used === 0 && data.ai_usage.requests === 0 ? (
              <p className="text-xs text-[var(--muted-foreground)]">{t('admin.aiUsageNoRecords')}</p>
            ) : null}
          </div>
        )}
        <p className="mt-3 text-[11px] text-[var(--muted-foreground)]/70">
          {t('admin.aiUsagePeriod', { date: data.ai_usage.date })}
        </p>
      </section>

      {/* Import jobs */}
      <section className={cardCls}>
        <div className="mb-3 flex items-center gap-2">
          <Clock className="h-4 w-4 text-[var(--primary)]" />
          <h2 className="text-sm font-semibold">{t('admin.systemImports')}</h2>
        </div>
        {data.import_jobs.length === 0 ? (
          <p className="text-xs text-[var(--muted-foreground)]">{t('admin.systemNoImports')}</p>
        ) : (
          <ul className="space-y-2">
            {data.import_jobs.map((job) => {
              const failed = job.status === 'failed';
              return (
                <li key={job.id} className="flex flex-col gap-1 rounded-md border border-[var(--border)] bg-[var(--muted)]/30 px-3 py-2">
                  <div className="flex items-center gap-2">
                    {failed
                      ? <CircleAlert className="h-3.5 w-3.5 shrink-0 text-[var(--destructive)]" />
                      : <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />}
                    <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      failed ? 'bg-[var(--destructive)]/10 text-[var(--destructive)]' : 'bg-[var(--muted)] text-[var(--muted-foreground)]'
                    }`}>
                      {t(IMPORT_STATUS_LABEL[job.status] ?? 'admin.importPending')}
                    </span>
                    <span className="ml-auto font-mono text-[10px] text-[var(--muted-foreground)]">
                      {job.processed}/{job.total}
                    </span>
                  </div>
                  <div className="text-[10px] text-[var(--muted-foreground)]/70">
                    {t('home.createdBy')}: {job.user_email} · {formatDbDateTime(job.updated_at, bcp47)}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Full-library JSON backup (ISSUE #471) */}
      <section className={cardCls}>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <Download className="h-4 w-4 text-[var(--primary)]" />
          <h2 className="text-sm font-semibold">{t('admin.systemBackup')}</h2>
        </div>
        <p className="mb-3 text-xs text-[var(--muted-foreground)]">{t('admin.systemBackupHint')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleExport(false)}
            disabled={exporting}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--muted)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {exporting ? t('admin.systemBackupExporting') : t('admin.systemBackupButton')}
          </button>
          <button
            type="button"
            onClick={() => void handleExport(true)}
            disabled={exporting}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--muted)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            {exporting ? t('admin.systemBackupExporting') : t('admin.systemBackupNoCoversButton')}
          </button>
        </div>
        <p className="mt-2 text-[11px] text-[var(--muted-foreground)]/70">
          {t('admin.systemBackupNoCoversHint')}
        </p>
        {exportError && <p role="alert" className="mt-2 text-xs text-[var(--destructive)]">{exportError}</p>}
        <button
          type="button"
          onClick={() => {
            setRestoreOpen(true);
            setRestorePlan(null);
            setRestoreError('');
            setSelectedSongIds([]);
            setAvailableSongs([]);
          }}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--muted)]"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          {t('admin.systemRestoreButton')}
        </button>
      </section>

      {/* Recent admin activity */}
      <section className={cardCls}>
        <div className="mb-3 flex items-center gap-2">
          <Settings2 className="h-4 w-4 text-[var(--primary)]" />
          <h2 className="text-sm font-semibold">{t('admin.systemRecentActivity')}</h2>
        </div>
        {data.recent_activity.length === 0 ? (
          <p className="text-xs text-[var(--muted-foreground)]">{t('admin.systemNoActivity')}</p>
        ) : (
          <ul className="space-y-2">
            {data.recent_activity.map((entry) => (
              <li key={entry.id} className="flex items-center gap-2 text-xs">
                <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                  {formatDbDateTime(entry.occurred_at, bcp47)}
                </span>
                <span className="rounded bg-[var(--muted)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--foreground)]">
                  {entry.action}
                </span>
                <span className="truncate text-[var(--muted-foreground)]">
                  {entry.actor_user_id} → {entry.target_type}:{entry.target_id}
                </span>
                {entry.reason && (
                  <span className="truncate text-[var(--muted-foreground)]/60">“{entry.reason}”</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <Dialog
        open={restoreOpen}
        onClose={() => setRestoreOpen(false)}
        title={t('admin.systemRestoreTitle')}
        initialFocusRef={restoreCloseRef}
        className="flex max-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--background)] shadow-2xl"
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-[var(--border)] px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">{t('admin.systemRestoreTitle')}</h2>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">{t('admin.systemRestoreWarning')}</p>
          </div>
          <button
            ref={restoreCloseRef}
            type="button"
            onClick={() => setRestoreOpen(false)}
            className="ml-auto rounded-md p-2 text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
            aria-label={t('common.close')}
          >
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 sm:p-5">
          <input
            ref={backupFileRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            aria-label={t('admin.restoreFileChoose')}
            onChange={(e) => {
              loadBackupFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <div
            onDragOver={(e) => { e.preventDefault(); setRestoreFileDragging(true); }}
            onDragLeave={() => setRestoreFileDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setRestoreFileDragging(false);
              loadBackupFile(e.dataTransfer.files[0]);
            }}
            className={`rounded-md border border-dashed p-3 text-center transition-colors ${
              restoreFileDragging
                ? 'border-[var(--primary)] bg-[var(--primary)]/10'
                : 'border-[var(--border)] bg-[var(--muted)]/20'
            }`}
          >
            <button
              type="button"
              onClick={() => backupFileRef.current?.click()}
              disabled={restoreFileBusy}
              className="inline-flex items-center gap-2 rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--muted)] disabled:opacity-50"
            >
              {restoreFileBusy
                ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                : <FileUp className="h-3.5 w-3.5" />}
              {t('admin.restoreFileChoose')}
            </button>
            <p className="mt-1 text-[10px] text-[var(--muted-foreground)]">{t('admin.restoreFileDropHint')}</p>
            {restoreFile && (
              <p className="mt-1 truncate text-[11px] text-[var(--foreground)]">
                {restoreFile.name} · {(restoreFile.size / 1024 / 1024).toFixed(1)} MB
                {' '}
                <button type="button" onClick={clearBackupFile}
                  className="text-[var(--muted-foreground)] underline">{t('admin.restoreFileClear')}</button>
              </p>
            )}
          </div>
          <textarea
            value={backupText}
            onChange={(e) => {
              setBackupText(e.target.value);
              setRestoreFile(null);
              setRestorePlan(null);
            }}
            placeholder={t('admin.restoreFilePlaceholder')}
            className="h-28 w-full resize-y rounded-md border border-[var(--border)] bg-[var(--muted)]/30 p-2 font-mono text-xs"
            aria-label={t('admin.restoreFilePlaceholder')}
          />
          <label className="block text-xs">
            {t('admin.restoreMode')}
            <select
              value={restoreMode}
              onChange={(e) => { setRestoreMode(e.target.value as 'merge' | 'replace'); setRestorePlan(null); }}
              className="mt-1 w-full rounded-md border border-[var(--border)] bg-[var(--background)] p-1.5 text-xs"
            >
              <option value="merge">{t('admin.restoreModeMerge')}</option>
              <option value="replace">{t('admin.restoreModeReplace')}</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={includeFavorites}
              onChange={(e) => { setIncludeFavorites(e.target.checked); setRestorePlan(null); }} />
            {t('admin.restoreIncludeFavorites')}
          </label>
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={includeCovers}
              onChange={(e) => { setIncludeCovers(e.target.checked); setRestorePlan(null); }} />
            {t('admin.restoreIncludeCovers')}
          </label>
          {restorePlan?.coverMode === 'omitted' && (
            <p className="rounded-md border border-[var(--border)] bg-[var(--muted)]/30 p-2 text-[11px] text-[var(--muted-foreground)]">
              {t('admin.restoreLightweightBackupWarning')}
            </p>
          )}
          <div className="rounded-md border border-[var(--border)] p-2">
            <p className="mb-1 text-xs font-medium">{t('admin.restoreSelectSongs')}</p>
            {availableSongs.length ? (
              <>
                <label className="mb-1 flex items-center gap-1.5">
                  <Search className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                  <input
                    type="search"
                    value={songFilter}
                    onChange={(e) => setSongFilter(e.target.value)}
                    placeholder={t('admin.restoreSongSearchPlaceholder')}
                    aria-label={t('admin.restoreSongSearchPlaceholder')}
                    className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--background)] px-2 py-1 text-xs"
                  />
                </label>
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {availableSongs.filter((song) => song.detail.toLowerCase().includes(songFilter.trim().toLowerCase())).map((song) => (
                    <label key={song.id} className="flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={selectedSongIds.includes(song.id)}
                        onChange={(e) => {
                          setSelectedSongIds((prev) => e.target.checked
                            ? [...prev, song.id]
                            : prev.filter((id) => id !== song.id));
                          setRestorePlan(null);
                        }}
                      />
                      <span className="truncate">{song.detail}</span>
                    </label>
                  ))}
                </div>
                <div className="mt-1 flex items-center gap-3 text-[10px] text-[var(--muted-foreground)]">
                  <button type="button"
                    onClick={() => {
                      const q = songFilter.trim().toLowerCase();
                      const ids = availableSongs
                        .filter((s) => !q || s.detail.toLowerCase().includes(q))
                        .map((s) => s.id);
                      setSelectedSongIds(ids);
                      setRestorePlan(null);
                    }}
                    className="underline">{t('admin.restoreSelectAll')}</button>
                  <button type="button"
                    onClick={() => { setSelectedSongIds([]); setRestorePlan(null); }}
                    className="underline">{t('admin.restoreSelectNone')}</button>
                </div>
              </>
            ) : (
              <p className="text-[10px] text-[var(--muted-foreground)]">{t('admin.restoreSelectHint')}</p>
            )}
          </div>
          {restoreError && <p className="text-xs text-[var(--destructive)]">{restoreError}</p>}
          {restorePlan && (
            <div className="rounded-md border border-[var(--border)] p-3 text-xs">
              <p className="mb-2 font-medium">{t('admin.restorePreviewTitle')}</p>
              <div className="mb-2 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-md border border-[var(--border)] px-2 py-1.5">
                  <div className="text-sm font-semibold">{restorePlan.counts.songs_new}</div>
                  <div className="text-[10px] text-[var(--muted-foreground)]">{t('admin.restoreCountNew')}</div>
                </div>
                <div className="rounded-md border border-[var(--border)] px-2 py-1.5">
                  <div className="text-sm font-semibold">{restorePlan.counts.songs_changed}</div>
                  <div className="text-[10px] text-[var(--muted-foreground)]">{t('admin.restoreCountChanged')}</div>
                </div>
                <div className="rounded-md border border-[var(--border)] px-2 py-1.5">
                  <div className="text-sm font-semibold">{restorePlan.counts.songs_skipped}</div>
                  <div className="text-[10px] text-[var(--muted-foreground)]">{t('admin.restoreCountSkipped')}</div>
                </div>
              </div>
              <p className="mb-2 text-[10px] text-[var(--muted-foreground)]">
                {t('admin.restoreCountFavorites')} {restorePlan.counts.favorites} · {t('admin.restoreCountCollections')} {restorePlan.counts.collections} · {t('admin.restoreCountCovers')} {restorePlan.counts.covers}
              </p>
              <p className="mb-2 text-[10px] text-[var(--muted-foreground)]">
                {t('admin.restoreCollectionPolicy')}
              </p>
              {restorePlan.counts.songs_excluded > 0 && (
                <p className="mb-2 text-[10px] text-[var(--muted-foreground)]">
                  {t('admin.restoreCountExcluded')} {restorePlan.counts.songs_excluded}
                </p>
              )}
              <ul className="max-h-32 space-y-1 overflow-y-auto text-[var(--muted-foreground)]">
                {restorePlan.changes.slice(0, 50).map((change) => (
                  <li key={`${change.kind}-${change.id}`} className="flex items-baseline gap-1.5">
                    <span className="shrink-0">{t(
                      change.kind === 'collection_add'
                        ? 'admin.restoreChange_collection_add_only_selected'
                        : RESTORE_CHANGE_LABEL[change.kind] ?? 'admin.restoreChange_song_add',
                    )}</span>
                    <span className="truncate">{change.detail}</span>
                    <span className="ml-auto shrink-0 text-[10px] text-[var(--muted-foreground)]">
                      {t(RESTORE_REASON_LABEL[change.reason] ?? 'admin.restoreReason_invalid_entry')}
                    </span>
                  </li>
                ))}
              </ul>
              {restorePlan.changes.length > 50 && (
                <p className="mt-1 text-[10px] text-[var(--muted-foreground)]">
                  +{restorePlan.changes.length - 50}…
                </p>
              )}
            </div>
          )}
        </div>
        <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[var(--border)] px-5 py-3">
          <button type="button" onClick={() => void handlePreview()}
            disabled={restoreBusy || !backupText.trim()}
            className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--muted)] disabled:opacity-50">
            {t('admin.restorePreviewButton')}
          </button>
          <button type="button" onClick={() => void handleRestore()}
            disabled={restoreBusy || !restorePlan}
            className="rounded-md bg-[var(--destructive)] px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50">
            {t('admin.restoreConfirmButton')}
          </button>
        </footer>
      </Dialog>

      <Dialog
        open={configOpen}
        onClose={() => {
          setConfigOpen(false);
          onSectionHandled?.('translation');
        }}
        title={t('admin.translationConfigTitle')}
        initialFocusRef={configCloseRef}
        className="flex max-h-[calc(100dvh-2rem)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--background)] shadow-2xl"
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-[var(--border)] px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">{t('admin.translationConfigTitle')}</h2>
            <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">{t('admin.translationEnvFallback')}</p>
          </div>
          <button
            ref={configCloseRef}
            type="button"
            onClick={() => setConfigOpen(false)}
            className="ml-auto rounded-md p-2 text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
            aria-label={t('common.close')}
          >
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5">
          <TranslationConfigPanel onConfigChange={() => { void load(true); }} />
        </div>
      </Dialog>
    </div>
  );
}
