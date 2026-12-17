/**
 * #4928 S3 — the ONE query-key factory for the host's unfinished checkouts (Constitution #4).
 * A leaf file, so the event tile and the Orders label use the keys without importing the page.
 *
 * The rank checks and the query recipes the routes share live here too. Each route has its own
 * hook file (useUnfinishedTileCount, useRecoveredOrderIds, useUnfinishedCheckouts for the page,
 * useUnfinishedMessage for the composer), so only this small file is shared between routes.
 */
import { BRAND_ROLE_RANK } from "../utils/brandRole";

/** The rank that opens a ticketed event's Unfinished page (server: biz_* host functions). */
export const canReadUnfinished = (rank: number): boolean => rank >= BRAND_ROLE_RANK.marketing_manager;
/** The rank that may Stop reminders (the rank that edits the event). */
export const canStopUnfinishedReminders = (rank: number): boolean => rank >= BRAND_ROLE_RANK.event_manager;

export const unfinishedKeys = {
  all: ["unfinished-checkouts"] as const,
  summary: (eventId: string) => ["unfinished-checkouts", "summary", eventId] as const,
  list: (eventId: string, query: string) => ["unfinished-checkouts", "list", eventId, query] as const,
  /** Every list of one event, whatever the search (Stop reminders refreshes them all). */
  lists: (eventId: string) => ["unfinished-checkouts", "list", eventId] as const,
  recoveredOrders: (eventId: string) => ["unfinished-checkouts", "recovered-orders", eventId] as const,
  /** S4: the composer's counts-only quote for Message all (null) or one person. */
  messageQuote: (eventId: string, personId: string | null) =>
    ["unfinished-checkouts", "message-quote", eventId, personId ?? "all"] as const,
  /** Every quote of one event (a send refreshes them all). */
  messageQuotes: (eventId: string) => ["unfinished-checkouts", "message-quote", eventId] as const,
  /** A read that is switched off because its id or rank is missing (never fetched). */
  idle: () => ["unfinished-checkouts", "idle"] as const,
};

/**
 * The host's unfinished-checkout service, loaded on intent. Every host read and write goes through
 * this one loader (the page, the event tile, Orders, the composer and Checkout reminders), so the
 * service is one chunk of its own and never rides in the shared boot chunk.
 */
export const loadUnfinishedHostService = () => import("../services/unfinishedHostService");

/** How long a host read stays fresh. */
export const UNFINISHED_STALE_MS = 60_000;

/** The tile's and the page's top-card read (counts only). */
export const fetchUnfinishedSummary = async (eventId: string) =>
  (await loadUnfinishedHostService()).getUnfinishedSummary(eventId);

/** The counts-only quote for Message all (personId null) or one person. */
export const fetchUnfinishedMessageQuote = async (eventId: string, personId: string | null) =>
  (await loadUnfinishedHostService()).getUnfinishedMessageQuote(eventId, personId);

/** #4928 S2 — the Checkout reminders settings (event, or the brand default). */
export const checkoutReminderKeys = {
  all: ["checkoutReminders"] as const,
  settings: (brandId: string, eventId: string | null) =>
    [...checkoutReminderKeys.all, "settings", brandId, eventId ?? "brand"] as const,
};

export const fetchCheckoutReminderSettings = async (brandId: string, eventId: string | null) =>
  (await loadUnfinishedHostService()).getReminderSettings(brandId, eventId);
