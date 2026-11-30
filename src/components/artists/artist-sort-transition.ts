/** Switching the artist sort swaps the whole directory layout (letter index rail
 * + grouped grids vs a flat song-count grid). Cross-fade the two layouts through
 * the native view transition so the swap reads as one movement.
 *
 * The chosen path is published on `root` as `data-sort-motion` because the CSS
 * keyframe fallback must stay opt-in: gating it on `@supports` would only test
 * whether the *properties* parse, so a supporting browser that cannot run a
 * transition right now (or the caller opting out) would replay both animations.
 * Engines without the API, and reduced-motion users, commit synchronously. */
export function startArtistSortTransition(document: Document, root: Element | null, update: () => void): void {
  const window = document.defaultView;
  const reduceMotion = window?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const start = window && !reduceMotion && typeof document.startViewTransition === 'function'
    ? document.startViewTransition.bind(document)
    : null;
  root?.setAttribute('data-sort-motion', start ? 'native' : 'fallback');
  if (!start) {
    update();
    return;
  }
  start(update);
}
