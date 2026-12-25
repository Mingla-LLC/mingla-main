/**
 * #5022 — is loyalty on for this event, for whoever is holding this phone?
 * Nothing the app already has says so for door staff, so it's asked once per
 * event, only while a checked-in guest is on screen, and never per guest. A
 * guest card that opened already answers it.
 */
import { supabase } from "../../../services/supabase";

/** Nobody has this id. With loyalty on the answer is "not here"; off, it's an empty card. */
const NOBODY = "person:00000000-0000-0000-0000-000000000000";
/** A "no", or no answer, is asked again after this. */
const ASK_AGAIN_MS = 60_000;

const on = new Set<string>();
const askedAt = new Map<string, number>();
const listeners = new Set<() => void>();

export const isLoyaltyOn = (eventId: string): boolean => on.has(eventId);

export function watchLoyaltyOn(changed: () => void): () => void {
  listeners.add(changed);
  return () => {
    listeners.delete(changed);
  };
}

export function noteLoyaltyOn(eventId: string): void {
  if (on.has(eventId)) return;
  on.add(eventId);
  listeners.forEach((changed) => changed());
}

/** Never throws, and never says yes unless the server did. */
export async function askLoyaltyOn(eventId: string): Promise<void> {
  if (on.has(eventId) || Date.now() - (askedAt.get(eventId) ?? -ASK_AGAIN_MS) < ASK_AGAIN_MS) return;
  askedAt.set(eventId, Date.now());
  try {
    const { data } = await supabase.rpc("loyalty_door_card", { p_event_id: eventId, p_ref: NOBODY });
    if ((data as { code?: unknown } | null)?.code === "not_here") noteLoyaltyOn(eventId);
  } catch {
    // The list is whole without the button.
  }
}
