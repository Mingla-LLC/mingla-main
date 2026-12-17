/**
 * #4928 S2/S3 — the host's side of unfinished checkouts: the Checkout reminders settings and the
 * Unfinished tile, page, person sheet and Orders' "After reminder" ids.
 *
 * Loaded on intent only (the hooks import it with `import()`; everything else imports its types),
 * so it never rides in the shared boot chunk.
 */
import { supabase } from "./supabase";
import {
  FIRST_REMINDER_MINUTES,
  SECOND_REMINDER_MINUTES,
  type FirstReminderMinutes,
  type SecondReminderMinutes,
} from "../constants/checkoutReminderTimings";

export {
  FIRST_REMINDER_MINUTES,
  SECOND_REMINDER_MINUTES,
  type FirstReminderMinutes,
  type SecondReminderMinutes,
};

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

// ---- #4928 S4 — the counts-only quote for Message / Message all ---------------------------------

const quoteCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;

export interface UnfinishedMessageQuote {
  flagOn: boolean;
  eventTitle: string | null;
  /** Still waiting (not paid, not test). */
  waiting: number;
  /** Of those, messaged by the host in the last 24 hours: left out. */
  recentlyMessaged: number;
  byPush: number;
  byEmail: number;
  bySms: number;
  /** byPush + byEmail + bySms: the n of "Message all {n}". */
  reachable: number;
  /** Left a contact, but every one is unsubscribed, STOP or suppressed: the k of the subline. */
  unsubscribed: number;
  /** Everyone left out (unsubscribed plus nothing to reach them by). */
  leftOut: number;
  /** Only for one person: their name as typed. */
  personName: string | null;
  /**
   * S4 test P2-3: the reachable people (not messaged recently) by every method each can get,
   * keyed by the methods in best-first order joined with "+" ("push+email", "sms", ...). The
   * composer adds up the keys that share a method left on, so Review counts only the people the
   * chosen methods reach. Null from a server that does not send it.
   */
  reachBy: Readonly<Record<string, number>> | null;
}

const REACH_KEY_RE = /^(push)?(\+?email)?(\+?sms)?$/;

export const parseUnfinishedMessageQuote = (data: unknown): UnfinishedMessageQuote => {
  const d = (data !== null && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const byPush = quoteCount(d.byPush);
  const byEmail = quoteCount(d.byEmail);
  const bySms = quoteCount(d.bySms);
  return {
    flagOn: d.flagOn === true,
    eventTitle: typeof d.eventTitle === "string" ? d.eventTitle : null,
    waiting: quoteCount(d.waiting),
    recentlyMessaged: quoteCount(d.recentlyMessaged),
    byPush,
    byEmail,
    bySms,
    // Never more than the methods add up to, whatever the server says.
    reachable: Math.min(quoteCount(d.reachable), byPush + byEmail + bySms),
    unsubscribed: quoteCount(d.unsubscribed),
    leftOut: quoteCount(d.leftOut),
    personName: typeof d.personName === "string" && d.personName.trim().length > 0 ? d.personName : null,
    reachBy: parseReachBy(d.reachBy),
  };
};

const parseReachBy = (value: unknown): Record<string, number> | null => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, number> = {};
  for (const [key, n] of Object.entries(value as Record<string, unknown>)) {
    if (key.length === 0 || key.startsWith("+") || !REACH_KEY_RE.test(key)) continue;
    const c = quoteCount(n);
    if (c > 0) out[key] = c;
  }
  return out;
};

/** The composer's header counts. Throws on error. */
export const getUnfinishedMessageQuote = async (
  eventId: string,
  personId: string | null,
): Promise<UnfinishedMessageQuote> => {
  const { data, error } = await supabase.rpc("biz_marketing_unfinished_quote_v1", {
    p_event_id: eventId,
    p_unfinished_ids: personId === null ? null : [personId],
  });
  if (error !== null) {
    // A rank refusal is said as such; anything else is "couldn't load".
    if ((error as { code?: string }).code === "42501") throw Object.assign(new Error("UNFINISHED_MESSAGE_FORBIDDEN"), { code: "UNFINISHED_MESSAGE_FORBIDDEN" as const });
    throw new Error(error.message || "unfinished_quote_failed");
  }
  return parseUnfinishedMessageQuote(data);
};

