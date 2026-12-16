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

// ---- #4928 S2 — Finish booking (resume) ---------------------------------------------------------

/** A resume link token as the reminder mints it (base64url, 32–200 characters). */
const RESUME_TOKEN_RE = /^[A-Za-z0-9_-]{32,200}$/;

export const isResumeTokenShape = (token: unknown): token is string =>
  typeof token === "string" && RESUME_TOKEN_RE.test(token);

/**
 * What the server hands back for a Finish booking link. Only the cart's ticket ids and quantities,
 * the chosen dates, the details and the host's code: prices and seats are never taken from it.
 */
export type UnfinishedResumeAnswer =
  | {
      kind: "valid";
      eventId: string;
      eventDateId: string | null;
      eventDateIds: string[];
      lines: { ticketTypeId: string; quantity: number }[];
      name: string;
      email: string;
      phone: string;
      discountCode: string | null;
    }
  | { kind: "expired" };

const EXPIRED: UnfinishedResumeAnswer = { kind: "expired" };

const text = (value: unknown, max: number): string =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

/** Reads the edge answer defensively; anything malformed reads as expired. Exported for tests. */
export const parseResumeAnswer = (data: unknown): UnfinishedResumeAnswer => {
  if (data === null || typeof data !== "object") return EXPIRED;
  const answer = data as Record<string, unknown>;
  if (answer.expired !== false || typeof answer.eventId !== "string") return EXPIRED;
  const cart =
    answer.cart !== null && typeof answer.cart === "object"
      ? (answer.cart as Record<string, unknown>)
      : {};
  const rawLines = Array.isArray(cart.lines) ? cart.lines : [];
  const lines: { ticketTypeId: string; quantity: number }[] = [];
  for (const raw of rawLines) {
    if (raw === null || typeof raw !== "object") continue;
    const line = raw as Record<string, unknown>;
    const ticketTypeId = line.ticket_type_id ?? line.ticketTypeId;
    const quantity = Number(line.qty ?? line.quantity);
    if (typeof ticketTypeId !== "string" || ticketTypeId.length === 0) continue;
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 100) continue;
    lines.push({ ticketTypeId, quantity });
  }
  if (lines.length === 0) return EXPIRED;
  const rawDates = Array.isArray(cart.event_date_ids) ? cart.event_date_ids : [];
  const code = text(answer.discountCode, 64);
  return {
    kind: "valid",
    eventId: answer.eventId,
    eventDateId: typeof answer.eventDateId === "string" ? answer.eventDateId : null,
    eventDateIds: rawDates.filter((id): id is string => typeof id === "string" && id.length > 0),
    lines,
    name: text(answer.name, 120),
    email: text(answer.email, 254),
    phone: text(answer.phone, 20),
    discountCode: code.length > 0 ? code : null,
  };
};

/**
 * Opens a Finish booking link. Throws on a failed call (the cart step then opens normally, the
 * same as an expired link, so a buyer is never stuck); a bad, used or tampered token is `expired`.
 */
export const resumeUnfinished = async (token: string): Promise<UnfinishedResumeAnswer> => {
  if (!isResumeTokenShape(token)) return EXPIRED;
  const { data, error } = (await supabase.functions.invoke(FUNCTION_NAME, {
    body: { action: "resume", token },
  })) as { data: unknown; error: unknown };
  if (error !== null && error !== undefined) {
    throw new Error("unfinished_resume_failed");
  }
  return parseResumeAnswer(data);
};

/** The public ticket facts the restore needs (a subset of the cart step's TicketStub). */
export interface ResumeTicket {
  id: string;
  visibility: string;
  availableAt: string;
  isUnlimited: boolean;
  capacity: number | null;
  saleEndAt: string | null;
  waitlistEnabled?: boolean;
  maxPurchaseQty?: number | null;
}

export type ResumePlan =
  | {
      kind: "restore";
      lines: { ticketTypeId: string; quantity: number }[];
      eventDateId: string | null;
      eventDateIds: string[];
      buyer: { name: string; email: string; phone: string };
      discountCode: string | null;
      firstName: string | null;
    }
  | { kind: "waitlist"; ticketId: string; name: string; email: string }
  | { kind: "none" };

const ticketOnSale = (ticket: ResumeTicket, nowMs: number): boolean => {
  if (ticket.visibility === "disabled") return false;
  if (!ticket.isUnlimited && (ticket.capacity ?? 0) <= 0) return false;
  if (ticket.saleEndAt !== null) {
    const end = new Date(ticket.saleEndAt).getTime();
    if (Number.isFinite(end) && end <= nowMs) return false;
  }
  return true;
};

