'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, FileAudio, Loader2, MicVocal, Music2, Trash2, Upload, X } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { isAligned, MAX_AUDIO_BYTES, trackUrl, type Interval, type PracticeLibrary, type TrackKind } from '@/lib/practice/model';
import type { ChangeTrack } from './usePracticeLibrary';

interface TrackProps {
  id: string;
  library: PracticeLibrary;
  busy: boolean;
  change: ChangeTrack;
  onSaved: (kind: TrackKind) => void;
}

function TrackSlot({ kind, library, change, busy, onSaved }: TrackProps & { kind: TrackKind }) {
  const { t } = useI18n();
  const track = library[kind];
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [ready, setReady] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [mode, setMode] = useState<'auto' | 'direct'>('auto');
  const original = kind === 'original';

  useEffect(() => {
    if (preview) return () => URL.revokeObjectURL(preview);
  }, [preview]);

  function choose(next: File | null) {
    setRemoving(false);
    setReady(false);
    const bad = !!next && (!/\.(mp3|m4a|wav)$/i.test(next.name) || next.size > MAX_AUDIO_BYTES || next.size < 44);
    setInvalid(bad);
    setFile(bad ? null : next);
    setPreview(next && !bad ? URL.createObjectURL(next) : '');
  }

  return (
    <fieldset className="pt-slot" disabled={busy}>
      <legend className="sr-only">{t(original ? 'practice.original' : 'practice.backing')}</legend>
      <div className="pt-row">
        <span className="pt-file-icon">{original ? <MicVocal /> : <Music2 />}</span>
        <div className="pt-grow">
          <strong>{t(original ? 'practice.original' : 'practice.backing')}</strong>
          <p className="pt-muted">{track?.name || t(original ? 'practice.originalHint' : 'practice.backingHint')}</p>
        </div>
        <input ref={input} type="file" hidden accept=".mp3,.wav,.m4a,audio/mp4,audio/wav,audio/mpeg"
          onChange={event => {
            choose(event.target.files?.[0] ?? null);
            event.target.value = '';
          }} />
        <button type="button" className="pt-button" onClick={() => input.current?.click()}>
          <Upload />{t(track ? 'practice.replace' : 'practice.upload')}
        </button>
        {track && !file && (
          <button type="button" className="pt-icon" aria-label={t('common.delete')} onClick={() => setRemoving(true)}><Trash2 /></button>
        )}
      </div>
      {removing && (
        <div className="pt-row pt-confirm">
          <span className="pt-grow">{t('practice.removeConfirm')}</span>
          <button type="button" className="pt-button" onClick={() => setRemoving(false)}>{t('common.cancel')}</button>
          <button type="button" className="pt-button pt-delete" onClick={() => void change({ kind, action: 'remove' })}>{t('common.delete')}</button>
        </div>
      )}
      {file && (
        <div className="pt-upload-preview">
          <div className="pt-row"><FileAudio /><span className="pt-grow">{file.name}</span>
            <button type="button" className="pt-icon" aria-label={t('common.cancel')} onClick={() => choose(null)}><X /></button>
          </div>
          {preview && (
            <audio key={preview} controls preload="metadata" src={preview}
              onLoadedMetadata={event => {
                const seconds = event.currentTarget.duration;
                if (Number.isFinite(seconds) && seconds > 0) setReady(true);
                else setInvalid(true);
              }}
              onError={() => setInvalid(true)} />
          )}
          {original && library.canAnalyze && <label className="pt-row">{t('practice.analysisMode')}
            <select className="pt-button" value={mode} onChange={e => setMode(e.target.value === 'direct' ? 'direct' : 'auto')}>
              <option value="auto">{t('practice.autoMode')}</option>
              <option value="direct">{t('practice.directMode')}</option>
            </select>
          </label>}
          <p>{t('practice.shared')}</p>
          <button type="button" className="pt-button pt-primary" disabled={!ready || invalid} onClick={async () => {
            if (await change({ action: 'upload', kind, file, mode })) onSaved(kind);
          }}>
            {busy ? <Loader2 className="animate-spin" /> : <Check />}{t(track ? 'practice.confirmReplace' : 'practice.confirmUpload')}
          </button>
        </div>
      )}
      {invalid && <p className="pt-error" role="alert">{t('practice.invalidAudio')}</p>}
    </fieldset>
  );
}

