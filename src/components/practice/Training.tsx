'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowDownToLine, AudioLines, ChevronRight, Clock3, Flag, Headphones, ListMusic, Mic, MicOff,
  Pause, Play, Repeat, RotateCcw, Settings2, SkipForward, SlidersHorizontal, Square, X,
} from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { fmtMs } from '@/lib/lrc';
import type { SongData } from '@/lib/types';
import type { UseSongDataReturn } from '@/hooks/useSongData';
import { lineRange, repeats, rests, speeds, trackUrl, type Interval, type PracticeLibrary, type PracticeTrack, type TrackKind } from '@/lib/practice/model';
import Dialog from '@/components/ui/dialog';
import FuriganaLineView from '@/components/FuriganaLine';
import StemControls from './StemControls';
import PitchChart from './PitchChart';
import PracticeSeekBar from './PracticeSeekBar';
import TakeResults from './TakeResults';
import RangePicker from './RangePicker';
import { useTraining } from './useTraining';
import type { ChangeTrack } from './usePracticeLibrary';

interface Props {
  song: SongData;
  data: UseSongDataReturn;
  library: PracticeLibrary;
  track: PracticeTrack;
  onManage: (dialog: 'manage' | 'offset', sample: Interval) => void;
  onSelect: (kind: TrackKind) => void;
  busy: boolean;
  change: ChangeTrack;
}

