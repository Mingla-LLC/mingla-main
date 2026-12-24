/**
 * #4931 — a tap that cannot open yet (signed out, starting up, sign-up not
 * finished). Kept for 24 hours, and opened only for the person it was sent to.
 * Persisted, so reads wait for storage (the hydration gate): a tap is never
 * dropped or opened on the strength of an empty in-memory value.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";

import type { BusinessPushData } from "./businessNotificationRouting";
import type { PushRecipient } from "./pushOpen";
import { pushRecipientId } from "./pushTargets";

export const HELD_PUSH_KEY = "mingla-business.heldPushTap.v2";
export const LAST_PUSH_USER_KEY = "mingla-business.lastPushUser.v1";
export const HELD_PUSH_TTL_MS = 24 * 60 * 60 * 1000;

export interface HeldPushTap {
  data: BusinessPushData;
  heldAt: number;
  /** Who the push names; else the signed-in (or last signed-in) person. */
  userId: string | null;
}

/** Pure: may this held tap open for `userId` now? */
export function heldTapAllowed(
  held: HeldPushTap,
  userId: string,
  recipient: PushRecipient,
  now: number,
): boolean {
  if (!(now - held.heldAt >= 0 && now - held.heldAt <= HELD_PUSH_TTL_MS)) return false;
  const addressee = pushRecipientId(held.data);
  if (addressee !== null) return addressee === userId;
  // The inbox row is the proof; without it, the person on this phone when tapped.
  if (recipient !== "unknown") return recipient === "mine";
  return held.userId === userId;
}

/** Every write and read runs in order behind the one before it. */
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  const next = queue.then(work).catch((error: unknown) => {
    console.warn("[heldPushTap] storage failed:", error);
    return fallback;
  });
  queue = next;
  return next;
}

/** Remember who is signed in, so a later signed-out tap knows whose push it is. */
export function rememberPushUser(userId: string): Promise<void> {
  return inOrder(() => AsyncStorage.setItem(LAST_PUSH_USER_KEY, userId), undefined);
}

export function holdPushTap(
  data: BusinessPushData,
  signedInUserId: string | null,
  now: number = Date.now(),
): Promise<void> {
  return inOrder(async () => {
    const userId =
      pushRecipientId(data) ?? signedInUserId ?? (await AsyncStorage.getItem(LAST_PUSH_USER_KEY));
    const held: HeldPushTap = { data, heldAt: now, userId };
    await AsyncStorage.setItem(HELD_PUSH_KEY, JSON.stringify(held));
  }, undefined);
}

/**
 * Take the held tap, once. Returns its data only when it is still fresh and
 * meant for `userId`; anything else is discarded.
 */
export function takeHeldPushTap(
  userId: string,
  recipient: (notificationId: string) => Promise<PushRecipient>,
  now: () => number = Date.now,
): Promise<BusinessPushData | null> {
  return inOrder(async () => {
    const raw = await AsyncStorage.getItem(HELD_PUSH_KEY);
    if (raw === null) return null;
    await AsyncStorage.removeItem(HELD_PUSH_KEY);
    const held = JSON.parse(raw) as HeldPushTap;
    if (typeof held?.data !== "object" || held.data === null) return null;
    const id = held.data.notificationId;
    const owner = typeof id === "string" && id.length > 0 ? await recipient(id) : "unknown";
    return heldTapAllowed(held, userId, owner, now()) ? held.data : null;
  }, null);
}
