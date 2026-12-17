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
 *
 * Your details only. The Finish booking link (unfinishedResumeService) and the host's side
 * (unfinishedHostService) are separate modules loaded on intent, so none of this file reaches the
 * shared boot chunk (the business-web boot-payload gate).
 */
import { supabase } from "./supabase";
import {
  adPixelsReady,
  fireAdInitiateCheckout,
} from "../analytics/webAnalytics";
import { earlyCheckoutStartFired, markEarlyCheckoutStart } from "./unfinishedCheckoutTabState";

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

// ---- #4928 S5 — the early checkout start (D8-C, spec §4.6) ----------------------------------------

export { earlyCheckoutStartFired };

/**
 * Mingla's test-person rule as far as the browser can see it: the same name words as
 * `inbound_lead_is_test` and the same address rule as `admin_internal_email_rule`. The server
 * applies the full rule (it also knows staff accounts) before its own send.
 */
export const looksLikeTestCheckout = (name: string | null, email: string | null): boolean => {
  if (name !== null && /\b(test|testing|demo|example|asdf)\b/i.test(name)) return true;
  const address = (email ?? "").trim().toLowerCase();
  const at = address.lastIndexOf("@");
  if (at <= 0) return false;
  const local = address.slice(0, at);
  const domain = address.slice(at + 1);
  return (
    ["usemingla.com", "example.com", "example.org", "example.net", "cloudtestlabaccounts.com"].includes(domain) ||
    /\.(test|invalid|example|localhost)$/.test(domain) ||
    /^test/.test(local) ||
    /(^|[._+0-9-])test($|[._+0-9-])/.test(local)
  );
};

export interface EarlyCheckoutStartInput {
  answer: UnfinishedSaveAnswer;
  unfinishedKey: string;
  eventId: string;
  brandId: string | undefined;
  /** The cart total in major units, priced like the server's start (no discount code). */
  value: number;
  currency: string;
  /** The values this save sent. */
  name: string | null;
  email: string | null;
}

/**
 * The browser half of the early InitiateCheckout. It fires once per cart attempt when the save
 * answered adStart.fire, ads are allowed and the pixels are booted (the same gate as every pixel),
 * and the person does not look like a test. The pixel's eventID is the answer's id, which the
 * server's send uses as its event_id, so Meta merges the pair. Returns whether it fired.
 *
 * The answer is the same for everyone (I-4928-SAVE-UNIFORM), so the browser cannot tell an
 * already-bought person from a new one; only the server send (which carries the hashed email)
 * checks that. The browser start carries no personal data.
 */
export const fireUnfinishedEarlyCheckoutStart = (input: EarlyCheckoutStartInput): boolean => {
  if (input.answer.adStart.fire !== true) return false;
  if (looksLikeTestCheckout(input.name, input.email)) return false;
  if (!adPixelsReady()) return false;
  if (earlyCheckoutStartFired(input.unfinishedKey)) return false;
  fireAdInitiateCheckout(input.answer.id, {
    value: input.value,
    currency: input.currency,
    contentId: input.eventId,
    brandId: input.brandId,
  });
  markEarlyCheckoutStart(input.unfinishedKey, input.answer.id);
  return true;
};

// ---- #4928 S2 — the welcome-back banner on Your details -------------------------------------------

export { forgetResumeWelcome, readResumeWelcome, type ResumeWelcome } from "./unfinishedCheckoutTabState";

/** Copy for the banner (design §1, spec §4.4); `trimmed` when fewer seats were left (S3). */
export const resumeWelcomeCopy = (firstName: string | null, trimmed = false): string => {
  const hello = firstName === null ? "Welcome back." : `Welcome back, ${firstName}.`;
  return trimmed
    ? `${hello} Fewer seats are left now, so we kept only what you can still buy. Prices and seats are checked again before you pay.`
    : `${hello} We kept your details. Prices and seats are checked again before you pay.`;
};

