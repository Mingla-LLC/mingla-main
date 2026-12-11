import { createContext, useRef } from 'react';
import { create } from 'zustand';

/**
 * #4832 — THE one owner of "which native surface is on top, and does the deck
 * own touch". Client UI state only (Constitution rule 5).
 *
 * Writers (exactly two kinds):
 *  - `NativeModalLifecycleAdapter` (BaseBottomSheet.tsx) for every RN-Modal
 *    sheet and the review prompt: requested on the committed open, shown on
 *    the native show, closing on the committed close, removed on the native
 *    dismiss. No call site registers by hand.
 *  - `UnifiedShareProvider.openContentShare`, which requests `share-sheet`
 *    synchronously before `setVisible(true)` (the adapter adopts the entry).
 *
 * A native window can never pass a touch through, so a surface stops covering
 * the deck the moment its close is COMMITTED (`closing` does not cover); it
 * keeps the iOS presentation slot until its native dismiss (`closing` holds).
 */
export type SurfacePhase = 'requested' | 'shown' | 'suspended' | 'closing';
export type SurfaceEntry = {
  readonly id: string;
  readonly phase: SurfacePhase;
  readonly since: number;
  /** A `requested` entry that never showed within the timeout stops covering. */
  readonly stale?: boolean;
  /**
   * A `suspended` entry whose native window has not dismissed yet. It still
   * holds the iOS presentation slot (a window is physically up), so a waiting
   * presenter (the review prompt, #4381) does not race the dismiss.
   */
  readonly windowUp?: boolean;
};

/** Same bound as #4381's presentation waits. */
export const NATIVE_SURFACE_TIMEOUT_MS = 1500;

export type NativeSurfaceState = {
  entries: readonly SurfaceEntry[];
  /** Open (or re-open) a surface: `requested`. Idempotent for an entry already requested or shown. */
  request: (id: string) => void;
  /** Native show: `shown` (also revives a stale request). */
  markShown: (id: string) => void;
  /** Committed close: `closing`, or `suspended` while the surface still covers (it stepped aside). */
  markHidden: (id: string, coverWhileHidden: boolean) => void;
  /** Native dismiss: removed, unless it still covers while hidden (then `suspended`). */
  markDismissed: (id: string, coverWhileHidden: boolean) => void;
  /** A suspended surface stops covering: removed. Any other phase is untouched. */
  releaseSuspended: (id: string) => void;
  /** Unmount, or a watchdog: removed whatever its phase. */
  remove: (id: string) => void;
};

type EntriesState = Pick<NativeSurfaceState, 'entries'>;

/** The deck owns touch only when nothing is requested (and live), shown or suspended. */
export const isDeckCovered = (s: EntriesState): boolean =>
  s.entries.some((entry) =>
    (entry.phase === 'requested' && entry.stale !== true) || entry.phase === 'shown' || entry.phase === 'suspended');

/** A native window other than `id` is physically up (shown, or not yet dismissed). */
export const isSlotHeldByOther = (s: EntriesState, id: string): boolean =>
  s.entries.some((entry) => entry.id !== id
    && (entry.phase === 'shown' || entry.phase === 'closing' || (entry.phase === 'suspended' && entry.windowUp === true)));

/** Another surface is about to present (a live request), so a waiting presenter must not race it. */
export const isRequestPendingForOther = (s: EntriesState, id: string): boolean =>
  s.entries.some((entry) => entry.id !== id && entry.phase === 'requested' && entry.stale !== true);

/** Logs and debugging only. */
export const topSurface = (s: EntriesState): string => {
  for (let index = s.entries.length - 1; index >= 0; index -= 1) {
    const entry = s.entries[index];
    if ((entry.phase === 'requested' && entry.stale !== true) || entry.phase === 'shown') return entry.id;
  }
  return 'deck';
};

/** A native window is up or on its way (shown, closing, or a live request). */
export const isAnyWindowUp = (s: EntriesState): boolean =>
  s.entries.some((entry) => entry.phase === 'shown' || entry.phase === 'closing' || (entry.phase === 'requested' && entry.stale !== true));