/**
 * Decides what a Finish booking link opens, from the server's answer and TODAY's public event:
 *  - restore: the lines still on sale (quantities only; the cart re-quotes every price);
 *  - waitlist: nothing left to buy, but a cart ticket takes a waitlist (name and email carried);
 *  - none: the normal checkout with nothing filled in (expired, tampered, another event's link,
 *    sales closed, or sold out with no waitlist).
 */
export const planResumeRestore = (input: {
  answer: UnfinishedResumeAnswer;
  routeEventId: string;
  tickets: readonly ResumeTicket[];
  occurrenceIds: readonly string[];
  salesOpen: boolean;
  codeParam: string | null;
  nowMs?: number;
}): ResumePlan => {
  const { answer } = input;
  // A link for event A opened on event B's address never fills B with A's details.
  if (answer.kind !== "valid" || answer.eventId !== input.routeEventId) return { kind: "none" };
  if (!input.salesOpen) return { kind: "none" };
  const nowMs = input.nowMs ?? Date.now();
  const byId = new Map(
    input.tickets
      .filter((ticket) => ticket.visibility !== "hidden" && ticket.availableAt !== "door")
      .map((ticket) => [ticket.id, ticket]),
  );
  const inCart = answer.lines
    .map((line) => ({ line, ticket: byId.get(line.ticketTypeId) }))
    .filter(
      (entry): entry is { line: { ticketTypeId: string; quantity: number }; ticket: ResumeTicket } =>
        entry.ticket !== undefined,
    );
  const onSale = inCart.filter((entry) => ticketOnSale(entry.ticket, nowMs));
  if (onSale.length === 0) {
    const waitlist = inCart.find((entry) => entry.ticket.waitlistEnabled === true);
    return waitlist === undefined
      ? { kind: "none" }
      : { kind: "waitlist", ticketId: waitlist.ticket.id, name: answer.name, email: answer.email };
  }
  const known = new Set(input.occurrenceIds);
  const eventDateIds = answer.eventDateIds.filter((id) => known.has(id));
  const eventDateId =
    answer.eventDateId !== null && known.has(answer.eventDateId) ? answer.eventDateId : null;
  const firstName = answer.name.split(/\s+/)[0] ?? "";
  const codeParam = input.codeParam?.trim() ?? "";
  return {
    kind: "restore",
    lines: onSale.map(({ line, ticket }) => ({
      ticketTypeId: line.ticketTypeId,
      quantity:
        ticket.maxPurchaseQty != null && ticket.maxPurchaseQty > 0
          ? Math.min(line.quantity, ticket.maxPurchaseQty)
          : line.quantity,
    })),
    eventDateId,
    eventDateIds,
    buyer: { name: answer.name, email: answer.email, phone: answer.phone },
    // The host's code attached to this reminder wins; `?code=` from the same link is the fallback.
    discountCode: answer.discountCode ?? (codeParam.length > 0 ? codeParam.slice(0, 64) : null),
    firstName: firstName.length > 0 ? firstName : null,
  };
};

// The welcome-back banner on Your details, for this tab only (UI state, never persisted).
const resumeWelcome = new Map<string, { firstName: string | null }>();

export const rememberResumeWelcome = (eventId: string, firstName: string | null): void => {
  resumeWelcome.set(eventId, { firstName });
};

export const readResumeWelcome = (
  eventId: string | null,
): { firstName: string | null } | null =>
  eventId === null ? null : (resumeWelcome.get(eventId) ?? null);

export const forgetResumeWelcome = (eventId: string | null): void => {
  if (eventId !== null) resumeWelcome.delete(eventId);
};

/** Copy for the banner (design §1, spec §4.4). */
export const resumeWelcomeCopy = (firstName: string | null): string =>
  firstName === null
    ? "Welcome back. We kept your details. Prices and seats are checked again before you pay."
    : `Welcome back, ${firstName}. We kept your details. Prices and seats are checked again before you pay.`;

export const resumeSoldOutCopy = (eventName: string): string =>
  `${eventName} is sold out. Join the waitlist and we'll tell you if seats open up.`;

// ---- #4928 S2 — the host's Checkout reminders settings ------------------------------------------

