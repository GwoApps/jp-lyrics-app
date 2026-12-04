'use client';

import { useEffect, useState } from 'react';
import Toast from '@/components/Toast';
import { useI18n } from '@/lib/i18n';
import { shouldAnnounceUpdate } from '@/lib/sw-update';
import { refreshAuthSession } from '@/lib/auth-session';
import { getCurrentAccount, subscribeCurrentAccount } from '@/lib/current-account';

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000; // hourly
/** Matches the previous inline toast, which hid itself after 15s. */
const TOAST_LIFETIME_MS = 15_000;

/**
 * Registers the service worker and surfaces a new version as a localized
 * toast. Registration lives here (not in an inline `<script>`) so the copy can
 * come from the dictionaries: the old inline script carried its own locale
 * detection and message table, which drifted from `detectLocale()` and no i18n
 * test could reach it.
 */

export default function ServiceWorkerUpdate() {
  const { t } = useI18n();
  const [updateReady, setUpdateReady] = useState(false);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    // Snapshot before registering: after the first install this flips to true,
    // which would make the initial activation look like an update.
    const hadController = navigator.serviceWorker.controller !== null;
    let timer: number | undefined;
    let cancelled = false;
    let registration: ServiceWorkerRegistration | undefined;
    let sent: { worker: ServiceWorker; account: NonNullable<ReturnType<typeof getCurrentAccount>> } | undefined;

    // Late registration/activation reads the latest validated identity, not a
    // value captured before a login or logout. No second /api/me request.
    const syncOfflineIdentity = () => {
      const account = getCurrentAccount();
      const worker = navigator.serviceWorker.controller || registration?.active;
      if (!account?.offlineIdentity || !worker || (sent?.worker === worker && sent.account === account)) return;
      try {
        worker.postMessage({ type: 'OFFLINE_IDENTITY', identity: account.offlineIdentity });
        sent = { worker, account };
      } catch { /* A replacement controller will receive the current account. */ }
    };
    const unsubscribe = subscribeCurrentAccount(syncOfflineIdentity);
    const onOnline = () => { void refreshAuthSession().catch(() => {}); };
    window.addEventListener('online', onOnline);
    navigator.serviceWorker.addEventListener('controllerchange', syncOfflineIdentity);
    syncOfflineIdentity();

    // The worker can reach `activated` between `register()` resolving and the
    // listener attaching, so check the current state once as well.
    const watch = (worker: ServiceWorker | null) => {
      if (!worker) return;
      const check = () => {
        if (!cancelled && shouldAnnounceUpdate(worker.state, hadController)) setUpdateReady(true);
      };
      worker.addEventListener('statechange', check);
      check();
    };

    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        if (cancelled) return;
        registration = reg;
        reg.update();
        timer = window.setInterval(() => reg.update(), UPDATE_CHECK_INTERVAL_MS);
        watch(reg.installing);
        reg.addEventListener('updatefound', () => watch(reg.installing));
        syncOfflineIdentity();
      })
      .catch((err) => console.warn('[SW] registration failed:', err));

    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearInterval(timer);
      unsubscribe();
      window.removeEventListener('online', onOnline);
      navigator.serviceWorker.removeEventListener('controllerchange', syncOfflineIdentity);
    };
  }, []);

  useEffect(() => {
    if (!updateReady) return;
    const hide = window.setTimeout(() => setUpdateReady(false), TOAST_LIFETIME_MS);
    return () => window.clearTimeout(hide);
  }, [updateReady]);

  if (!updateReady) return null;

  return (
    <Toast
      type="success"
      message={t('common.updateAvailable')}
      actionLabel={t('common.updateNow')}
      onAction={() => window.location.reload()}
      onClick={() => window.location.reload()}
    />
  );
}