export const hasSurfaceEntry = (s: EntriesState, id: string): boolean => s.entries.some((entry) => entry.id === id);
export const surfacePhaseOf = (s: EntriesState, id: string): SurfacePhase | null =>
  s.entries.find((entry) => entry.id === id)?.phase ?? null;

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const disarm = (id: string): void => {
  const timer = timers.get(id);
  if (timer !== undefined) clearTimeout(timer);
  timers.delete(id);
};

export const useNativeSurfaceStore = create<NativeSurfaceState>((set, get) => {
  const replace = (id: string, next: SurfaceEntry | null): void => {
    set((s) => {
      const index = s.entries.findIndex((entry) => entry.id === id);
      if (next === null) {
        return index < 0 ? s : { entries: s.entries.filter((entry) => entry.id !== id) };
      }
      if (index < 0) return { entries: [...s.entries, next] };
      const entries = s.entries.slice();
      entries[index] = next;
      return { entries };
    });
  };
  // Watchdogs (Constitution rule 3): no entry can cover or hold forever.
  const armRequested = (id: string, since: number): void => {
    disarm(id);
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      const entry = get().entries.find((item) => item.id === id);
      if (!entry || entry.phase !== 'requested' || entry.since !== since) return;
      console.warn('[native-surface] show timeout', id);
      replace(id, { ...entry, stale: true });
    }, NATIVE_SURFACE_TIMEOUT_MS));
  };
  const armClosing = (id: string, since: number): void => {
    disarm(id);
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      const entry = get().entries.find((item) => item.id === id);
      if (!entry || entry.phase !== 'closing' || entry.since !== since) return;
      console.warn('[native-surface] dismiss timeout', id);
      replace(id, null);
    }, NATIVE_SURFACE_TIMEOUT_MS));
  };

  return {
    entries: [],
    request: (id) => {
      const entry = get().entries.find((item) => item.id === id);
      if (entry && (entry.phase === 'shown' || (entry.phase === 'requested' && entry.stale !== true))) return;
      const since = Date.now();
      replace(id, { id, phase: 'requested', since });
      armRequested(id, since);
    },
    markShown: (id) => {
      if (!get().entries.some((item) => item.id === id)) return;
      disarm(id);
      replace(id, { id, phase: 'shown', since: Date.now() });
    },
    markHidden: (id, coverWhileHidden) => {
      if (!get().entries.some((item) => item.id === id)) return;
      const since = Date.now();
      if (coverWhileHidden) {
        disarm(id);
        const current = get().entries.find((item) => item.id === id);
        // Only a window that was actually shown is still physically up.
        replace(id, { id, phase: 'suspended', since, windowUp: current?.phase === 'shown' || current?.phase === 'closing' });
        return;
      }
      replace(id, { id, phase: 'closing', since });
      armClosing(id, since);
    },
    markDismissed: (id, coverWhileHidden) => {
      if (!get().entries.some((item) => item.id === id)) return;
      disarm(id);
      replace(id, coverWhileHidden ? { id, phase: 'suspended', since: Date.now() } : null);
    },
    releaseSuspended: (id) => {
      const entry = get().entries.find((item) => item.id === id);
      if (!entry || entry.phase !== 'suspended') return;
      disarm(id);
      replace(id, null);
    },
    remove: (id) => {
      disarm(id);
      replace(id, null);
    },
  };
});

/**
 * #4832 R-2 (I-4832-NO-UNMOUNT-WHILE-PRESENTED) — keep rendering the last
 * non-null `value` while `surfaceId` still has an entry (any phase), so a parent
 * that clears its card in the same commit as `visible=false` cannot unmount a
 * presented RN Modal. Dropped once the entry is removed (native dismiss or
 * watchdog). The same object reference is returned, so memoised children do not
 * re-render. `retaining` is true while the parent has already let go.
 */
