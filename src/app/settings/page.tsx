'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Loader2, LogIn, Save, Check, RotateCcw } from 'lucide-react';
import { useI18n, LOCALE_META, type Locale } from '@/lib/i18n';
import { useAuthSession } from '@/lib/auth-session';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { broadcastPrecachingEnabled } from '@/lib/song-lyrics-precache';
import {
  normalizeTheme, normalizeReadingMode, normalizeBoolean, normalizeFontSize, normalizeLocale,
  normalizePipThemeChoice,
} from '@/lib/settings-utils';
import { PIP_THEME_EVENT } from '@/lib/pip-theme';
import {
  isSyncEnabled,
  resolveSyncSetting,
  syncSettingsToLocalStorage,
  mergeSettingsWithLocal,
  setSyncEnabled,
  fetchMeSettingsResult,
  SYNCABLE_KEYS,
  type SettingsPayload,
} from '@/lib/sync-settings';
import { useTheme } from '@/lib/theme';
import Toast from '@/components/Toast';
import { getPiPCapabilities, type PiPCapabilities } from '@/lib/pip-support';
import { TARGET_LANG_PRESETS, targetLangDisplay } from '@/lib/target-lang';
import OfflineCopiesPanel from '@/components/settings/OfflineCopiesPanel';

type ToastState = { type: 'success' | 'error'; msg: string } | null;

interface SettingsMap {
  theme?: string;
  locale?: string;
  font_size?: string;
  reading_mode?: string;
  romanize_furigana?: string;
  show_translation?: string;
  follow_playing?: string;
  disable_video_pip?: string;
  translation_target_lang?: string;
  pip_theme?: string;
  sync_settings?: string;
  auto_cache_lyrics?: string;
}

const inputClass = 'w-full rounded-md border border-[var(--border)] bg-[var(--input)] px-3 py-2 text-sm outline-none transition-colors focus:border-[var(--primary)]';

/**
 * One setting row: a label/hint on the left, the control on the right.
 *
 * The left column is a real `<label htmlFor>` bound to the control, so every
 * control in the row gets its accessible name from the visible text and a tap
 * anywhere on the text toggles the control (larger touch target on mobile).
 *
 * `controlId` is the id of the control; pass `undefined` when the control
 * already carries its own name (e.g. `aria-label`) or when a natural label
 * target is not appropriate.
 */
