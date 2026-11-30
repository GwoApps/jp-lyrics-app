'use client';

import { Check, ChevronDown } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useI18n } from '@/lib/i18n';
import type { ArtistDirectorySort } from './artist-directory-model';

const sortOptions: ReadonlyArray<{ value: ArtistDirectorySort; labelKey: string }> = [
  { value: 'name', labelKey: 'artists.sortByName' },
  { value: 'songCount', labelKey: 'artists.sortBySongCount' },
];

/** The directory sort uses the shared menu primitive instead of a native select:
 * the trigger keeps the app's border/radius tokens, the chevron and menu animate
 * on open, and the current order stays readable from the button label so the
 * control does not need a native dropdown to announce its selection. */
export default function ArtistSortMenu({ value, onChange }: {
  value: ArtistDirectorySort;
  onChange: (next: ArtistDirectorySort) => void;
}) {
  const { t } = useI18n();
  const current = sortOptions.find((option) => option.value === value) ?? sortOptions[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="artists-sort-trigger" aria-label={t('artists.sort')} title={t('artists.sort')}>
        <span className="artists-sort-label">{t(current.labelKey)}</span>
        <ChevronDown size={14} aria-hidden="true" className="artists-sort-chevron" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="artists-sort-menu">
        {sortOptions.map((option) => {
          const active = option.value === value;
          return (
            <DropdownMenuItem
              key={option.value}
              className={active ? 'artists-sort-option is-active' : 'artists-sort-option'}
              onSelect={() => { if (!active) onChange(option.value); }}
            >
              <span>{t(option.labelKey)}</span>
              {active && <Check size={13} aria-hidden="true" />}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
