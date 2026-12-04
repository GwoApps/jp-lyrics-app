'use client';

import { useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import SongForm from '@/components/SongForm';
import { useI18n } from '@/lib/i18n';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { readSongPrefill } from '@/lib/song-prefill';

export default function NewSongPage() {
  const { t } = useI18n();
  const searchParams = useSearchParams();
  const [prefill] = useState(() => readSongPrefill(searchParams));
  // Web Share Target sends only title/text/url; if none of them is a Spotify
  // track, keep the title but tell the user why the link was not imported.
  const sharedLinkRejected = !!(searchParams.get('text')?.trim() || searchParams.get('url')?.trim())
    && !prefill.spotifyTrackId;

  // Form dirty state drives the unsaved-changes guard for the breadcrumb,
  // cancel button, browser back/forward and unload.
  const [formDirty, setFormDirty] = useState(false);
  const { dialog: unsavedDialog, guard: guardNavigate } = useUnsavedChangesGuard({
    confirmHref: '/',
    dirty: formDirty,
  });

  const handleSave = async (body: Record<string, string | boolean>) => {
    const res = await fetch('/api/songs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => null) as { error?: string } | null;
      if (data?.error === 'timestamps_not_ordered') throw new Error('timestamps_not_ordered');
      throw new Error(t('new.saveFailed'));
    }
    return res.json() as Promise<{ id: string }>;
  };

  return (
    <div className="fade-in max-w-2xl">
      {/* Breadcrumb */}
      <div className="mb-6 sm:mb-8 flex items-center gap-1.5 text-xs text-[var(--muted-foreground)]">
        <Link href="/" className="hover:text-[var(--foreground)] transition-colors">{t('common.list')}</Link>
        <span className="opacity-40">/</span>
        <span className="text-[var(--foreground)]">{t('new.newBreadcrumb')}</span>
      </div>

      <h1 className="text-lg font-semibold tracking-tight mb-6 sm:mb-8">{t('new.title')}</h1>

      {sharedLinkRejected && (
        <p role="status" className="mb-5 rounded-md border border-[var(--border)] bg-[var(--accent)] px-3 py-2 text-xs text-[var(--muted-foreground)]">
          {t('new.shareTargetUnsupported')}
        </p>
      )}

      <SongForm
        ns="new"
        mode="create"
        initialTitle={prefill.title}
        initialArtist={prefill.artist}
        initialReadingSchemeConfirmed={false}
        canManageCover
        showLinkcore
        showCantonesePlaceholders
        spotifyTrackId={prefill.spotifyTrackId}
        spotifyUri={prefill.spotifyUri}
        onSave={handleSave}
        onDirtyChange={setFormDirty}
        guardNavigate={guardNavigate}
        cancelHref="/"
        saveLabel={t('new.saveAndView')}
      />
      {unsavedDialog}
    </div>
  );
}