function Row({ label, hint, control, controlId }: { label: string; hint?: string; control: React.ReactNode; controlId?: string }) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <label htmlFor={controlId} className="block text-sm">
          {label}
        </label>
        {hint && <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">{hint}</p>}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}

export default function SettingsPage() {
  const { t, locale, setLocale } = useI18n();
  const { setTheme } = useTheme();
  const { session } = useAuthSession();
  const [settings, setSettings] = useState<SettingsMap>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [localePending, setLocalePending] = useState(false);
  const [toast, setToast] = useState<ToastState>(null);
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  useEffect(() => { dirtyRef.current = dirty; }, [dirty]);
  // Only fields actually touched this session are uploaded when the remote
  // payload was never read — a full map would overwrite unknown server values.
  const [touchedKeys, setTouchedKeys] = useState<Set<keyof SettingsMap>>(new Set());
  const [syncEnabled, setSyncEnabledState] = useState<boolean>(() => isSyncEnabled());
  const [pipCapabilities, setPiPCapabilities] = useState<PiPCapabilities | null>(null);
  // Distinct from a confirmed logout: a 5xx / timeout / offline read leaves
  // this set while the page keeps showing local preferences (issue #625).
  const [remoteError, setRemoteError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  // Stable ids linking each Row's visible label to its control. Rendering the
  // controls through ids (instead of aria-label) means the label text is also a
  // click target and the name always tracks the visible copy.
  const fieldIds = {
    sync_settings: useId(),
    theme: useId(),
    locale: useId(),
    font_size: useId(),
    reading_mode: useId(),
    romanize_furigana: useId(),
    show_translation: useId(),
    follow_playing: useId(),
    disable_video_pip: useId(),
    translation_target_lang: useId(),
    pip_theme: useId(),
    auto_cache_lyrics: useId(),
  } satisfies Record<keyof SettingsMap, string>;

  // Unified unsaved-changes guard covering in-app <Link> clicks (top navigation),
  // browser back/forward, `router.push` and tab close/refresh, matching the
  // translation and timeline editors. The dialog is rendered at the bottom.
  const { dialog: unsavedDialog, guard: guardNavigate } = useUnsavedChangesGuard({
    confirmHref: '/',
    dirty,
  });

  const user = session?.user ?? null;

  const showToast = useCallback((type: 'success' | 'error', msg: string) => {
    setToast({ type, msg });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    // Read browser-only capability state after hydration.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPiPCapabilities(getPiPCapabilities());
  }, []);

  // Load server-persisted settings once authenticated. When cross-device sync
  // is turned off, skip the fetch entirely so a local-only user is never
  // overwritten by stale server values from another device.
  useEffect(() => {
    if (!user) return;
    if (!syncEnabled) {
      // Preserve whatever is already in localStorage as the current truth and
      // seed the form from it so the page reflects the local-only preferences.
      // This effect intentionally synchronizes the form with an external store
      // when the persisted master switch changes after saving.
      const merged = mergeSettingsWithLocal({}, (lsKey) => localStorage.getItem(lsKey)) as SettingsMap;
      // No fetch happens here, but the form must still show the local master
      // switch instead of treating a missing sync_settings key as off.
      merged.sync_settings = resolveSyncSetting({});
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSettings(merged);
      setRemoteError(false);
      setLoading(false);
      return;
    }
    // Retry must not discard unsaved edits: keep the form as-is until a fresh
    // payload arrives, and only then re-union it with localStorage.
    void fetchMeSettingsResult()
      .then((outcome) => {
        if (!outcome.ok) {
          // A confirmed 401 is the session's job to surface; a transient
          // failure must not look like a logout. Seed the form from local
          // preferences so the reader still sees their own values.
          setRemoteError(outcome.reason === 'unavailable');
          const local = mergeSettingsWithLocal({}, (lsKey) => localStorage.getItem(lsKey)) as SettingsMap;
          local.sync_settings = resolveSyncSetting(local);
          setSettings((prev) => (dirtyRef.current ? prev : local));
          return;
        }
        setRemoteError(false);
        // Union with the browser's current values: a local preference is real
        // state even when the server has never seen it (issue #519). Never
        // copy the server map into localStorage here — the reader may have
        // changed a preference on the song page after the last upload.
        const merged = mergeSettingsWithLocal(
          outcome.data.settings ?? {},
          (lsKey) => localStorage.getItem(lsKey),
        ) as SettingsMap;
        // mergeSettingsWithLocal may copy a local `false`, but when neither
        // side has a value the form must reflect the effective default (on).
        merged.sync_settings = resolveSyncSetting(merged);
        // A retry must not throw away edits made while the read was failing.
        // Local edits win; untouched keys take the freshly loaded value.
        setSettings((prev) => (dirtyRef.current ? { ...merged, ...prev } : merged));
      })
      .finally(() => setLoading(false));
  }, [user, syncEnabled, retryCount]);

  const setField = useCallback((key: keyof SettingsMap, value: string) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
    setTouchedKeys((prev) => new Set(prev).add(key));
    setDirty(true);
  }, []);

  // Live-apply immediate preferences so the page reacts instantly.
  const applyLive = useCallback((key: keyof SettingsMap, value: string) => {
    if (key === 'theme') {
      setTheme(normalizeTheme(value));
    } else if (key === 'auto_cache_lyrics') {
      broadcastPrecachingEnabled(value !== 'false');
    } else if (key === 'pip_theme') {
      // Issue #374: persisted immediately so an already-open PiP window picks
      // the new palette up right away (the event carries the raw choice; 'system'
      // is resolved there against the live main theme).
      try { localStorage.setItem('jplrc-pip-theme', value); } catch {}
      window.dispatchEvent(new CustomEvent(PIP_THEME_EVENT, { detail: value }));
    }
  }, [setTheme]);

  const handleFieldChange = useCallback((key: keyof SettingsMap, value: string) => {
    setField(key, value);
    applyLive(key, value);
  }, [setField, applyLive]);

  const handleLocaleChange = async (value: string) => {
    const next = normalizeLocale(value) as Locale;
    setLocalePending(true);
    try {
      const outcome = await setLocale(next);
      if (outcome === 'applied') setField('locale', next);
      if (outcome === 'unavailable') showToast('error', t('common.languageLoadFailed'));
    } finally {
      setLocalePending(false);
    }
  };

  const handleSave = async () => {
    if (!user || localePending) return;
    setSaving(true);
    try {
      // The sync switch always rides along so it survives a device change. When
      // sync is off, only the switch itself is sent; everything else stays local.
      const syncOn = resolveSyncSetting(settings) === 'true';
      const payload: SettingsPayload = { sync_settings: String(syncOn) };
      if (syncOn) {
        // Normally the form is the local ∪ server union, so sending the whole
        // patch seeds an account that has never saved anything before. When the
        // read failed we never saw the server map: send only the fields the
        // reader actually edited so an unknown remote value is not overwritten.
        for (const key of SYNCABLE_KEYS) {
          if (remoteError && !touchedKeys.has(key as keyof SettingsMap)) continue;
          const value = settings[key as keyof SettingsMap];
          if (key === 'locale' && value !== locale) continue;
          if (value !== undefined) payload[key] = value;
        }
      }
      const res = await fetch('/api/me/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        showToast('error', t('settings.saveFailed'));
        return;
      }
      // Mirror the chosen value into localStorage regardless of server state,
      // so the switch and preferences take effect even on a transient failure.
      setSyncEnabledState(syncOn);
      setSyncEnabled(syncOn);
      const local = syncOn ? { ...payload } : { ...payload, ...settings };
      // Only the i18n provider persists the language that actually rendered.
      delete local.locale;
      syncSettingsToLocalStorage(local);
      // Keep the form on the values the reader is looking at; the server never
      // gets to overwrite a local choice made outside this page.
      setSettings((prev) => ({ ...prev, sync_settings: String(syncOn) }));
      setDirty(false);
      setTouchedKeys(new Set());
      setRemoteError(false);
      showToast('success', t('settings.saved'));
    } catch {
      showToast('error', t('settings.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleSyncToggle = (value: boolean) => {
    setSettings((prev) => ({ ...prev, sync_settings: String(value) }));
    setTouchedKeys((prev) => new Set(prev).add('sync_settings'));
    setDirty(true);
  };

  if (!user) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center">
        <LogIn className="h-10 w-10 mb-4 text-[var(--muted-foreground)] opacity-20" />
        <h1 className="text-lg font-semibold tracking-tight">{t('settings.title')}</h1>
        <p className="mt-2 max-w-xs text-sm text-[var(--muted-foreground)]">{t('settings.loginRequired')}</p>
        <button
          onClick={() => guardNavigate('/')}
          className="mt-5 rounded-md bg-[var(--primary)] px-4 py-2 text-xs font-medium text-[var(--primary-foreground)] transition-opacity hover:opacity-90"
        >
          {t('settings.backToHome')}
        </button>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="space-y-3">
        <div className="h-16 rounded-lg bg-[var(--muted)] animate-pulse" />
        <div className="h-16 rounded-lg bg-[var(--muted)] animate-pulse" />
        <div className="h-16 rounded-lg bg-[var(--muted)] animate-pulse" />
      </div>
    );
  }

  const theme = normalizeTheme(settings.theme);

  const readingMode = normalizeReadingMode(settings.reading_mode);
  const romanizeFurigana = normalizeBoolean(settings.romanize_furigana);
  const showTranslation = normalizeBoolean(settings.show_translation);
  const followPlaying = normalizeBoolean(settings.follow_playing);
  const disableVideoPiP = normalizeBoolean(settings.disable_video_pip);
  const fontSize = normalizeFontSize(settings.font_size);
  const targetLang = settings.translation_target_lang ?? '';
  const pipTheme = normalizePipThemeChoice(settings.pip_theme);
  const syncOn = normalizeBoolean(settings.sync_settings);
  const autoCacheLyrics = settings.auto_cache_lyrics !== 'false';
  const pipStatusLabel = (supported: boolean | undefined) => supported === undefined
    ? t('settings.pipChecking')
    : t(supported ? 'settings.pipSupported' : 'settings.pipUnavailable');

  const renderToggle = (id: string, checked: boolean, onChange: (v: boolean) => void) => (
    <button
      type="button"
      id={id}
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${checked ? 'bg-[var(--primary)]' : 'bg-[var(--border)]'}`}
    >
      <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${checked ? 'translate-x-4' : 'translate-x-0.5'}`} />
    </button>
  );

  return (
    <div className="fade-in mx-auto max-w-xl">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">{t('settings.title')}</h1>
          <p className="mt-1 text-xs text-[var(--muted-foreground)]">{t('settings.subtitle')}</p>
        </div>
        <button
          onClick={() => void handleSave()}
          disabled={!dirty || saving || localePending}
          className="inline-flex items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-2 text-xs font-medium text-[var(--primary-foreground)] transition-opacity hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          <span>{t('settings.save')}</span>
        </button>
      </div>

      {remoteError && (
        <div role="status" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs">
          <p className="text-[var(--foreground)]">{t('settings.syncUnavailable')}</p>
          <button
            type="button"
            onClick={() => setRetryCount((n) => n + 1)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] px-2.5 py-1.5 font-medium transition-colors hover:bg-[var(--muted)] disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {t('settings.syncRetry')}
          </button>
        </div>
      )}

      {/* 同步与账户 */}
      <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
        <h2 className="mb-2 text-sm font-semibold">{t('settings.sectionSync')}</h2>
        <div className="divide-y divide-[var(--border)]">
          <Row
            label={t('settings.syncSettings')}
            hint={syncOn ? t('settings.syncSettingsOn') : t('settings.syncSettingsOff')}
            controlId={fieldIds.sync_settings}
            control={renderToggle(fieldIds.sync_settings, syncOn, handleSyncToggle)}
          />
        </div>
      </section>

      <OfflineCopiesPanel />

      {/* 歌词预缓存开关：默认开启，关闭后停止滚动/悬停的歌词请求，保留直接打开与离线副本。 */}
      <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
        <h2 className="mb-1 text-sm font-semibold">{t('settings.sectionPrecache')}</h2>
        <p className="mb-2 text-xs text-[var(--muted-foreground)]">{t('settings.precacheHint')}</p>
        <div className="divide-y divide-[var(--border)]">
          <Row
            label={t('settings.autoCacheLyrics')}
            hint={autoCacheLyrics ? t('settings.autoCacheLyricsOn') : t('settings.autoCacheLyricsOff')}
            controlId={fieldIds.auto_cache_lyrics}
            control={renderToggle(fieldIds.auto_cache_lyrics, autoCacheLyrics, (v) => handleFieldChange('auto_cache_lyrics', String(v)))}
          />
        </div>
      </section>

      {/* 外观 */}
      <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
        <h2 className="mb-2 text-sm font-semibold">{t('settings.sectionAppearance')}</h2>
        <div className="divide-y divide-[var(--border)]">
          <Row
            label={t('settings.theme')}
            hint={theme === 'dark' ? t('settings.themeDark') : t('settings.themeLight')}
            controlId={fieldIds.theme}
            control={
              <select
                id={fieldIds.theme}
                value={theme}
                onChange={(e) => handleFieldChange('theme', e.target.value)}
                className={inputClass}
                aria-label={t('settings.theme')}
              >
                <option value="dark">{t('settings.themeDark')}</option>
                <option value="light">{t('settings.themeLight')}</option>
              </select>
            }
          />
          <Row
            label={t('settings.locale')}
            hint={t('settings.localeHint')}
            controlId={fieldIds.locale}
            control={
              <select
                id={fieldIds.locale}
                value={locale}
                disabled={localePending}
                onChange={(e) => void handleLocaleChange(e.target.value)}
                className={inputClass}
                aria-label={t('settings.locale')}
              >
                {(Object.keys(LOCALE_META) as Locale[]).map((l) => (
                  <option key={l} value={l}>{LOCALE_META[l].label}</option>
                ))}
              </select>
            }
          />
        </div>
      </section>

      {/* 画中画 */}
      <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
        <h2 className="mb-2 text-sm font-semibold">{t('settings.sectionPipTheme')}</h2>
        <div className="divide-y divide-[var(--border)]">
          <Row
            label={t('settings.pipTheme')}
            hint={t('settings.pipThemeHint')}
            controlId={fieldIds.pip_theme}
            control={
              <select
                id={fieldIds.pip_theme}
                value={pipTheme}
                onChange={(e) => handleFieldChange('pip_theme', e.target.value)}
                className={inputClass}
                aria-label={t('settings.pipTheme')}
              >
                <option value="system">{t('settings.pipThemeSystem')}</option>
                <option value="dark">{t('settings.themeDark')}</option>
                <option value="light">{t('settings.themeLight')}</option>
              </select>
            }
          />
        </div>
      </section>

      {/* 歌词阅读 */}
      <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
        <h2 className="mb-2 text-sm font-semibold">{t('settings.sectionLyrics')}</h2>
        <div className="divide-y divide-[var(--border)]">
          <Row
            label={t('settings.fontSize')}
            hint={t('settings.fontSizeHint', { size: String(fontSize) })}
            controlId={fieldIds.font_size}
            control={
              <div className="flex items-center gap-3">
                <span className="text-xs text-[var(--muted-foreground)]">14</span>
                <input
                  id={fieldIds.font_size}
                  type="range"
                  min={14}
                  max={32}
                  value={fontSize}
                  onChange={(e) => { setField('font_size', e.target.value); }}
                  className="w-28 accent-[var(--primary)]"
                  aria-label={t('settings.fontSize')}
                />
                <span className="text-xs text-[var(--muted-foreground)]">32</span>
              </div>
            }
          />
          <Row
            label={t('settings.readingMode')}
            hint={t('settings.readingModeHint')}
            controlId={fieldIds.reading_mode}
            control={
              <select
                id={fieldIds.reading_mode}
                value={readingMode}
                onChange={(e) => handleFieldChange('reading_mode', e.target.value)}
                className={inputClass}
                aria-label={t('settings.readingMode')}
              >
                <option value="furigana">{t('settings.readingModeFurigana')}</option>
                <option value="original">{t('settings.readingModeOriginal')}</option>
              </select>
            }
          />
          <Row
            label={t('settings.romanizeFurigana')}
            hint={t('settings.romanizeFuriganaHint')}
            controlId={fieldIds.romanize_furigana}
            control={renderToggle(fieldIds.romanize_furigana, romanizeFurigana, (v) => handleFieldChange('romanize_furigana', String(v)))}
          />
          <Row
            label={t('settings.showTranslation')}
            hint={t('settings.showTranslationHint')}
            controlId={fieldIds.show_translation}
            control={renderToggle(fieldIds.show_translation, showTranslation, (v) => handleFieldChange('show_translation', String(v)))}
          />
        </div>
      </section>

      {/* 播放 */}
      <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
        <h2 className="mb-2 text-sm font-semibold">{t('settings.sectionPlayback')}</h2>
        <div className="divide-y divide-[var(--border)]">
          <Row
            label={t('settings.followPlaying')}
            hint={t('settings.followPlayingHint')}
            controlId={fieldIds.follow_playing}
            control={renderToggle(fieldIds.follow_playing, followPlaying, (v) => handleFieldChange('follow_playing', String(v)))}
          />
        </div>
      </section>

      {/* Picture-in-Picture capability is browser-specific; only the opt-out is a saved user preference. */}
      <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
        <h2 className="mb-1 text-sm font-semibold">{t('settings.sectionPip')}</h2>
        <p className="mb-2 text-xs text-[var(--muted-foreground)]">{t('settings.pipStatusHint')}</p>
        <div className="divide-y divide-[var(--border)]">
          <Row
            label={t('settings.pipDocumentApi')}
            control={<span className="text-xs text-[var(--muted-foreground)]">{pipStatusLabel(pipCapabilities?.document)}</span>}
          />
          <Row
            label={t('settings.pipVideoApi')}
            control={<span className="text-xs text-[var(--muted-foreground)]">{pipStatusLabel(pipCapabilities?.video)}</span>}
          />
          <Row
            label={t('settings.pipCanvasCapture')}
            control={<span className="text-xs text-[var(--muted-foreground)]">{pipStatusLabel(pipCapabilities?.canvasCapture)}</span>}
          />
          <Row
            label={t('settings.disableVideoPiP')}
            hint={t('settings.disableVideoPiPHint')}
            controlId={fieldIds.disable_video_pip}
            control={renderToggle(fieldIds.disable_video_pip, disableVideoPiP, (v) => handleFieldChange('disable_video_pip', String(v)))}
          />
        </div>
      </section>

      {/* 翻译 */}
      <section className="mb-8 rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
        <h2 className="mb-2 text-sm font-semibold">{t('settings.sectionTranslation')}</h2>
        <div className="divide-y divide-[var(--border)]">
          <Row
            label={t('settings.translationTargetLang')}
            hint={t('settings.translationTargetLangHint')}
            controlId={fieldIds.translation_target_lang}
            control={
              <select
                id={fieldIds.translation_target_lang}
                value={targetLang}
                onChange={(e) => handleFieldChange('translation_target_lang', e.target.value)}
                className={inputClass}
                aria-label={t('settings.translationTargetLang')}
              >
                <option value="">{t('settings.translationTargetLangDefault')}</option>
                {TARGET_LANG_PRESETS.map((p) => (
                  <option key={p.value} value={p.value}>{targetLangDisplay(p.value)}</option>
                ))}
              </select>
            }
          />
        </div>
      </section>

      {dirty && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 rounded-lg border border-[var(--border)] bg-[var(--card)] px-4 py-2.5 shadow-lg flex items-center gap-3">
          <span className="text-xs text-[var(--muted-foreground)]">{t('settings.unsaved')}</span>
          <button
            onClick={() => void handleSave()}
            disabled={saving || localePending}
            className="inline-flex items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1.5 text-xs font-medium text-[var(--primary-foreground)] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            {t('settings.save')}
          </button>
        </div>
      )}

      {toast && <Toast type={toast.type} message={toast.msg} />}

      {unsavedDialog}
    </div>
  );
}
