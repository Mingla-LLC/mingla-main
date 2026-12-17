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
import {
  adPixelsReady,
  fireAdInitiateCheckout,
} from "../analytics/webAnalytics";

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

const EARLY_START_PREFIX = "mingla:4928:early-checkout-start:";

const tabStorage = (): Storage | null => {
  try {
    return typeof window !== "undefined" && typeof window.sessionStorage !== "undefined"
      ? window.sessionStorage
      : null;
  } catch {
    return null;
  }
};

/**
 * Whether this tab already fired the early InitiateCheckout for this cart attempt. The payment
 * step reads it so it fires no second browser start (SC-H2-Web, I-4928-ONE-CHECKOUT-START).
 */
export const earlyCheckoutStartFired = (unfinishedKey: string | null | undefined): boolean => {
  if (typeof unfinishedKey !== "string" || unfinishedKey.length === 0) return false;
  try {
    return tabStorage()?.getItem(EARLY_START_PREFIX + unfinishedKey) != null;
  } catch {
    return false;
  }
};

const markEarlyCheckoutStart = (unfinishedKey: string, recordId: string): void => {
  try {
    tabStorage()?.setItem(EARLY_START_PREFIX + unfinishedKey, recordId);
  } catch {
    // Storage full or blocked: the payment step then fires its own start, as before #4928.
    console.warn("[unfinishedCheckout] early start not remembered (storage unavailable)");
  }
};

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
      /**
       * #4928 S3 (carried P3): fewer seats are left than the saved cart asked for, so only what
       * can still be bought was restored (the reminder sender treats fewer-than-the-cart as sold
       * out too). The welcome banner says so.
       */
      trimmed: boolean;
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
  // Only what can still be bought: a ticket with fewer left than the cart asked for keeps the
  // seats that are left (`capacity` is the remaining count on the public event).
  let trimmed = false;
  const lines = onSale.map(({ line, ticket }) => {
    let quantity =
      ticket.maxPurchaseQty != null && ticket.maxPurchaseQty > 0
        ? Math.min(line.quantity, ticket.maxPurchaseQty)
        : line.quantity;
    if (!ticket.isUnlimited && ticket.capacity !== null && ticket.capacity < quantity) {
      quantity = Math.max(0, ticket.capacity);
      trimmed = true;
    }
    return { ticketTypeId: line.ticketTypeId, quantity };
  });
  return {
    kind: "restore",
    lines,
    eventDateId,
    eventDateIds,
    buyer: { name: answer.name, email: answer.email, phone: answer.phone },
    // The host's code attached to this reminder wins; `?code=` from the same link is the fallback.
    discountCode: answer.discountCode ?? (codeParam.length > 0 ? codeParam.slice(0, 64) : null),
    firstName: firstName.length > 0 ? firstName : null,
    trimmed,
  };
};

// The welcome-back banner on Your details, for this tab only (UI state, never persisted).
export interface ResumeWelcome {
  firstName: string | null;
  /** #4928 S3: fewer seats were left, so only what can still be bought was restored. */
  trimmed?: true;
}
const resumeWelcome = new Map<string, ResumeWelcome>();

export const rememberResumeWelcome = (
  eventId: string,
  firstName: string | null,
  trimmed = false,
): void => {
  resumeWelcome.set(eventId, trimmed ? { firstName, trimmed: true } : { firstName });
};

export const readResumeWelcome = (
  eventId: string | null,
): ResumeWelcome | null =>
  eventId === null ? null : (resumeWelcome.get(eventId) ?? null);

export const forgetResumeWelcome = (eventId: string | null): void => {
  if (eventId !== null) resumeWelcome.delete(eventId);
};

/** Copy for the banner (design §1, spec §4.4); `trimmed` when fewer seats were left (S3). */
export const resumeWelcomeCopy = (firstName: string | null, trimmed = false): string => {
  const hello = firstName === null ? "Welcome back." : `Welcome back, ${firstName}.`;
  return trimmed
    ? `${hello} Fewer seats are left now, so we kept only what you can still buy. Prices and seats are checked again before you pay.`
    : `${hello} We kept your details. Prices and seats are checked again before you pay.`;
};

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

