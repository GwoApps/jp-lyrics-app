export interface Song {
  id: string;
  title: string;
  artist: string;
  lyrics_raw: string;
  lyrics_furigana: string;
  reading_scheme: ReadingScheme;
  reading_scheme_confirmed: number;
  lyrics_synced: string;
  lyrics_translation: string;
  lyrics_translation_lang?: string | null;
  lyrics_translation_reasoning?: string | null;
  /** BCP-47 tags with a stored translation for this song (ISSUE #485). */
  available_translation_langs?: string[];
  lyrics_glossary?: string | null;
  cover_url?: string | null;
  cover_palette?: CoverPaletteJson | null;
  spotify_track_id?: string | null;
  spotify_uri?: string | null;
  spotify_album?: string | null;
  spotify_duration_ms?: number | null;
  spotify_canonical_title?: string | null;
  spotify_canonical_artist?: string | null;
  lyrics_source: string;
  lyrics_confidence: number;
  lyrics_needs_review: number;
  lyrics_fetched_at?: string | null;
  created_by: string;
  created_by_name: string;
  is_public: number;
  public_requested: number;
  created_at: string;
  updated_at: string;
}

/** Song detail as returned by the API: DB model minus internal `created_by`, plus per-user permissions. */
export type SongData = Omit<Song, 'created_by'> & { permissions?: { can_edit: boolean; guest_practice?: boolean } };

export interface FuriganaSegment {
  text: string;
  reading: string;
  /**
   * Issue #286: morphological part of speech of this token (`kuromoji`'s
   * `pos`, e.g. `助詞`), captured at tokenization time. Optional because
   * annotations persisted before this field existed have no part of speech;
   * a missing value simply means "unknown" and keeps the literal reading.
   */
  pos?: string;
  /** Adjacent part of the preceding tokenizer word after splitting kanji/okurigana. */
  joinPrev?: boolean;
}

export interface FuriganaLine {
  segments: FuriganaSegment[];
}

export type ReadingMode = 'original' | 'furigana';
export type ReadingScheme = 'ja-kana' | 'yue-jyutping';

/** Serialized cover palette as stored in the DB / API (snake_case field). */
export interface CoverColorJson {
  r: number;
  g: number;
  b: number;
}
export interface CoverPaletteJson {
  primary: CoverColorJson;
  secondary: CoverColorJson;
  tertiary: CoverColorJson;
}

export interface SongListItem {
  id: string;
  title: string;
  artist: string;
  created_by_name: string;
  is_public: number;
  public_requested: number;
  cover_url?: string | null;
  spotify_track_id?: string | null;
  spotify_album?: string | null;
  /** Artist-detail metadata. null means unknown; omitted on older/list APIs. */
  spotify_duration_ms?: number | null;
  has_lyrics?: boolean | null;
  has_synced_timeline?: boolean | null;
  has_furigana?: boolean | null;
  has_translation?: boolean | null;
  lyrics_translation_lang?: string | null;
  /** Current user's favorite existence (including classified favorites); null for guests. */
  favorited?: boolean | null;
  /** ISSUE #475: derived romanized/translated lyric text for search only; never rendered. */
  search_text?: string | null;
  /** ISSUE #610: original spelling of each indexed lyric line, paired with its folded form for display snippets. */
  search_lines?: Array<{ text: string; folded: string }> | null;
  /** ISSUE #628: trusted romaji aliases for search only; never rendered. */
  search_aliases?: string[] | null;
  created_at: string;
  updated_at: string;
  /**
   * Issue #323: quality-gate flag written by the lyrics fetcher
   * (`lyrics-hit.ts` → `playlist-import.ts`). `1` means the lyrics match was
   * low-confidence / duration-conflicting, so the home list can surface the
   * same "needs review" badge the admin list uses.
   */
  lyrics_needs_review?: number;
  /** Issue #502: why an empty song has no lyrics, surfaced on list cards. */
  empty_lyrics_reason?: 'never-fetched' | 'not-found';
  /** Issue #462: server-authoritative edit permission for this list row. */
  can_edit?: boolean;
}

/** Song list item as used by the home page (same shape as SongListItem). */
export type SongItem = SongListItem;
