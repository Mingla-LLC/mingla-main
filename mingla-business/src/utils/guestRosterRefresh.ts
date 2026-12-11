/**
 * issue #3281 — one owner for "when does the live guest roster reload".
 *
 * Before this, the roster reloaded every 15 s AND on every change event, each
 * time from the first page: at a busy door (a scan or a sale every second or
 * two) that was a full server rebuild per event, back to back, and it threw
 * away every page the host had loaded with "Load more guests".
 *
 * The rule now:
 *   * Requests are coalesced: the first one starts a short wait (`debounceMs`);
 *     more requests inside it extend the wait, but never past `maxWaitMs` from
 *     the first, so a steady stream still refreshes.
 *   * Only one refresh runs at a time. A request that arrives while one is
 *     running is remembered and runs once after it, never in parallel.
 *   * After a refresh, the next one waits at least `minGapMs`, or twice as
 *     long as the last refresh took when that is longer, so a slow roster
 *     (a big event, many loaded pages) cannot keep the server busy.
 *   * `flush()` (pull to refresh, the Refresh button, coming back to the
 *     screen) skips the wait but still never overlaps a running refresh.
 *
 * Pure: no React, no timers of its own beyond the injected clock, so it is
 * tested with fake timers rather than by reading the screen's source.
 */

export interface GuestRosterRefreshOptions {
  /** Runs one refresh. Its promise settles when the refresh is done. */
  run: () => Promise<unknown>;
  debounceMs?: number;
  maxWaitMs?: number;
  minGapMs?: number;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface GuestRosterRefresher {
  /** Ask for a refresh soon (a change event, the poll). */
  request: () => void;
  /** Refresh as soon as nothing else is running (a person asked for it). */
  flush: () => void;
  /** Stop: no timer survives, no further refresh starts. */
  dispose: () => void;
}

export const GUEST_ROSTER_REFRESH_DEFAULTS = {
  debounceMs: 1_500,
  maxWaitMs: 5_000,
  minGapMs: 5_000,
} as const;

export function createGuestRosterRefresher(
  options: GuestRosterRefreshOptions,
): GuestRosterRefresher {
  const debounceMs = options.debounceMs ?? GUEST_ROSTER_REFRESH_DEFAULTS.debounceMs;
  const maxWaitMs = options.maxWaitMs ?? GUEST_ROSTER_REFRESH_DEFAULTS.maxWaitMs;
  const minGapMs = options.minGapMs ?? GUEST_ROSTER_REFRESH_DEFAULTS.minGapMs;
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
  const clearTimer = options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let timer: unknown = null;
  let firstRequestAt: number | null = null;
  let running = false;
  let pendingAfterRun = false;
  let nextAllowedAt = 0;
  let disposed = false;

  const cancelTimer = (): void => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  const start = (): void => {
    if (disposed) return;
    cancelTimer();
    firstRequestAt = null;
    running = true;
    const startedAt = now();
    const finish = (): void => {
      running = false;
      nextAllowedAt = now() + Math.max(minGapMs, 2 * (now() - startedAt));
      if (pendingAfterRun && !disposed) {
        pendingAfterRun = false;
        schedule(false);
      }
    };
    // A failed refresh is the query's own error state (the screen shows it);
    // the scheduler only needs to know it has finished. A run that throws
    // before returning its promise finishes too, so live refresh never stops.
    let pending: Promise<unknown>;
    try {
      pending = Promise.resolve(options.run());
    } catch (error) {
      pending = Promise.reject(error);
    }
    pending.then(finish, finish);
  };

  const schedule = (immediate: boolean): void => {
    if (disposed) return;
    if (running) {
      pendingAfterRun = true;
      return;
    }
    const at = now();
    if (firstRequestAt === null) firstRequestAt = at;
    const due = immediate
      ? at
      : Math.min(at + debounceMs, firstRequestAt + maxWaitMs);
    const wait = Math.max(0, due - at, immediate ? 0 : nextAllowedAt - at);
    cancelTimer();
    if (wait === 0) {
      start();
      return;
    }
    timer = setTimer(() => {
      timer = null;
      start();
    }, wait);
  };

  return {
    request: () => schedule(false),
    flush: () => schedule(true),
    dispose: () => {
      disposed = true;
      cancelTimer();
    },
  };
}