export function useRetainedWhilePresented<T>(value: T | null | undefined, surfaceId: string): { value: T | null; retaining: boolean } {
  const registered = useNativeSurfaceStore((s) => hasSurfaceEntry(s, surfaceId));
  const lastRef = useRef<T | null>(value ?? null);
  if (value !== null && value !== undefined) lastRef.current = value;
  else if (!registered) lastRef.current = null;
  const current = value ?? lastRef.current;
  return { value: current, retaining: (value === null || value === undefined) && current !== null };
}

/**
 * #4832 (I-4832-NO-NAVIGATE-UNDER-CLOSING-WINDOW) — run `run` once the native
 * windows that are up now have gone. A handler that closes a sheet and then
 * navigates (opens an overlay that replaces the tabs, replaces the screen) must
 * not unmount the sheet's host while its window is still presented. The
 * windows up at the call (requested, shown or closing) are snapshotted; `run`
 * fires once none of them is still requested, shown or closing (removed, or
 * only suspended), checked no earlier than the next macrotask so the close has
 * committed. Bounded by NATIVE_SURFACE_TIMEOUT_MS: a window that is not closing
 * (or never reports its dismiss) delays the navigation by at most that.
 */
export function runAfterClosingWindowsGone(run: () => void): void {
  const up = new Set(
    useNativeSurfaceStore.getState().entries
      .filter((entry) => entry.phase === 'requested' || entry.phase === 'shown' || entry.phase === 'closing')
      .map((entry) => entry.id),
  );
  const stillUp = (state: EntriesState): boolean => state.entries.some((entry) => up.has(entry.id)
    && (entry.phase === 'shown' || entry.phase === 'closing' || (entry.phase === 'requested' && entry.stale !== true)));
  let done = false;
  let unsubscribe: (() => void) | null = null;
  let backstop: ReturnType<typeof setTimeout> | null = null;
  const finish = (): void => {
    if (done) return;
    done = true;
    unsubscribe?.();
    if (backstop !== null) clearTimeout(backstop);
    run();
  };
  setTimeout(() => {
    if (done) return;
    if (!stillUp(useNativeSurfaceStore.getState())) {
      finish();
      return;
    }
    unsubscribe = useNativeSurfaceStore.subscribe((state) => {
      if (!stillUp(state)) finish();
    });
    backstop = setTimeout(finish, NATIVE_SURFACE_TIMEOUT_MS);
  }, 0);
}

/**
 * #4832 (I-4832-NO-CONDITIONAL-NATIVE-SURFACE-MOUNT): the last non-null value
 * ever seen. A host of a plain RN Modal that has no store entry mounts the
 * window while this is non-null, so once mounted it stays mounted (hidden
 * windows render nothing) and `visible` carries the live condition: a condition
 * that flips while the window is up closes it instead of unmounting it.
 */
export function useLatchedValue<T>(value: T | null | undefined): T | null {
  const lastRef = useRef<T | null>(null);
  if (value !== null && value !== undefined) lastRef.current = value;
  return lastRef.current;
}

/**
 * #4832 rework 8 (D1) — true while the native window that encloses this
 * subtree (a full-screen RN Modal such as the collab deck) is closing. iOS
 * presents a sheet inside such a window FROM that window, so the window must
 * not be dismissed while a sheet it presents is still up: dismissing a
 * presenter whose child is still presented (or still dismissing) dismisses the
 * child only and leaves the presenter on screen with nothing in it, which
 * swallows every tap until the app is killed. A sheet that reads true here
 * commits `visible=false` at once; the enclosing window holds itself open with
 * `runAfterClosingWindowsGone` until those windows have natively gone.
 */
export const EnclosingWindowClosingContext = createContext(false);

/** React: does a native surface cover the deck right now? */
export const useIsDeckCovered = (): boolean => useNativeSurfaceStore(isDeckCovered);

/** Test seam: forget every entry and timer. */
export function resetNativeSurfaceStoreForTests(): void {
  for (const id of Array.from(timers.keys())) disarm(id);
  useNativeSurfaceStore.setState({ entries: [] });
}
