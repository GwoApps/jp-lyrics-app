'use client';

import { useI18n } from '@/lib/i18n';
import type { Levels } from '@/lib/practice/mixer';

export default function StemControls({ levels, onChange }: {
  levels: Levels; onChange: (levels: Levels) => void;
}) {
  const { t } = useI18n();
  const presets: [string, Levels][] = [
    [t('practice.voiceOnly'), [100, 0]],
    [t('practice.guide'), [25, 100]],
    [t('practice.musicOnly'), [0, 100]],
    [t('practice.both'), [100, 100]],
  ];
  return (
    <section className="pt-box pt-mix" aria-label={t('practice.mix')}>
      <div className="pt-tabs">
        {presets.map(([label, pair]) => (
          <button type="button" key={label} aria-pressed={levels.every((n, i) => n === pair[i])}
            onClick={() => onChange(pair)}>{label}</button>
        ))}
      </div>
      {[t('practice.voice'), t('practice.backing')].map((label, i) => (
        <label key={label}>
          <span>{label}</span>
          <input type="range" min={0} max={100} value={levels[i]} aria-label={label}
            aria-valuetext={levels[i] + '%'} onChange={event => {
              const next: Levels = [...levels];
              next[i] = event.currentTarget.valueAsNumber;
              onChange(next);
            }} />
          <span>{levels[i]}%</span>
        </label>
      ))}
    </section>
  );
}
