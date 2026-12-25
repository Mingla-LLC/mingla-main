/**
 * #5022 — is loyalty on for this event, for whoever is holding this phone?
 * Nothing the app already has says so for door staff, so it's asked once per
 * event, only while a checked-in guest is on screen, and never per guest. A
 * guest card that opened already answers it.
 */
import { supabase } from "../../../services/supabase";
import { registerSignOutCleanup } from "../../../utils/signOutCleanups";

/** Nobody has this id. With loyalty on the answer is "not here"; off, it's an empty card. */
const NOBODY = "person:00000000-0000-0000-0000-000000000000";
/** A "no", or no answer, is asked again after this. */
export const ASK_AGAIN_MS = 60_000;

const on = new Set<string>();
/** Events where the server has said yes or no. */
const answered = new Set<string>();
const askedAt = new Map<string, number>();
const listeners = new Set<() => void>();
/** Goes up at each sign-out, so an answer for the last person is dropped. */
let person = 0;

export const isLoyaltyOn = (eventId: string): boolean => on.has(eventId);

export function watchLoyaltyOn(changed: () => void): () => void {
  listeners.add(changed);
  return () => {
    listeners.delete(changed);
  };
}

function note(eventId: string, isOn: boolean): void {
  answered.add(eventId);
  if (on.has(eventId) === isOn) return;
  if (isOn) on.add(eventId);
  else on.delete(eventId);
  listeners.forEach((changed) => changed());
}
export const noteLoyaltyOn = (eventId: string): void => note(eventId, true);

registerSignOutCleanup(() => {
  person += 1;
  on.clear();
  answered.clear();
  askedAt.clear();
  listeners.forEach((changed) => changed());
});

async function ask(eventId: string): Promise<void> {
  const asker = person;
  askedAt.set(eventId, Date.now());
  try {
    const { data } = await supabase.rpc("loyalty_door_card", { p_event_id: eventId, p_ref: NOBODY });
    const answer = data as { ok?: unknown; code?: unknown } | null;
    if (asker !== person || answer === null || typeof answer !== "object" || answer.code === "busy") return;
    if (answer.ok === true || typeof answer.code === "string") note(eventId, answer.code === "not_here");
  } catch {
    // The list is whole without the button.
  }
}

/**
 * Never throws, and never says yes unless the server did. False: nobody has
 * answered yet, so it's worth asking again in a minute.
 */
export async function askLoyaltyOn(eventId: string): Promise<boolean> {
  const asked = askedAt.get(eventId);
  if (!on.has(eventId) && (asked === undefined || Date.now() - asked >= ASK_AGAIN_MS)) await ask(eventId);
  return answered.has(eventId);
}

/** A card came back empty: loyalty may have been switched off since it was asked. */
export async function checkLoyaltyStillOn(eventId: string): Promise<void> {
  if (on.has(eventId)) await ask(eventId);
}
