/**
 * ISSUE #626 — coalesce the three "back to foreground" signals
 * (`visibilitychange`, `focus`, bfcache `pageshow`) into a single revalidation
 * per activation.
 *
 * The song detail loader used to call `load(true)` from each of those events.
 * The first started a request while the others queued a `foregroundPending`
 * round, so one return to the page could download the same song version two or
 * more times (twice per round when a translation language also refreshes the
 * default copy). The gate lets one foreground round through per activation.
 * Going to the background (`hidden` / `pagehide`) starts a new activation and
 * reopens it.
 *
 * A reconnect (`online`) is an independent, unconditional revalidation; it
 * calls `consume()` so a `focus`/`visible` arriving with it does not stack a
 * second round on top. Content freshness is unchanged — both returning and
 * reconnecting still revalidate once, and the offline-copy retry path is kept.
 */
export interface ForegroundCoalescer {
  /** Start a new activation, reopening the single-round gate. */
  background(): void;
  /**
   * Claim the round for this activation. Returns true once per activation;
   * later foreground events in the same activation return false.
   */
  claim(): boolean;
  /**
   * Mark the activation handled by a non-foreground trigger (reconnect).
   * Subsequent `claim()` calls in this activation return false.
   */
  consume(): void;
}

export function createForegroundCoalescer(): ForegroundCoalescer {
  let handled = false;
  return {
    background() {
      handled = false;
    },
    claim() {
      const first = !handled;
      handled = true;
      return first;
    },
    consume() {
      handled = true;
    },
  };
}
