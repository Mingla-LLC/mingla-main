/**
 * #4928 S1 — Explorer's unfinished checkout start.
 *
 * When a signed-in buyer's ticket cart reaches its pay step with a paid cart, the server keeps
 * an unfinished-checkout record so the person can be reminded if they do not pay. Contact is
 * resolved on the server from the account (any contact sent from here would be ignored), the
 * cart is priced on the server, and the answer is the same whatever happened. Nothing is saved
 * while Mingla's checkout_recovery switch is off (the server decides).
 *
 * One key per event per cart attempt: the same key rides on the native ticket-checkout-create
 * body so the record moves to payment and closes when they pay; after a paid checkout the key is
 * cleared, so starting again is a new attempt.
 */
import { newUuid } from "../lib/secureId";
import { supabase } from "./supabase";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const keys = new Map<string, string>();

// Ids come only from lib/secureId (#4656). It throws `secure_random_unavailable` when the
// platform has no secure source; startUnfinished catches that and simply skips the capture.
const newKey = (): string => newUuid();

/** The attempt key for this event, made on first use. */
export const unfinishedKeyFor = (eventId: string): string => {
  const existing = keys.get(eventId);
  if (existing !== undefined) return existing;
  const key = newKey();
  keys.set(eventId, key);
  return key;
};

/** The key only when a start already ran for this event (forwarded on the create). */
export const peekUnfinishedKey = (eventId: string): string | undefined =>
  keys.get(eventId);

/** After a paid checkout: the next start is a new attempt. */
export const clearUnfinishedKey = (eventId: string): void => {
  keys.delete(eventId);
};

export interface StartUnfinishedInput {
  eventId: string;
  eventDateIds: readonly string[];
  lines: readonly { ticketTypeId: string; quantity: number }[];
}

/** Builds the request body. Exported for the contract test. */
export const buildStartUnfinishedBody = (
  input: StartUnfinishedInput,
  unfinishedKey: string,
): Record<string, unknown> => ({
  action: "save",
  eventId: input.eventId,
  unfinishedKey,
  cart: {
    lines: input.lines
      .filter((line) => line.quantity > 0)
      .map((line) => ({ ticketTypeId: line.ticketTypeId, quantity: line.quantity })),
    ...(input.eventDateIds.length > 0 ? { eventDateIds: [...input.eventDateIds] } : {}),
  },
  step: "payment",
  surface: "native",
});

/**
 * Starts (or refreshes) the record. Never throws: a failure only means this person is not
 * captured, and must never affect the checkout.
 */
export const startUnfinished = async (input: StartUnfinishedInput): Promise<boolean> => {
  if (!UUID_RE.test(input.eventId)) return false;
  let unfinishedKey: string;
  try {
    unfinishedKey = unfinishedKeyFor(input.eventId);
  } catch {
    return false; // no secure random source: skip the capture, never the checkout
  }
  const body = buildStartUnfinishedBody(input, unfinishedKey);
  if ((body.cart as { lines: unknown[] }).lines.length === 0) return false;
  try {
    const { error } = await supabase.functions.invoke("unfinished-checkout", { body });
    if (error) {
      console.warn("[unfinishedCheckout] start failed", error);
      return false;
    }
    return true;
  } catch (error) {
    console.warn("[unfinishedCheckout] start failed", error);
    return false;
  }
};
