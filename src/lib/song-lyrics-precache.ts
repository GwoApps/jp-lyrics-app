'use client';

/**
 * Offline precache for the song list (issue #588).
 *
 * The service worker already persists any `/api/songs/<id>` response it sees
 * under the account's identity-scoped cache. So "precache" here simply means
 * issuing that request while the card is on screen — no new cache format, no
 * cover bytes. The JSON body is never read; the worker clones it on the way
 * through and stores the copy.
 *
 * Everything here is deliberately conservative: at most one attempt per song
 * per page session, a small in-flight cap, no work at all when offline or in
 * Save-Data mode, and cards seen before the worker takes control are deferred
 * until it does (otherwise the traffic would cache nothing).
 */

/** LocalStorage key for the reader's "auto-cache lyrics" preference. */
export const AUTO_CACHE_LYRICS_LS_KEY = 'jplrc-auto-cache-lyrics';

/** Whether speculative lyric precaching is currently enabled. */
let precacheEnabled = true;

/**
 * Issue #707: a page can mount before the server preference is known. Hold
 * speculative requests until the preference has resolved so a saved `false`
 * never trails six first-screen prefetches. The default stays `true` when
 * there is no client document (SSR / direct helper use) and in unit tests.
 */
let firstScreenUnlocked = typeof window === 'undefined';

const AUTO_CACHE_EVENT = 'jplrc-auto-cache-lyrics-change';

/** Fire when the preference changes outside the library page (e.g. settings). */
export function broadcastPrecachingEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(AUTO_CACHE_EVENT, { detail: enabled }));
}

/**
 * Turn speculative precaching on/off. `false` is a hard stop: it drops every
 * queued id (including cards waiting for the worker) so turning the setting
 * off mid-session cannot drain a backlog of requests. Explicitly opening a song
 * never goes through this helper, so direct reads keep working.
 */
export function setPrecachingEnabled(enabled: boolean): void {
  precacheEnabled = enabled;
  if (!enabled) {
    queue.length = 0;
    waitingForController.clear();
  }
}

/**
 * Release the first-screen hold (issue #707). Called when the server settings
 * read settles; a `false` preference has already closed the switch, so no
 * speculative request slips through before the event is handled.
 */
export function unlockPrecachingForFirstScreen(): void {
  firstScreenUnlocked = true;
}

/** One attempt per song per page session: re-scrolling must not refetch. */
const attempted = new Set<string>();
/** A fast scroll can reveal many cards at once; keep the burst small. */
const MAX_IN_FLIGHT = 3;
/** Fetch slightly ahead of the viewport, not the whole list. */
export const PRECACHE_ROOT_MARGIN = '100px 0px';

let inFlight = 0;
const queue: string[] = [];

// The worker claims the page asynchronously on first install, so a card can
// scroll into view before there is a controller to persist its response. Keep
// those ids and retry them once control is acquired — still one fetch per song.
const waitingForController = new Set<string>();

if (typeof window !== 'undefined') {
  window.addEventListener(AUTO_CACHE_EVENT, (event: Event) => {
    setPrecachingEnabled((event as CustomEvent<boolean>).detail !== false);
  });
}

function onControllerChange() {
  if (!navigator.serviceWorker?.controller) return;
  for (const id of waitingForController) {
    attempted.add(id);
    queue.push(id);
  }
  waitingForController.clear();
  drain();
}

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
}

function precachingIsAllowed(): boolean {
  if (!precacheEnabled || !firstScreenUnlocked) return false;
  if (typeof navigator === 'undefined') return false;
  if (navigator.onLine === false) return false;
  // The offline copy is written by the worker's fetch handler. Without a
  // controller the request would only burn traffic and cache nothing.
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return false;
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData === true) return false;
  return true;
}

function drain() {
  while (inFlight < MAX_IN_FLIGHT && queue.length > 0) {
    const id = queue.shift()!;
    inFlight += 1;
    // Fire-and-forget: the body is intentionally left unread. The worker's
    // clone is cached independently of what this page does with the response.
    void fetch(`/api/songs/${encodeURIComponent(id)}`)
      .catch(() => {})
      .finally(() => {
        inFlight -= 1;
        drain();
      });
  }
}

/**
 * Ask the worker to keep one song's lyrics for offline reading.
 * Idempotent within a session and shared by the visible-range observer and
 * the card's hover prefetch, so the two paths can never double-fetch a song.
 */
export function precacheSongLyrics(id: string): void {
  if (!id || !precacheEnabled || !firstScreenUnlocked || attempted.has(id)) return;
  if (!precachingIsAllowed()) {
    // Only defer when the worker has not taken control yet. Offline and
    // Save-Data are hard stops — retrying them later would still waste traffic.
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (navigator.onLine !== false && connection?.saveData !== true) {
      waitingForController.add(id);
    }
    return;
  }
  attempted.add(id);
  queue.push(id);
  drain();
}

/**
 * Observe the song cards in `container` and precache each one as it enters the
 * visible range. Cards are unobserved after their first intersection, and the
 * whole observer is disconnected by the returned cleanup. `attempted` above
 * makes re-observing (filter changes, view-mode switches) free.
 *
 * Environments without IntersectionObserver are left untouched: the hover
 * prefetch still works there, and nothing is fetched speculatively.
 */
export function observeVisibleSongs(
  container: HTMLElement | null,
  onVisible: (id: string) => void,
): (() => void) | null {
  if (!container || typeof IntersectionObserver === 'undefined') return null;
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const id = (entry.target as HTMLElement).dataset.songCardId;
      if (!id) continue;
      observer.unobserve(entry.target);
      onVisible(id);
    }
  }, { rootMargin: PRECACHE_ROOT_MARGIN });
  container.querySelectorAll<HTMLElement>('[data-song-card-id]').forEach((element) => {
    if (element.dataset.songCardId) observer.observe(element);
  });
  return () => observer.disconnect();
}
