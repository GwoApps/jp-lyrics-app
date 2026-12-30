'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, AudioLines, Loader2, X } from 'lucide-react';
import { useSongData } from '@/hooks/useSongData';
import { usePublishSongFontTags } from '@/lib/song-font-tags';
import { useI18n } from '@/lib/i18n';
import { useStoredString, writeStoredString } from '@/lib/browser-storage';
import type { Interval, TrackKind } from '@/lib/practice/model';
import { usePracticeLibrary } from '@/components/practice/usePracticeLibrary';
import TrackManager, { Calibration } from '@/components/practice/TrackManager';
import Training from '@/components/practice/Training';
import Dialog from '@/components/ui/dialog';
import './practice.css';

export default function PracticePage() {
  const { id } = useParams<{ id: string }>();
  return <SongPractice id={id} key={id} />;
}

function SongPractice({ id }: { id: string }) {
  const { t } = useI18n();
  const data = useSongData(id);
  const song = data.song;
  usePublishSongFontTags(song);
  const { library, busy, error, change, refresh } = usePracticeLibrary(id);
  const [dialog, setDialog] = useState<'manage' | 'offset' | null>(null);
  const [sample, setSample] = useState<Interval>({ start: 0, end: 0 });
  const [choice, setChoice] = useState<TrackKind | null>(null);
  const sourceKey = 'practice:source:' + id;
  const saved = useStoredString(sourceKey);
  const preferred = choice ?? (saved === 'backing' ? 'backing' : 'original');
  const track = library?.[preferred] ?? library?.original ?? library?.backing;
  const close = () => setDialog(null);
  function select(kind: TrackKind) {
    writeStoredString(sourceKey, kind);
    setChoice(kind);
    close();
  }
  const manager = library && { library, id, busy, change, onSaved: select };
  const warning = error && <p className="pt-error" role="alert">{t(error)} <button type="button" onClick={refresh}>{t('song.retry')}</button></p>;
  const title = t(dialog === 'offset' ? 'practice.offset' : 'practice.manage');
  return (
    <div className="pt-page">
      <header className="pt-row pt-heading">
        <Link href={`/songs/${id}`} className="pt-icon" aria-label={t('timelineWorkspace.backToSong')}><ArrowLeft /></Link>
        <div className="pt-grow">
          <h1>{song?.title || t('practice.title')}</h1>
          <p className="pt-muted">{song?.artist}</p>
        </div>
        <span className="pt-eyebrow"><AudioLines /> {t('practice.title')}</span>
      </header>
      {!dialog && warning}
      {data.loadError ? <button type="button" className="pt-button" onClick={data.retryLoad}>{t('song.retry')}</button>
        : (!library || !song || !manager) ? !error && <p className="pt-row"><Loader2 className="animate-spin" />{t('common.loading')}</p>
        : !track ? (
          <section className="pt-box pt-empty">
            <h2>{t('practice.addAudio')}</h2>
            <p className="pt-muted">{t(library.canEdit ? 'practice.addHint' : 'practice.noAudio')}</p>
            {library.canEdit && <TrackManager {...manager} />}
          </section>
        ) : (
          <>
            <Training key={[track.version, track.offsetMs, track.alignedWith, library.original?.version, library.original?.offsetMs, library.original?.attempt].join(':')}
              song={song} data={data} library={library} track={track} onSelect={select}
              onManage={(next, sample) => { setSample(sample); setDialog(next); }} busy={busy} change={change} />
            <Dialog open={dialog != null} title={title} onClose={close} dismissible={!busy} className="pt-dialog">
              <div className="pt-row"><h2 className="pt-grow">{title}</h2>
                <button type="button" className="pt-icon" disabled={busy} aria-label={t('common.close')} onClick={close}><X /></button>
              </div>
              <p className="pt-muted">{song.title} · {song.artist}</p>
              {warning}
              {dialog === 'offset' ? <Calibration {...manager} kind={track.kind} sample={sample} key={track.version} /> : <TrackManager {...manager} />}
            </Dialog>
          </>
        )}
    </div>
  );
}
