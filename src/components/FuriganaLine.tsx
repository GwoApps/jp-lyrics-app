'use client';

import { useRef, useEffect, useState } from 'react';
import { Copy, Hash, MicVocal, Languages, Link2, Share2 } from 'lucide-react';
import type { FuriganaLine, ReadingMode, ReadingScheme } from '@/lib/types';
import { fmtMs } from '@/lib/lrc';
import {
  isKatakanaReadingSegment,
  isKoreanReadingSegment,
  normalizeFuriganaSegments,
  resolveFuriganaReading,
} from '@/lib/romaji';
import { useI18n } from '@/lib/i18n';
import { resolveTranslationLang } from '@/lib/target-lang';
import { sourceLyricsLang } from '@/lib/lyrics-reading';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';

export default function FuriganaLineView({
  line,
  isActive,
  debugTs,
  timestamp,
  onSeek,
  onPractice,
  onCopyLine,
  onCopyLineNumber,
  onCopyLineLink,
  onShareLine,
  visibleLineNumber,
  onSelectRange,
  onCorrectFurigana,
  canCorrectFurigana = true,
  readingMode = 'furigana',
  romanizeFurigana = false,
  readingScheme = 'ja-kana',
  translation,
  translationLang,
  onCopyTranslation,
  showUntranslatedHint = false,
}: {
  line: FuriganaLine;
  isActive: boolean;
  debugTs?: number | null;
  timestamp?: number | null;
  onSeek?: (positionMs: number) => void;
  onPractice?: () => void;
  onCopyLine?: () => void;
  onCopyLineNumber?: () => void;
  onCopyLineLink?: () => void;
  onShareLine?: () => void;
  /** 1-based visible line number shown in optional reading gutter; blank rows omit it. */
  visibleLineNumber?: number | null;
  onSelectRange?: () => void;
  onCorrectFurigana?: () => void;
  canCorrectFurigana?: boolean;
  readingMode?: ReadingMode;
  romanizeFurigana?: boolean;
  readingScheme?: ReadingScheme;
  translation?: string | null;
  // Issue #274: BCP-47 tag of the translation text (`songs.lyrics_translation_lang`),
  // so screen readers announce the translation in its own language and the CJK
  // font matches its glyph shapes. Falls back to the app default when unset.
  translationLang?: string | null;
  onCopyTranslation?: () => void;
  // Issue #100: when a song is only partially translated, mark lines that
  // still lack a translation with a faint "未翻译" placeholder so the user
  // can tell untranslated lines apart from ones that are simply missing.
  showUntranslatedHint?: boolean;
}) {
  const { t } = useI18n();
  const [animKey, setAnimKey] = useState(0);
  const wasActiveRef = useRef(false);

  useEffect(() => {
    if (isActive && !wasActiveRef.current) {
      setAnimKey(k => k + 1);
    }
    wasActiveRef.current = isActive;
  }, [isActive]);

  if (line.segments.length === 0) return <div className="h-5 sm:h-6" />;

  // Issue #274: annotate both sides of the lyric pair with the language they
  // are actually in — the source from the reading scheme, the translation from
  // `songs.lyrics_translation_lang`. Without this, both inherited the UI
  // language (`<html lang>`), so screen readers read a Chinese translation with
  // English/Japanese pronunciation and every CJK glyph came from Noto Sans JP.
  const sourceLanguage = sourceLyricsLang(readingScheme);
  const translationLanguage = resolveTranslationLang(translationLang);

  // Issue #715: the translation sits outside the flex row that holds the optional
  // line-number slot. Mark it when a number is available so CSS can give it the
  // same left inset (or padding) as the source text, without changing the default
  // layout when line numbers are disabled.
  const lineNumberClass = visibleLineNumber != null ? ' lyric-translation--with-line-number' : '';

  // The lyric line's large line-height (2.2 / 2.8) leaves ~0.6em / 0.9em of
  // half-leading below the text; pull the translation up by that amount so it
  // hugs the original line, then restore the same space underneath so spacing
  // to the next lyric line stays uniform. select-none: translations are copied
  // via the context menu, not by text selection.
  const translationBlock = translation ? (
    <div
      lang={translationLanguage}
      className={`lyric-translation select-none -mt-[0.6em] pb-[0.6em] sm:-mt-[0.9em] sm:pb-[0.9em] text-[0.72em] leading-relaxed text-[var(--muted-foreground)]/85${lineNumberClass}${debugTs != null ? ' pl-[60px] sm:pl-[72px]' : ''}`}
    >
      {translation}
    </div>
  ) : showUntranslatedHint ? (
    // UI placeholder, not lyric content: it stays in the UI language and must
    // NOT inherit the translation's `lang`.
    <div
      className={`lyric-translation-placeholder select-none -mt-[0.6em] pb-[0.6em] sm:-mt-[0.9em] sm:pb-[0.9em] text-[0.72em] leading-relaxed italic text-[var(--muted-foreground)]/40${lineNumberClass}${debugTs != null ? ' pl-[60px] sm:pl-[72px]' : ''}`}
      aria-hidden="true"
    >
      {t('song.untranslatedHint')}
    </div>
  ) : null;

  const lineContent = (
    <div>
      <div
        className={`lyric-line-context-trigger flex items-baseline gap-2 sm:gap-3 ${onSeek && timestamp != null ? 'cursor-pointer' : ''}`}
        onClick={onSeek && timestamp != null ? () => onSeek(timestamp) : undefined}
      >
        {visibleLineNumber != null && (
          <span className="lyric-line-number shrink-0 font-mono text-[0.45em] text-[var(--muted-foreground)]/70 tabular-nums" aria-hidden="true">
            {visibleLineNumber}
          </span>
        )}
        {debugTs != null && (
          <span className="shrink-0 w-[60px] sm:w-[72px] text-right font-mono text-[10px] text-[var(--primary)] opacity-70 tabular-nums">
            {fmtMs(debugTs)}
          </span>
        )}
        <div
          key={animKey}
          lang={sourceLanguage}
          className={`lyric-line leading-[2.2] sm:leading-[2.8] transition-all duration-300 ${
            isActive
              ? 'lyric-line--active scale-[1.03] origin-left lyric-active'
              : ''
          } ${onSeek && timestamp != null ? 'hover:!opacity-100' : ''}`}
          style={{ fontWeight: isActive ? 700 : 400 }}
        >
          {normalizeFuriganaSegments(line.segments, readingScheme).map((seg, i) => {
            if (readingMode === 'original') return <span key={i}>{seg.text}</span>;
            const reading = resolveFuriganaReading(seg.text, seg.reading, romanizeFurigana, readingScheme, seg);
            if (!reading) return <span key={i}>{seg.text}</span>;
            const cantoneseReading = readingScheme === 'yue-jyutping';
            const koreanWord = romanizeFurigana && isKoreanReadingSegment(seg.text);
            const katakanaChunk = romanizeFurigana && isKatakanaReadingSegment(seg.text);
            const rubyClass = cantoneseReading
              ? 'lyric-ruby--cantonese'
              : koreanWord
                ? 'lyric-ruby--korean'
                : katakanaChunk ? 'lyric-ruby--katakana' : undefined;
            return (
              <ruby key={i} className={rubyClass}>
                {seg.text}<rp>(</rp><rt lang={cantoneseReading ? 'yue-Latn' : romanizeFurigana ? 'en' : 'ja'}>{reading}</rt><rp>)</rp>
              </ruby>
            );
          })}
        </div>
      </div>
      {translationBlock}
    </div>
  );

  if (!onCopyLine || !onShareLine || !onCorrectFurigana) return lineContent;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{lineContent}</ContextMenuTrigger>
      <ContextMenuContent aria-label={t('song.more')}>
        {onPractice && <ContextMenuItem onSelect={onPractice}><MicVocal className="size-3.5" />{t('practice.retryLine')}</ContextMenuItem>}
        <ContextMenuItem onSelect={onCopyLine}>
          <Copy className="h-3.5 w-3.5" />
          {t('song.copyOriginal')}
        </ContextMenuItem>
        {translation && onCopyTranslation && (
          <ContextMenuItem onSelect={onCopyTranslation}>
            <Copy className="h-3.5 w-3.5" />
            {t('song.copyTranslation')}
          </ContextMenuItem>
        )}
        {onCopyLineNumber && (
          <ContextMenuItem onSelect={onCopyLineNumber}>
            <Hash className="h-3.5 w-3.5" />
            {t('song.copyLineNumber')}
          </ContextMenuItem>
        )}
        {onCopyLineLink && (
          <ContextMenuItem onSelect={onCopyLineLink}>
            <Link2 className="h-3.5 w-3.5" />
            {t('song.copyLineLink')}
          </ContextMenuItem>
        )}
        <ContextMenuItem onSelect={onShareLine}>
          <Share2 className="h-3.5 w-3.5" />
          {t('song.share')}
        </ContextMenuItem>
        {onSelectRange && <ContextMenuItem onSelect={onSelectRange}>{t('song.selectLyricRange')}</ContextMenuItem>}
        {canCorrectFurigana && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={onCorrectFurigana}>
              <Languages className="h-3.5 w-3.5" />
              {t('furigana.title')}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