export default function Training({ song, data, library, track, onSelect, onManage, change, busy }: Props) {
  const { t } = useI18n();
  const session = useTraining(song, library, track);
  const consoleRef = useRef<HTMLElement>(null);
  const lyrics = useRef<HTMLDivElement>(null);
  const [previewHeight, setPreviewHeight] = useState<number>();
  const { plan, selection, state, settings, engine, audio, range, lines, duration,
    position, running, current, unaligned, invalidRange, choose, preview, configure } = session;
  const [panel, setPanel] = useState<'range' | 'settings' | null>(null);
  const [a, setA] = useState<number | null>(null);
  const original = library.original;
  const first = selection && 'first' in selection ? lines.find(row => row.index === selection.first) : null;
  const last = selection && 'last' in selection ? lines.find(row => row.index === selection.last) : null;
  const selected = !selection ? t('practice.whole')
    : first && last ? t('practice.line', { n: first === last ? first.number : first.number + '–' + last.number })
    : t('practice.clip');
  const checking = state.state === 'checking';
  const primary = checking ? t('practice.micReady')
    : state.state === 'paused' ? t('practice.resume')
    : state.state === 'starting' ? t('practice.starting')
    : state.state === 'rest' ? t('practice.skipWait', { s: Math.ceil(state.wait / 1000) })
    : running ? t('player.pause') : t(plan.reference.length ? 'practice.measure' : 'practice.micOnly');
  const canStart = duration > 0 && !invalidRange && !unaligned;
  const mode = state.phase === 'preview' ? t('practice.listen') : state.phase === 'listen' ? t('practice.listenFirst')
    : t(settings.alternate ? 'practice.solo' : 'practice.follow');
  const showResults = state.results.length > 0;
  const timed = lines.some(row => row.start != null);
  const open = (next: 'range' | 'settings' | 'manage' | 'offset') => {
    engine.current?.pause();
    if (next === 'manage' || next === 'offset') {
      const anchors = lines.filter(row => row.start != null && row.start >= range.start && row.start < range.end);
      // Pass song times so both files can preview the same lyrics as the
      // backing offset changes. Prefer vocals over a long intro or outro.
      const start = anchors[0]?.start ?? range.start;
      const last = anchors.at(-1)?.start ?? start;
      const end = anchors.length > 1 ? last : Math.max(start, range.end - 3000);
      onManage(next, { start: start - track.offsetMs, end: end - track.offsetMs });
    } else setPanel(next);
  };
  const close = () => {
    if (state.phase === 'preview') engine.current?.stop();
    setPanel(null);
  };
  const activate = () => {
    if (checking) session.confirmMic();
    else if (state.state === 'rest') engine.current?.skipRest();
    else if (running) engine.current?.pause();
    else if (state.state === 'paused') engine.current?.resume();
    else session.start('measure');
  };
  const showLine = (index: number, active: boolean) => {
    const line = lines[index];
    if (!line) return null;
    const clip = lineRange(lines, line.index, line.index, duration);
    return (
      <div key={line.index} className={active ? 'pt-current' : 'pt-next'}>
        <FuriganaLineView
          line={data.furiganaLines[line.index] ?? { segments: [{ text: line.text, reading: '' }] }}
          isActive={false} timestamp={line.start} onSeek={clip ? () => preview(clip) : undefined}
          readingMode={data.readingMode} readingScheme={song.reading_scheme} romanizeFurigana={data.romanizeFurigana}
          translation={active && data.showTranslation ? data.translations[line.index] : null}
          translationLang={song.lyrics_translation_lang} />
      </div>
    );
  };
  const panelTitle = t(panel === 'range' ? 'practice.select' : 'practice.settings');
  return (
    <>
      <audio ref={audio} src={trackUrl(song.id, track) + (session.levels ? '&stems=1' : '')} preload="metadata"
        onLoadedMetadata={e => {
          const seconds = e.currentTarget.duration;
          if (Number.isFinite(seconds) && seconds > 0) session.setDuration(Math.round(seconds * 1000));
        }} />
      <div className="pt-row pt-sources" data-editor={library.canEdit}>
        <div className="pt-tabs">
          {(['original', 'backing'] as const).map(kind => library[kind] && (
            <button type="button" key={kind} aria-pressed={track.kind === kind && !session.levels}
              onClick={() => session.levels && kind === 'original' ? session.mix(null) : onSelect(kind)}>
              {t(kind === 'original' ? 'practice.original' : 'practice.backing')}
            </button>
          ))}
          {track.stems && <button type="button" aria-pressed={!!session.levels}
            onClick={() => { if (!session.levels) session.mix([100, 100]); }}>{t('practice.mix')}</button>}
        </div>
        <span className="pt-grow pt-muted pt-track-name">{track.name}</span>
        {library.canEdit && <>
          <button type="button" className="pt-button" disabled={!duration} onClick={() => open('offset')}><Clock3 />{t('practice.offset')}</button>
          <button type="button" className="pt-button" onClick={() => open('manage')}><SlidersHorizontal />{t('practice.manage')}</button>
        </>}
      </div>
      {session.levels && <StemControls levels={session.levels} onChange={session.mix} />}
      {session.mixError && <p role="alert" className="pt-error">{t('practice.mixError')}</p>}
      {library.canAnalyze && (original?.status === 'ready' || original?.status === 'idle') && !original.mode && !original.stems && library.canEdit && (
        <button type="button" className="pt-button pt-notice" disabled={busy}
          onClick={() => void change({ action: 'analyze', kind: 'original', mode: 'auto' })}>{t('practice.split')}</button>
      )}
      {original?.status === 'ready' && original.mode && (
        <p className="pt-muted" role="status">{t(original.mode === 'auto' ? 'practice.autoReady' : original.mode === 'direct' ? 'practice.directReady' : 'practice.pairedReady')}</p>
      )}
      {library.canAnalyze === false && original && !original.melody.length && <p className="pt-muted">{t('practice.noModel')}</p>}
      {library.canAnalyze && original?.status === 'analyzing' && <div role="status" className="pt-notice">
        <AudioLines /> {t(original.melody.length ? 'practice.refining' : 'practice.analyzing', { n: original.progress })}<progress value={original.progress} max={100} />
      </div>}
      {library.canAnalyze && original?.status === 'failed' && <div role="alert" className="pt-notice">
        <span className="pt-grow">{t(original.mismatch ? 'practice.pairMismatch' : original.melody.length ? 'practice.previewKept' : 'practice.failed')}</span>
        {library.canEdit && <button type="button" className="pt-button" disabled={busy}
          onClick={() => void change({ action: 'analyze', kind: 'original', mode: original.mode ?? 'auto' })}>{t('song.retry')}</button>}
      </div>}
      {!original && <p className="pt-notice">{t('practice.missing')}</p>}
      {unaligned && <div className="pt-notice">
        <span className="pt-grow">{t('practice.checkBacking')}</span>
        {library.canEdit && <button type="button" className="pt-button" onClick={() => open('offset')}>{t('practice.align')}</button>}
        <button type="button" className="pt-button" onClick={() => onSelect('original')}>{t('practice.switchOriginal')}</button>
      </div>}
      {invalidRange && <div className="pt-notice">{t('practice.untimed')}
        <button type="button" className="pt-button" onClick={() => choose(null)}>{t('practice.whole')}</button></div>}
      <section ref={consoleRef} className="pt-box pt-console" aria-label={t('practice.title')}>
        <div className="pt-row pt-now">
          <button type="button" className="pt-link" disabled={!duration} onClick={() => open('range')}>
            <ListMusic />{selected}<ChevronRight />
          </button>
          <span className="pt-grow">{state.phase !== 'preview' && t('practice.round', { n: state.round, total: settings.repeats || '∞' })}</span>
          <span className="pt-mode" data-open={state.micOpen}>{state.micOpen ? <Mic /> : <MicOff />}{mode}</span>
        </div>
        <div className="pt-lyrics" ref={lyrics} style={{ height: previewHeight }} data-preview={previewHeight != null}>
          {checking ? <div className="pt-check" role="status">
            <strong>{t(state.actual != null ? 'practice.micDetected' : 'practice.micCheck')}</strong>
            <p className="pt-muted">{t('practice.headphones')}</p>
          </div> : current >= 0 ? showLine(current, true) : <p>{t(!timed ? 'practice.noTimes' : 'practice.intro')}</p>}
          {!checking && (timed
            ? showLine(current + 1, false)
            : <div className="pt-untimed" tabIndex={0}>{lines.map((_, index) => showLine(index, true))}</div>)}
        </div>
        <PitchChart player={engine} plan={plan} state={state} position={position} duration={duration}>
          <div className="pt-mark">
            <button type="button" disabled={!duration || (a == null && position >= duration)} aria-pressed={a != null}
              onClick={() => {
                const ms = Math.min(duration, Math.round(position));
                if (a == null || ms <= a) setA(ms);
                else { choose({ start: a, end: ms }); setA(null); }
              }}><Flag />{a == null ? t('practice.setA') : t('practice.setB')}</button>
            {a != null && <button type="button" onClick={() => setA(null)} aria-label={t('common.cancel') + ' A ' + fmtMs(a)}>
              <span>A · {fmtMs(a).slice(0, -1)}</span><X />
            </button>}
          </div>
        </PitchChart>
        <div className="pt-controls">
          <PracticeSeekBar position={position} duration={duration} marker={a}
            disabled={!duration || checking || state.state === 'starting'}
            onBegin={() => {
              // A longer lyric must not push the slider out from under a finger.
              setPreviewHeight(lyrics.current?.getBoundingClientRect().height);
              engine.current?.beginScrub();
            }}
            onPreview={session.setDraft}
            onFinish={ms => { setPreviewHeight(undefined); session.finishScrub(ms); }} />
          <div className="pt-actions">
            <button className="pt-button" type="button" disabled={!duration} onClick={() => preview()}>
              <Headphones />{t('practice.listen')}
            </button>
            <button type="button" className="pt-button pt-primary" onClick={activate} disabled={!canStart && !running && state.state !== 'paused'}>
              {checking ? <Mic /> : state.state === 'rest' ? <SkipForward /> : running ? <Pause /> : state.state === 'paused' ? <Play /> : <Mic />}
              {primary}
            </button>
            {running || state.state === 'paused' ? (
              <button type="button" className="pt-button" onClick={() => engine.current?.stop(range.start)}><Square />{t('practice.stop')}</button>
            ) : (
              <button type="button" className="pt-button" disabled={!duration || invalidRange || unaligned}
                onClick={() => session.start('play')}><Play />{t('practice.noMic')}</button>
            )}
          </div>
          <div className="pt-options">
            <button type="button" className="pt-icon" aria-label={t('practice.again')} title={t('practice.again')}
              onClick={() => engine.current?.restart()} disabled={state.state === 'idle'}><RotateCcw /></button>
            <label><span className="sr-only">{t('practice.speed')}</span>
              <select aria-label={t('practice.speed')} value={settings.speed} onChange={e => configure({ speed: Number(e.target.value) })}>
                {speeds.map(n => <option key={n} value={n}>{n}×</option>)}
              </select>
            </label>
            <label><Repeat /><select aria-label={t('practice.repeats')} value={settings.repeats} onChange={e => configure({ repeats: Number(e.target.value) })}>
              {repeats.map(n => <option value={n} key={n}>{n ? t('practice.times', { n }) : '∞'}</option>)}
            </select></label>
            <button type="button" className="pt-button" aria-pressed={settings.octaveDown} onClick={() => configure({ octaveDown: !settings.octaveDown })}>
              <ArrowDownToLine />{t('practice.octave')}
            </button>
            <button type="button" className="pt-icon" aria-label={t('practice.next')} title={t('practice.next')}
              onClick={() => session.skip?.()} disabled={!session.skip}><SkipForward /></button>
            <button type="button" className="pt-icon" aria-label={t('practice.settings')} title={t('practice.settings')} onClick={() => open('settings')}><Settings2 /></button>
          </div>
          {state.error && <p role="alert" className="pt-error">{t(state.error === 'micError' ? 'practice.micError' : 'practice.playError')}</p>}
          {state.state === 'ended' && state.phase !== 'preview' && <p role="status" className="pt-done">{t('practice.finished', { n: state.round })}</p>}
        </div>
      </section>
      {showResults ? (
        <TakeResults results={state.results} round={state.resultsRound} lines={lines} slow={settings.speed < 1}
          onRetry={row => { session.retry(row); consoleRef.current?.scrollIntoView({ block: 'nearest' }); }}
          onNormal={() => { configure({ speed: 1 }, true); consoleRef.current?.scrollIntoView({ block: 'nearest' }); }} />
      ) : !checking && <p className="pt-muted pt-tip">{t('practice.headphones')}</p>}
      <div className="pt-row pt-foot">
        <button className="pt-button" disabled={!duration} onClick={() => open('range')}><ListMusic />{t('practice.select')}</button>
        {library.canEdit && <Link className="pt-link" href={`/songs/${song.id}/timeline/edit?audio=${track.kind}`}>{t('song.timelineEdit')} <ChevronRight /></Link>}
      </div>
      <Dialog open={panel != null} title={panelTitle} onClose={close} className="pt-dialog">
        <div className="pt-row">
          <h2 className="pt-grow">{panelTitle}</h2>
          <button type="button" className="pt-icon" aria-label={t('common.close')} onClick={close}><X /></button>
        </div>
        {panel === 'range' ? (
          <RangePicker lines={lines} range={range} duration={duration} position={position} preview={preview}
            select={next => { choose(next); setPanel(null); setA(null); }} />
        ) : (
          <div className="pt-settings">
            <label>{t('practice.alternate')}<input type="checkbox" checked={settings.alternate} onChange={() => configure({ alternate: !settings.alternate })} /></label>
            <p className="pt-muted">{t('practice.alternateHint')}</p>
            <label>{t('practice.rest')}<select value={settings.rest} onChange={e => configure({ rest: Number(e.target.value) })}>
              {rests.map(n => <option value={n} key={n}>{n} s</option>)}</select></label>
            <label>{t('practice.latency')}<span>{plan.latencyMs} ms</span></label>
            <input type="range" min="0" max="500" step="10" aria-label={t('practice.latency')} value={plan.latencyMs}
              onChange={e => session.setDelay(Number(e.target.value))} />
            <p className="pt-muted">{t('practice.latencyHint')}</p>
            <label>{t('practice.reading')}
              <select value={data.readingMode === 'original' ? 'original' : data.romanizeFurigana ? 'romaji' : 'reading'}
                onChange={e => {
                  data.setReadingMode(e.target.value === 'original' ? 'original' : 'furigana');
                  data.setRomanizeFurigana(e.target.value === 'romaji');
                }}>
                <option value="original">{t('song.readingOriginal')}</option>
                <option value="reading">{t(song.reading_scheme === 'yue-jyutping' ? 'song.readingJyutping' : 'song.readingFurigana')}</option>
                <option value="romaji">{t('song.exportReadingRomaji')}</option>
              </select>
            </label>
            {data.hasTranslation && <label>{t('settings.showTranslation')}<input type="checkbox" checked={data.showTranslation}
              onChange={e => data.setShowTranslation(e.target.checked)} /></label>}
            <p className="pt-muted">{t('practice.octaveHint')}</p>
          </div>
        )}
      </Dialog>
    </>
  );
}
