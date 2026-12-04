export interface SongPrefill {
  title: string;
  artist: string;
  spotifyTrackId?: string;
  spotifyUri?: string;
  spotifyAlbum?: string;
  spotifyDurationMs?: number;
  coverUrl?: string;
}

interface ImportErrorPayload {
  error?: unknown;
  manual_create?: {
    title?: unknown;
    artist?: unknown;
    spotify_track_id?: unknown;
    spotify_uri?: unknown;
    spotify_album?: unknown;
    spotify_duration_ms?: unknown;
    cover_url?: unknown;
  };
}

const SPOTIFY_TRACK_ID_PATTERN = /^[A-Za-z0-9]{22}$/;

/**
 * Extract a Spotify track id from a shared URL/URI. Accepts the canonical
 * `open.spotify.com/track/<id>` link (with optional query/hash and locale
 * segment) plus `spotify:track:<id>`; anything else is deliberately ignored so
 * arbitrary share targets can never be treated as a Spotify track.
 */
export function parseSpotifyTrackId(value: string | null | undefined): string | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;

  const uri = /^spotify:track:([^?\s]+)/i.exec(raw);
  if (uri) {
    const id = uri[1].split('?')[0];
    return SPOTIFY_TRACK_ID_PATTERN.test(id) ? id : undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
  if (parsed.hostname.toLowerCase() !== 'open.spotify.com') return undefined;
  const match = /^\/(?:intl-[a-z]{2}\/|[a-z]{2}\/[a-z]{2}\/)?track\/([^/]+)\/?$/i.exec(parsed.pathname);
  if (!match) return undefined;
  try {
    const id = decodeURIComponent(match[1]);
    return SPOTIFY_TRACK_ID_PATTERN.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** Candidates from Web Share Target fields, in priority order. */
function shareTargetUrls(params: { get(name: string): string | null }): string[] {
  const url = params.get('url')?.trim() || '';
  const text = params.get('text')?.trim() || '';
  return [url, text, ...(text.match(/https?:\/\/\S+/g) ?? [])];
}

function appendText(params: URLSearchParams, key: string, value?: string | null) {
  const normalized = value?.trim();
  if (normalized) params.set(key, normalized);
}

export function buildNewSongUrl(prefill: SongPrefill): string {
  const params = new URLSearchParams();
  appendText(params, 'title', prefill.title);
  appendText(params, 'artist', prefill.artist);
  appendText(params, 'spotify_track_id', prefill.spotifyTrackId);
  appendText(params, 'spotify_uri', prefill.spotifyUri);
  appendText(params, 'spotify_album', prefill.spotifyAlbum);
  if (Number.isFinite(prefill.spotifyDurationMs) && (prefill.spotifyDurationMs ?? 0) > 0) {
    params.set('spotify_duration_ms', String(Math.round(prefill.spotifyDurationMs!)));
  }
  appendText(params, 'cover_url', prefill.coverUrl);
  const query = params.toString();
  return query ? `/songs/new?${query}` : '/songs/new';
}

export function buildManualCreateUrl(payload: ImportErrorPayload): string | undefined {
  // No candidate at all, or the only candidate fell below the quality floor —
  // either way let the user create the song manually instead of being stuck.
  if ((payload.error !== 'lyrics_not_found' && payload.error !== 'lyrics_rejected') || !payload.manual_create) return undefined;
  const data = payload.manual_create;
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  if (!title) return undefined;
  return buildNewSongUrl({
    title,
    artist: typeof data.artist === 'string' ? data.artist : '',
    spotifyTrackId: typeof data.spotify_track_id === 'string' ? data.spotify_track_id : undefined,
    spotifyUri: typeof data.spotify_uri === 'string' ? data.spotify_uri : undefined,
    spotifyAlbum: typeof data.spotify_album === 'string' ? data.spotify_album : undefined,
    spotifyDurationMs: typeof data.spotify_duration_ms === 'number' ? data.spotify_duration_ms : undefined,
    coverUrl: typeof data.cover_url === 'string' ? data.cover_url : undefined,
  });
}

export function readSongPrefill(params: { get(name: string): string | null }): SongPrefill {
  const duration = Number(params.get('spotify_duration_ms'));
  const explicitTrackId = params.get('spotify_track_id')?.trim() || undefined;
  // Internal prefill links carry the id explicitly; share targets only have
  // title/text/url, so derive the track id from the shared link as a fallback.
  const sharedTrackId = explicitTrackId
    ? undefined
    : shareTargetUrls(params).map(parseSpotifyTrackId).find(Boolean);
  const spotifyTrackId = explicitTrackId ?? sharedTrackId;
  // A share target's "title" can itself be the shared URL (desktop Chrome
  // often sends no separate title), so fall back to the text field then the
  // Spotify link when the title carries no human-readable text.
  const text = params.get('text')?.trim() || '';
  const titleParam = params.get('title')?.trim() || '';
  const looksLikeUrl = (value: string) => /^(?:https?:\/\/|spotify:)/i.test(value);
  const humanTitle = looksLikeUrl(titleParam)
    ? (looksLikeUrl(text) ? '' : text)
    : titleParam;
  const sharedTitle = humanTitle || text.replace(/https?:\/\/\S+/g, '').trim();
  const title = sharedTitle || (spotifyTrackId || '');
  // Only split for Web Share Target requests (the `text`/`url` fields are
  // unique to them), never for internal prefill links that already carry a
  // deliberately chosen title.
  const isShareTarget = !!(params.get('text')?.trim() || params.get('url')?.trim());
  const splitTitle = isShareTarget && !params.get('artist')?.trim() ? splitSharedTitle(title) : { title, artist: '' };
  return {
    // Shared titles are usually "<song> - <artist>"; explicit `artist` prefill
    // always wins so internal links never lose their metadata.
    title: params.get('artist')?.trim() ? title : splitTitle.title,
    artist: params.get('artist')?.trim() || splitTitle.artist,
    spotifyTrackId,
    spotifyUri: params.get('spotify_uri')?.trim() || (spotifyTrackId ? `spotify:track:${spotifyTrackId}` : undefined),
    spotifyAlbum: params.get('spotify_album')?.trim() || undefined,
    spotifyDurationMs: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : undefined,
    coverUrl: params.get('cover_url')?.trim() || undefined,
  };
}

function splitSharedTitle(value: string): { title: string; artist: string } {
  const match = /^(.+?)\s+[-–—]\s+(.+)$/.exec(value);
  if (!match) return { title: value, artist: '' };
  return { title: match[1].trim(), artist: match[2].trim() };
}
