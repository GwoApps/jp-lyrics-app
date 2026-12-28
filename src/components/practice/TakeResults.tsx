'use client';

import { RotateCcw } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { fmtMs } from '@/lib/lrc';
import type { PracticeLine } from '@/lib/practice/model';
import { recommendedLine, type LineResult } from '@/lib/practice/scoring';

interface Props {
  lines: PracticeLine[];
  results: LineResult[];
  round: number;
  onRetry: (result: LineResult) => void;
  onNormal: () => void;
  slow: boolean;
}

export default function TakeResults({ lines, results, round, onRetry, onNormal, slow }: Props) {
  const { t } = useI18n();
  if (!results.length) return null;
  const pick = recommendedLine(results);
  const ordered = pick ? [pick, ...results.filter(r => r !== pick)] : results;
  const title = t('practice.results', { n: round });
  return (
    <section className="pt-results" aria-label={title}>
      <div className="pt-row">
        <h2 className="pt-grow">{title}</h2>
        {slow && <button type="button" className="pt-button" onClick={onNormal}>{t('practice.normal')}</button>}
      </div>
      <div className="pt-result-list">
        {ordered.map(result => {
          const { line, hit, coverage, change, issue } = result;
          const row = lines.find(l => l.index === line);
          return (
            <div key={line ?? 'ab'} className="pt-result" data-recommend={result === pick}>
              <div className="pt-grow">
                <strong>{row ? t('practice.line', { n: row.number }) + ' · ' + row.text : t('practice.clip')}</strong>
                <div className="pt-meta">
                  {hit != null && <b>{t('practice.hit', { n: hit })}</b>}
                  {result.targetMs > 0 && <span>{t('practice.coverage', { n: coverage })}</span>}
                  {change != null && <span>{t('practice.delta', { n: (change > 0 ? '+' : '') + change })}</span>}
                </div>
                <p>{issue ? <>{fmtMs(Math.round(issue.start))} – {fmtMs(Math.round(issue.end))} · {t(issue.direction === 'high' ? 'practice.high' : 'practice.low')}</>
                  : !result.targetMs ? t('practice.noReferenceHere') : hit == null ? t('practice.tooShort') : t('practice.noIssue')}</p>
              </div>
              <button type="button" className="pt-button" onClick={() => onRetry(result)}>
                <RotateCcw />{t(row ? 'practice.retryLine' : 'practice.again')}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