export default function TrackManager(props: TrackProps) {
  const { t } = useI18n();
  return (
    <div className="pt-slots">
      {(['original', 'backing'] as const).map(kind =>
        <TrackSlot {...props} key={kind + (props.library[kind]?.version ?? '')} kind={kind} />)}
      {props.library.canAnalyze === false && <p className="pt-muted">{t('practice.noModel')}</p>}
      {props.library.canAnalyze && props.library.canEdit && props.library.original && (
        <fieldset className="pt-slot pt-modes" disabled={props.busy}>
          <legend>{t('practice.analysisMode')}</legend>
          {(['auto', 'direct', 'paired'] as const).map(mode => {
            const active = props.library.original?.mode === mode && props.library.original.status !== 'failed';
            return (
              <button type="button" key={mode} aria-pressed={active} disabled={mode === 'paired' && !props.library.backing}
                onClick={async () => {
                  if (!active && await props.change({ action: 'analyze', kind: 'original', mode })) props.onSaved('original');
                }}>
                <strong>{t(mode === 'auto' ? 'practice.autoMode' : mode === 'direct' ? 'practice.directMode' : 'practice.pairedMode')}</strong>
                {active && <Check size={16} />}
                <span>{t(mode === 'auto' ? 'practice.autoHint' : mode === 'direct' ? 'practice.directHint' : 'practice.pairedHint')}</span>
              </button>
            );
          })}
        </fieldset>
      )}
      <p className="pt-muted">{t('practice.formats', { size: MAX_AUDIO_BYTES / 1024 ** 2 })}</p>
    </div>
  );
}

export function Calibration({ library, kind, change, id, busy, onSaved, sample }: TrackProps & {
  kind: TrackKind;
  sample: Interval;
}) {
  const { t } = useI18n();
  const track = library[kind]!;
  const [seconds, setSeconds] = useState(String(track.offsetMs / 1000));
  const offsetMs = Math.round(Number(seconds) * 1000);
  const invalid = !seconds.trim() || !Number.isFinite(offsetMs) || Math.abs(offsetMs) > 3600000;
  const backing = kind === 'backing' && library.original;
  const [confirmed, setConfirmed] = useState(() => !!backing && isAligned(library));
  const [failed, setFailed] = useState(false);
  const players = useRef<Partial<Record<TrackKind, HTMLAudioElement | null>>>({});
  const cutoff = useRef<number | null>(null);
  const stopOther = (key: TrackKind) => players.current[key === 'original' ? 'backing' : 'original']?.pause();
  function listen(key: TrackKind, time: number) {
    const player = players.current[key];
    if (!player) return;
    const start = (time + (key === kind ? offsetMs : library[key]!.offsetMs)) / 1000;
    if (start < 0 || start >= player.duration) { setFailed(true); return; }
    stopOther(key);
    setFailed(false);
    player.currentTime = start;
    cutoff.current = start + 3;
    void player.play().catch(() => setFailed(true));
  }
  const save = async () => {
    if (await change({ action: 'save', kind, offsetMs, confirm: confirmed })) onSaved(kind);
  };
  return (
    <fieldset className="pt-slots" disabled={busy}>
      <legend className="sr-only">{t(kind === 'original' ? 'practice.original' : 'practice.backing')}</legend>
      {(backing ? [library.original!, track] : [track]).map(item => (
        <div key={item.version} className="pt-sample">
          <div className="pt-row">
            <strong className="pt-grow">{t(item.kind === 'original' ? 'practice.original' : 'practice.backing')}</strong>
            <button type="button" className="pt-button" disabled={invalid} onClick={() => listen(item.kind, sample.start)}>{t('practice.sampleStart')}</button>
            <button type="button" className="pt-button" disabled={invalid} onClick={() => listen(item.kind, sample.end)}>{t('practice.sampleEnd')}</button>
          </div>
          <audio controls src={trackUrl(id, item)} preload="metadata" ref={el => { players.current[item.kind] = el; }}
            onPlay={() => stopOther(item.kind)}
            onPause={() => { if (Object.values(players.current).every(p => !p || p.paused)) cutoff.current = null; }}
            onTimeUpdate={e => {
              if (cutoff.current != null && e.currentTarget.currentTime >= cutoff.current) e.currentTarget.pause();
            }} />
        </div>
      ))}
      {failed && <p role="alert" className="pt-error">{t('practice.untimed')}</p>}
      <p className="pt-muted">{t('practice.offsetHint')}</p>
      <div className="pt-row pt-calibration">
        {[-500, -100, 0, 100, 500].map(step => step === 0 ? (
          <input key="offset" aria-label={t('practice.offset')} type="number" step="0.1" min="-3600" max="3600"
            value={seconds} onChange={e => { setSeconds(e.target.value); setConfirmed(false); }} />
        ) : (
          <button key={step} type="button" className="pt-button" onClick={() => {
            setSeconds(String(((invalid ? 0 : offsetMs) + step) / 1000));
            setConfirmed(false);
          }}>{step > 0 ? '+' : ''}{step / 1000}</button>
        ))}
      </div>
      {backing && (
        <label className="pt-row"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
          {t('practice.confirmAlign')}</label>
      )}
      <button type="button" disabled={invalid} className="pt-button pt-primary" onClick={save}>
        <Check />{t('practice.saveOffset')}
      </button>
    </fieldset>
  );
}
