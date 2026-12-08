// Issue #3281 (one-day-left events) — "Events buyers can't buy".
//
// The Lagos Edition sat on sale for days with a page that refused every buyer:
// it was marked multi-date with one date left. Nothing watched for that shape.
// Each hourly tick the probe reads ops_unsellable_published_events() (read
// only, service_role only) and emits ONE passive row for the
// `unsellable_events` tile in Admin API Health. Any listed event makes the row
// `down`, so the existing alert state machine sends the ops email after two
// ticks in a row (6-hour re-alert, recovery stand-down) through the existing
// sendOpsAlertEmail rail. A read failure is `unknown`, never "all clear".
//
// Pure: the probe passes in the RPC result, so the Deno test drives it with
// fakes.

export const UNSELLABLE_EVENTS_SERVICE_KEY = "unsellable_events";

export type UnsellableReason =
  | "multi_date_under_two_dates"
  | "single_date_several_dates"
  | "copy_mode_differs"
  | "copy_dates_differ";

export interface UnsellableEventRow {
  event_id: string;
  title: string | null;
  brand_id: string | null;
  reason: string;
  live_dates: number | null;
  date_rows: number | null;
}

export interface UnsellableEvent {
  id: string;
  title: string;
  reasons: string[];
  live_dates: number;
}

export interface UnsellableEventsCheck {
  status: "healthy" | "down" | "unknown";
  detail: Record<string, unknown>;
}

const REASON_TEXT: Record<UnsellableReason, string> = {
  multi_date_under_two_dates: "marked as several days and fewer than two dates are live",
  single_date_several_dates: "marked as one day, but several dates are live",
  copy_mode_differs: "its saved date settings disagree with its type",
  copy_dates_differ: "its saved dates disagree with its real dates",
};

export function reasonText(reason: string, liveDates?: number): string {
  // The design contract's words for the Lagos shape (#3281).
  if (reason === "multi_date_under_two_dates" && liveDates === 1) {
    return "marked as several days and only one date is live";
  }
  if (reason === "multi_date_under_two_dates" && liveDates === 0) {
    return "marked as several days and no date is live";
  }
  return (REASON_TEXT as Record<string, string>)[reason] ?? "its dates don't add up";
}

/** One entry per event, reasons merged, in the order the database gave. */
export function groupUnsellable(rows: readonly UnsellableEventRow[]): UnsellableEvent[] {
  const byId = new Map<string, UnsellableEvent>();
  for (const row of rows) {
    if (!row || typeof row.event_id !== "string" || row.event_id.length === 0) continue;
    const existing = byId.get(row.event_id);
    const title = typeof row.title === "string" && row.title.trim().length > 0 ? row.title : "Untitled event";
    if (existing) {
      if (!existing.reasons.includes(row.reason)) existing.reasons.push(row.reason);
    } else {
      byId.set(row.event_id, {
        id: row.event_id,
        title,
        reasons: [row.reason],
        live_dates: Number(row.live_dates) || 0,
      });
    }
  }
  return [...byId.values()];
}

export function eventCountLabel(n: number): string {
  return `${n} event${n === 1 ? "" : "s"}`;
}

/** The tile's row for this tick. */
export function unsellableEventsCheck(
  data: unknown,
  error: string | null,
): UnsellableEventsCheck {
  if (error !== null || !Array.isArray(data)) {
    return {
      status: "unknown",
      detail: { error: error ?? "no_rows", hint: "ops_unsellable_published_events() missing or not granted to service_role" },
    };
  }
  const events = groupUnsellable(data as UnsellableEventRow[]);
  if (events.length === 0) {
    return { status: "healthy", detail: { count: 0, events: [], summary: "All clear" } };
  }
  return {
    status: "down",
    detail: {
      count: events.length,
      events,
      summary: eventCountLabel(events.length),
      error: events.map((e) => `${e.title}: ${e.reasons.map((r) => reasonText(r, e.live_dates)).join("; ")}`).join(" · "),
    },
  };
}

/** Ops email copy: "<n> event(s) can't be bought", each event named. */
export function unsellableEventsAlertCopy(detail: Record<string, unknown>): {
  subject: string;
  paragraphs: string[];
} {
  const events = Array.isArray(detail.events) ? (detail.events as UnsellableEvent[]) : [];
  const n = events.length > 0 ? events.length : Number(detail.count) || 0;
  const subject = `${eventCountLabel(n)} can't be bought`;
  const paragraphs = events.map((e) =>
    `${e.title} is on sale, but it's ${e.reasons.map((r) => reasonText(r, e.live_dates)).join(", and ")}. Buyers see an error instead of tickets.`
  );
  if (paragraphs.length === 0) paragraphs.push(`${eventCountLabel(n)} on sale can't be bought.`);
  return { subject, paragraphs };
}
