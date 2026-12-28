'use client';

import { useState } from 'react';
import { Check, Headphones } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { fmtMs } from '@/lib/lrc';
import { lineRange, type Interval, type PracticeLine, type Selection } from '@/lib/practice/model';


interface Props {
  lines: PracticeLine[];
  duration: number;
  range: Interval;
  position: number;
  select: (selection: Selection) => void;
  preview: (range: Interval) => void;
}

export default function RangePicker({ lines, duration, range, position, select, preview }: Props) {
  const { t } = useI18n();
  const [first, setFirst] = useState<number | null>(null);
  const [last, setLast] = useState<number | null>(null);
  const [a, setA] = useState(String(range.start / 1000));
  const [b, setB] = useState(String(range.end / 1000));
  const from = first === null ? null : Math.min(first, last ?? first);
  const to = first === null ? null : Math.max(first, last ?? first);
  const chosen = from == null || to == null ? null : lineRange(lines, from, to, duration);
  const start = Math.round(Number(a) * 1000);
  const end = Math.round(Number(b) * 1000);
  const valid = !!a && !!b && start >= 0 && start < end && end <= duration;

  return (
    <div className="pt-picker">
      <div className="pt-row">
        <p className="pt-grow pt-muted">{t('practice.selectHint')}</p>
        <button className="pt-button" type="button" onClick={() => select(null)}>{t('practice.whole')}</button>
      </div>
      <div className="pt-pick-list">
        {lines.map(line => {
          const clip = lineRange(lines, line.index, line.index, duration);
          return (
            <div className="pt-row" key={line.index}>
              <button type="button" className="pt-pick-line" aria-pressed={from != null && to != null && line.index >= from && line.index <= to}
                onClick={() => {
                  if (first == null || last != null) { setFirst(line.index); setLast(null); }
                  else setLast(line.index);
                }}>
                <span>{line.number}</span><span>{line.text}</span>
                <time>{line.start != null && line.start >= 0 ? fmtMs(line.start).slice(0, -2) : '—'}</time>
              </button>
              <button type="button" className="pt-icon" aria-label={t('practice.listenLine', { n: line.number })}
                disabled={!clip} onClick={() => clip && preview(clip)}><Headphones /></button>
            </div>
          );
        })}
      </div>
      {from != null && to != null && (chosen ? (
        <div className="pt-row">
          <button className="pt-button" type="button" onClick={() => preview(chosen)}><Headphones />{t('practice.listen')}</button>
          <button className="pt-button pt-primary pt-grow" type="button" onClick={() => select({ first: from, last: to })}>
            <Check />{t(from === to ? 'practice.retryLine' : 'practice.useLines')}
          </button>
        </div>
      ) : <p className="pt-muted" role="status">{t('practice.untimed')}</p>)}
      <p className="pt-muted">{t('practice.manual')} · {fmtMs(Math.round(position))}</p>
      <div className="pt-row pt-ab">
        <label>A<input type="number" min={0} max={duration / 1000} step="0.1" value={a} onChange={e => setA(e.target.value)} /></label>
        <label>B<input type="number" min={0} max={duration / 1000} step="0.1" value={b} onChange={e => setB(e.target.value)} /></label>
        <button className="pt-icon" type="button" aria-label={t('practice.listen')} disabled={!valid}
          onClick={() => preview({ start, end })}><Headphones /></button>
        <button type="button" className="pt-button" disabled={!valid} onClick={() => select({ start, end })}>{t('common.confirm')}</button>
      </div>
      {!valid && <p role="alert" className="pt-error">{t('practice.badRange')}</p>}
    </div>
  );
}