// ---- #4928 S3 — the host's Unfinished tile, page and person sheet ---------------------------------
//
// I-4928-HOST-NO-CONTACT: the host functions answer with names, carts, totals, when and where the
// person left, status, the methods Mingla can reach them by (names only) and the timeline. They
// carry no email or phone, and nothing here reads one.

export type UnfinishedStatus = "waiting" | "reminded" | "stopped" | "unsubscribed";
export type ReachMethod = "push" | "email" | "sms";
export type UnfinishedStep = "details" | "payment";
export type ReminderKind = "reminder_1" | "reminder_2";

export interface UnfinishedSummary {
  /** The Mingla-wide switch. Off: nobody is listed or counted (the tile hides). */
  flagOn: boolean;
  waiting: number;
  reminded: number;
  paidAfterReminder: number;
  /** Minor units (cents / kobo) of the brand currency. */
  recoveredMinor: number;
  currency: string | null;
  /** This event's reminder switch (event, else brand default). */
  remindersOn: boolean;
}

export type UnfinishedTimelineItem =
  | { at: string; kind: "started" }
  | { at: string; kind: "left"; step: UnfinishedStep }
  | { at: string; kind: ReminderKind; state: "sent" | "due" }
  | { at: string; kind: "messaged" }
  | { at: string; kind: "reminders_stopped" }
  | { at: string; kind: "unsubscribed" };

export interface UnfinishedPerson {
  id: string;
  /** null when they never typed one ("Name not given"). */
  name: string | null;
  cartLines: { label: string; qty: number }[];
  totalMinor: number;
  currency: string;
  step: UnfinishedStep;
  leftAt: string;
  status: UnfinishedStatus;
  reachableBy: ReachMethod[];
  nextReminder: { kind: ReminderKind; dueAt: string } | null;
  lastReminder: { kind: ReminderKind; sentAt: string } | null;
  timeline: UnfinishedTimelineItem[];
}

export interface UnfinishedPage {
  rows: UnfinishedPerson[];
  nextCursor: string | null;
  flagOn: boolean;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const asCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
const asIso = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);
const STATUSES: readonly UnfinishedStatus[] = ["waiting", "reminded", "stopped", "unsubscribed"];
const METHODS: readonly ReachMethod[] = ["push", "email", "sms"];
const asStep = (value: unknown): UnfinishedStep => (value === "payment" ? "payment" : "details");
const asReminderKind = (value: unknown): ReminderKind | null =>
  value === "reminder_1" || value === "reminder_2" ? value : null;

/** Reads the summary answer. Exported for tests. */
export const parseUnfinishedSummary = (data: unknown): UnfinishedSummary => {
  const root = asRecord(data);
  return {
    flagOn: root.flagOn === true,
    waiting: asCount(root.waiting),
    reminded: asCount(root.reminded),
    paidAfterReminder: asCount(root.paidAfterReminder),
    recoveredMinor: asCount(root.recoveredMinor),
    currency: typeof root.currency === "string" && root.currency.length === 3 ? root.currency : null,
    remindersOn: root.remindersOn !== false,
  };
};

const parseTimelineItem = (value: unknown): UnfinishedTimelineItem | null => {
  const item = asRecord(value);
  const at = asIso(item.at);
  if (at === null) return null;
  switch (item.kind) {
    case "started":
    case "messaged":
    case "reminders_stopped":
    case "unsubscribed":
      return { at, kind: item.kind };
    case "left":
      return { at, kind: "left", step: asStep(item.step) };
    case "reminder_1":
    case "reminder_2":
      return { at, kind: item.kind, state: item.state === "sent" ? "sent" : "due" };
    default:
      return null;
  }
};

