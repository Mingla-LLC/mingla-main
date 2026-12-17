/**
 * #4928 S3 — the ONE query-key factory for the host's unfinished checkouts (Constitution #4).
 * A leaf file, so the event tile and the Orders label use the keys without importing the page.
 */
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
