/**
 * #4928 S1 — unfinished checkouts (buyer side).
 *
 * The buyer's cart and details are saved as they type on Your details, so a person who does not
 * pay can be reminded later (S2). Everything goes through the public `unfinished-checkout` edge
 * function; the server prices the cart and answers the same whatever happened, so nothing here
 * learns whether an email has bought or exists.
 *
 * Errors: `saveUnfinished` throws on a failed call (the hook retries in the background and never
 * blocks Continue); `isUnfinishedCheckoutEnabled` reads a failure as "off" so no tick ever claims a
 * save that is not happening.
 */
import { supabase } from "./supabase";

const FUNCTION_NAME = "unfinished-checkout";

export interface UnfinishedSaveInput {
  eventId: string;
  unfinishedKey: string;
  eventDateId: string | null;
  eventDateIds: readonly string[];
  lines: readonly { ticketTypeId: string; quantity: number }[];
  name?: string;
  email?: string;
  phone?: string;
  phoneCountry?: string;
  step: "details" | "payment";
  attributionClickId?: string | null;
  fbp?: string | null;
  fbc?: string | null;
  ttp?: string | null;
  scid?: string | null;
  adTrackingOptOut?: boolean;
}

export interface UnfinishedSaveAnswer {
  saved: true;
  id: string;
  adStart: { fire: boolean };
}

const clientTimeZone = (): string | null => {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === "string" && zone.length > 0 && zone.length <= 64
      ? zone
      : null;
  } catch {
    return null;
  }
};

/** Builds the request body. Exported for the contract test. */
export const buildUnfinishedSaveBody = (
  input: UnfinishedSaveInput,
): Record<string, unknown> => ({
  action: "save",
  eventId: input.eventId,
  unfinishedKey: input.unfinishedKey,
  ...(input.eventDateId !== null ? { eventDateId: input.eventDateId } : {}),
  cart: {
    lines: input.lines
      .filter((line) => line.quantity > 0)
      .map((line) => ({
        ticketTypeId: line.ticketTypeId,
        quantity: line.quantity,
      })),
    ...(input.eventDateIds.length > 0
      ? { eventDateIds: [...input.eventDateIds] }
      : {}),
  },
  ...(input.name !== undefined ? { name: input.name } : {}),
  ...(input.email !== undefined ? { email: input.email } : {}),
  ...(input.phone !== undefined ? { phone: input.phone } : {}),
  ...(input.phoneCountry !== undefined
    ? { phoneCountry: input.phoneCountry }
    : {}),
  step: input.step,
  surface: "web",
  clientTz: clientTimeZone(),
  ...(input.adTrackingOptOut === true
    ? { adTrackingOptOut: true }
    : {
        ...(input.attributionClickId ? { attributionClickId: input.attributionClickId } : {}),
        ...(input.fbp ? { fbp: input.fbp } : {}),
        ...(input.fbc ? { fbc: input.fbc } : {}),
        ...(input.ttp ? { ttp: input.ttp } : {}),
        ...(input.scid ? { scid: input.scid } : {}),
      }),
});

export const saveUnfinished = async (
  input: UnfinishedSaveInput,
): Promise<UnfinishedSaveAnswer> => {
  const { data, error } = (await supabase.functions.invoke(FUNCTION_NAME, {
    body: buildUnfinishedSaveBody(input),
  })) as { data: unknown; error: unknown };
  if (error !== null && error !== undefined) {
    throw new Error("unfinished_save_failed");
  }
  const answer = data as Partial<UnfinishedSaveAnswer> | null;
  if (answer === null || answer.saved !== true || typeof answer.id !== "string") {
    throw new Error("unfinished_save_failed");
  }
  return {
    saved: true,
    id: answer.id,
    adStart: { fire: answer.adStart?.fire === true },
  };
};

let enabledPromise: Promise<boolean> | null = null;

/** Whether Mingla's checkout_recovery switch is on. Read once per page session. */
export const isUnfinishedCheckoutEnabled = (): Promise<boolean> => {
  if (enabledPromise === null) {
    enabledPromise = (
      supabase.functions.invoke(FUNCTION_NAME, {
        body: { action: "enabled" },
      }) as Promise<{ data: unknown; error: unknown }>
    )
      .then(({ data, error }) =>
        error === null || error === undefined
          ? (data as { enabled?: unknown } | null)?.enabled === true
          : false,
      )
      .catch(() => false);
  }
  return enabledPromise;
};

/** Test seam: forget the cached switch. */
export const resetUnfinishedCheckoutEnabledCache = (): void => {
  enabledPromise = null;
};