/** Reads one person (only the listed keys are copied: nothing else can reach the screen). */
export const parseUnfinishedPerson = (value: unknown): UnfinishedPerson | null => {
  const row = asRecord(value);
  const leftAt = asIso(row.leftAt);
  if (typeof row.id !== "string" || leftAt === null) return null;
  const next = asRecord(row.nextReminder);
  const last = asRecord(row.lastReminder);
  const nextKind = asReminderKind(next.kind);
  const lastKind = asReminderKind(last.kind);
  const nextAt = asIso(next.dueAt);
  const lastAt = asIso(last.sentAt);
  const name = typeof row.name === "string" && row.name.trim().length > 0 ? row.name.trim() : null;
  return {
    id: row.id,
    name,
    cartLines: (Array.isArray(row.cartLines) ? row.cartLines : [])
      .map(asRecord)
      .map((line) => ({
        label: typeof line.label === "string" && line.label.length > 0 ? line.label : "Ticket",
        qty: Math.max(1, asCount(line.qty)),
      })),
    totalMinor: asCount(row.totalMinor),
    currency: typeof row.currency === "string" ? row.currency.trim().toUpperCase() : "GBP",
    step: asStep(row.step),
    leftAt,
    status: STATUSES.includes(row.status as UnfinishedStatus) ? (row.status as UnfinishedStatus) : "waiting",
    reachableBy: (Array.isArray(row.reachableBy) ? row.reachableBy : []).filter(
      (m): m is ReachMethod => METHODS.includes(m as ReachMethod),
    ),
    nextReminder: nextKind !== null && nextAt !== null ? { kind: nextKind, dueAt: nextAt } : null,
    lastReminder: lastKind !== null && lastAt !== null ? { kind: lastKind, sentAt: lastAt } : null,
    timeline: (Array.isArray(row.timeline) ? row.timeline : [])
      .map(parseTimelineItem)
      .filter((item): item is UnfinishedTimelineItem => item !== null),
  };
};

/** Reads one page of the list answer. Exported for tests. */
export const parseUnfinishedPage = (data: unknown): UnfinishedPage => {
  const root = asRecord(data);
  return {
    rows: (Array.isArray(root.rows) ? root.rows : [])
      .map(parseUnfinishedPerson)
      .filter((row): row is UnfinishedPerson => row !== null),
    nextCursor: typeof root.nextCursor === "string" ? root.nextCursor : null,
    flagOn: root.flagOn === true,
  };
};

/** The tile's count and the page's top card. Throws on error (a scanner is refused, 42501). */
export const getUnfinishedSummary = async (eventId: string): Promise<UnfinishedSummary> => {
  const { data, error } = await supabase.rpc("biz_unfinished_checkout_summary", { p_event_id: eventId });
  if (error !== null) throw new Error(error.message || "unfinished_summary_failed");
  return parseUnfinishedSummary(data);
};

/** One page (50) of people still waiting, newest first. Throws on error. */
export const listUnfinished = async (
  eventId: string,
  after: string | null,
  query: string | null,
): Promise<UnfinishedPage> => {
  const { data, error } = await supabase.rpc("biz_unfinished_checkouts_list", {
    p_event_id: eventId,
    p_after: after,
    p_query: query !== null && query.trim().length > 0 ? query.trim().slice(0, 80) : null,
  });
  if (error !== null) throw new Error(error.message || "unfinished_list_failed");
  return parseUnfinishedPage(data);
};

/** Stop reminders for one person; answers their row as stored. Throws on error. */
export const stopUnfinishedReminders = async (
  eventId: string,
  id: string,
): Promise<UnfinishedPerson> => {
  const { data, error } = await supabase.rpc("biz_unfinished_checkout_stop", {
    p_event_id: eventId,
    p_id: id,
  });
  if (error !== null) throw new Error(error.message || "unfinished_stop_failed");
  const row = parseUnfinishedPerson(data);
  if (row === null) throw new Error("unfinished_stop_failed");
  return row;
};

/** Order ids that came back after a reminder (Orders' "After reminder"). Throws on error. */
export const getRecoveredOrderIds = async (eventId: string): Promise<string[]> => {
  const { data, error } = await supabase.rpc("biz_event_recovered_order_ids", { p_event_id: eventId });
  if (error !== null) throw new Error(error.message || "recovered_orders_failed");
  return (Array.isArray(data) ? data : []).filter((id): id is string => typeof id === "string");
};