export const FIRST_REMINDER_MINUTES = [60, 120, 240] as const;
export const SECOND_REMINDER_MINUTES = [720, 1440, 2880] as const;
export type FirstReminderMinutes = (typeof FIRST_REMINDER_MINUTES)[number];
export type SecondReminderMinutes = (typeof SECOND_REMINDER_MINUTES)[number];

export interface ReminderTimings {
  enabled: boolean;
  firstAfterMin: FirstReminderMinutes;
  secondAfterMin: SecondReminderMinutes;
}

export interface EventReminderSettings extends ReminderTimings {
  /** The brand's own live code put in the second reminder; null = None. */
  reminder2DiscountId: string | null;
  /** No event row yet: the event follows the brand default. */
  followsBrand: boolean;
}

export interface ReminderCode {
  id: string;
  code: string;
  valueBps: number | null;
  valueMinor: number | null;
  currency: string | null;
}

export interface CheckoutReminderSettings {
  brand: ReminderTimings;
  event: EventReminderSettings | null;
  codes: ReminderCode[];
}

const firstOf = (value: unknown): FirstReminderMinutes =>
  (FIRST_REMINDER_MINUTES as readonly number[]).includes(Number(value))
    ? (Number(value) as FirstReminderMinutes)
    : 60;
const secondOf = (value: unknown): SecondReminderMinutes =>
  (SECOND_REMINDER_MINUTES as readonly number[]).includes(Number(value))
    ? (Number(value) as SecondReminderMinutes)
    : 1440;
const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** Reads the settings answer. Exported for tests. */
export const parseReminderSettings = (data: unknown): CheckoutReminderSettings => {
  const root = (data ?? {}) as Record<string, unknown>;
  const brand = (root.brand ?? {}) as Record<string, unknown>;
  const event = root.event !== null && typeof root.event === "object"
    ? (root.event as Record<string, unknown>)
    : null;
  const codes = Array.isArray(root.codes) ? root.codes : [];
  return {
    brand: {
      enabled: brand.enabled !== false,
      firstAfterMin: firstOf(brand.firstAfterMin),
      secondAfterMin: secondOf(brand.secondAfterMin),
    },
    event:
      event === null
        ? null
        : {
            enabled: event.enabled !== false,
            firstAfterMin: firstOf(event.firstAfterMin),
            secondAfterMin: secondOf(event.secondAfterMin),
            reminder2DiscountId:
              typeof event.reminder2DiscountId === "string" ? event.reminder2DiscountId : null,
            followsBrand: event.followsBrand === true,
          },
    codes: codes
      .filter((c): c is Record<string, unknown> => c !== null && typeof c === "object")
      .filter((c) => typeof c.id === "string" && typeof c.code === "string")
      .map((c) => ({
        id: c.id as string,
        code: c.code as string,
        valueBps: numberOrNull(c.valueBps),
        valueMinor: numberOrNull(c.valueMinor),
        currency: typeof c.currency === "string" ? c.currency : null,
      })),
  };
};

/** The brand default (eventId null) or one event's settings, with the brand's live codes. Throws on error. */
export const getReminderSettings = async (
  brandId: string,
  eventId: string | null,
): Promise<CheckoutReminderSettings> => {
  const { data, error } = await supabase.rpc("biz_checkout_reminder_settings_get", {
    p_brand_id: brandId,
    p_event_id: eventId,
  });
  if (error !== null) throw new Error(error.message || "reminder_settings_read_failed");
  return parseReminderSettings(data);
};

export interface SetReminderSettingsInput extends ReminderTimings {
  brandId: string;
  /** null writes the brand default (brand admins); an id writes that event (event managers). */
  eventId: string | null;
  reminder2DiscountId: string | null;
}

/** Saves and answers with the settings as stored. Throws on error. */
export const setReminderSettings = async (
  input: SetReminderSettingsInput,
): Promise<CheckoutReminderSettings> => {
  const { data, error } = await supabase.rpc("biz_checkout_reminder_settings_set", {
    p: {
      brandId: input.brandId,
      ...(input.eventId !== null ? { eventId: input.eventId } : {}),
      enabled: input.enabled,
      firstAfterMin: input.firstAfterMin,
      secondAfterMin: input.secondAfterMin,
      ...(input.eventId !== null ? { reminder2DiscountId: input.reminder2DiscountId } : {}),
    },
  });
  if (error !== null) throw new Error(error.message || "reminder_settings_save_failed");
  return parseReminderSettings(data);
};
