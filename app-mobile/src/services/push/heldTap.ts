/**
 * #4931 — a tap is never lost. When the app cannot open it yet (closed, start-up
 * failed, signed out, sign-up unfinished) it is kept for 24 hours, with the
 * notification id and the person it was for, and opened once after sign-in or
 * sign-up. A different person signing in drops it.
 *
 * Every read and write runs on one queue behind the stored value, so a tap that
 * arrives before storage has been read is never overwritten (hydration gate).
 *
 * The keys are deliberately outside the private-key sweep prefixes: the held tap
 * follows its own rule (see `clearOnSignOut`).
 *
 * Import-free so it runs under node:test.
 */
export const HELD_TAP_KEY = 'push.heldTap.v1';
export const LAST_PERSON_KEY = 'push.lastPerson.v1';
export const HELD_TAP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface TapStorage {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<unknown>;
  removeItem: (key: string) => Promise<unknown>;
}

export interface HeldTap {
  data: Record<string, unknown>;
  notificationId: string | null;
  /** The person it was for; null when nobody has signed in on this phone. */
  forUserId: string | null;
  /** They were signed in when it was held (their sign-out clears it). */
  heldSignedIn: boolean;
  actionId: string | null;
  heldAt: number;
}

/** The person the server sent this push to; null on pushes sent before it said so. */
export function recipientOf(data: Record<string, unknown>): string | null {
  return typeof data.recipientId === 'string' && data.recipientId.length > 0 ? data.recipientId : null;
}

function parseHeld(raw: string | null): HeldTap | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<HeldTap> | null;
    if (!value || typeof value.heldAt !== 'number' || !value.data || typeof value.data !== 'object') return null;
    return {
      data: value.data,
      notificationId: typeof value.notificationId === 'string' ? value.notificationId : null,
      forUserId: typeof value.forUserId === 'string' ? value.forUserId : null,
      heldSignedIn: value.heldSignedIn === true,
      actionId: typeof value.actionId === 'string' ? value.actionId : null,
      heldAt: value.heldAt,
    };
  } catch {
    return null;
  }
}

export function createHeldTapStore(storage: TapStorage, now: () => number = Date.now) {
  let queue: Promise<unknown> = Promise.resolve();
  const run = <T>(work: () => Promise<T>, fallback: T): Promise<T> => {
    const next = queue.then(work).catch((error: unknown) => {
      console.warn('[push] held tap storage failed:', error instanceof Error ? error.message : 'unknown');
      return fallback;
    });
    queue = next;
    return next;
  };

  return {
    rememberPerson: (userId: string): Promise<void> =>
      run(async () => { await storage.setItem(LAST_PERSON_KEY, userId); }, undefined),

    hold: (tap: { data: Record<string, unknown>; signedInUserId: string | null; actionId?: string | null }): Promise<void> =>
      run(async () => {
        const forUserId = recipientOf(tap.data) ?? tap.signedInUserId ?? (await storage.getItem(LAST_PERSON_KEY));
        const notificationId = tap.data.notificationId;
        const held: HeldTap = {
          data: tap.data,
          notificationId: typeof notificationId === 'string' ? notificationId : null,
          forUserId,
          heldSignedIn: tap.signedInUserId !== null,
          actionId: tap.actionId ?? null,
          heldAt: now(),
        };
        await storage.setItem(HELD_TAP_KEY, JSON.stringify(held));
      }, undefined),

    /**
     * Once: the tap is removed before it is returned. Null when there is none,
     * it is older than 24 hours, or it was for someone else.
     */
    take: (userId: string): Promise<HeldTap | null> =>
      run(async () => {
        const held = parseHeld(await storage.getItem(HELD_TAP_KEY));
        await storage.removeItem(HELD_TAP_KEY);
        if (!held) return null;
        if (now() - held.heldAt > HELD_TAP_MAX_AGE_MS) return null;
        if (held.forUserId !== null && held.forUserId !== userId) return null;
        // An unknown recipient never gets a button action done for them.
        return held.forUserId === null ? { ...held, actionId: null } : held;
      }, null),

    /** A person signing out takes the tap they were holding with them. */
    clearOnSignOut: (userId: string): Promise<void> =>
      run(async () => {
        const held = parseHeld(await storage.getItem(HELD_TAP_KEY));
        if (held && held.heldSignedIn && held.forUserId === userId) await storage.removeItem(HELD_TAP_KEY);
      }, undefined),
  };
}

export type HeldTapStore = ReturnType<typeof createHeldTapStore>;
