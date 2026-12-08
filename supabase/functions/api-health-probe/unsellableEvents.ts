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
  | "no_live_dates"
  | "single_date_several_dates"
  | "copy_mode_differs";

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

// issue #3281 rework (P2-1) — the words are true for each reason. The first
// two stop buyers now; the third does not, but the next date edit may.
const REASON_TEXT: Record<UnsellableReason, string> = {
  no_live_dates: "it has no live dates",
  single_date_several_dates: "it's marked as one day but several dates are live",
  copy_mode_differs: "its saved dates disagree with its type",
};

/** Reasons that mean a buyer cannot buy right now. */
const BLOCKS_BUYERS: ReadonlySet<string> = new Set(["no_live_dates", "single_date_several_dates"]);

export function reasonText(reason: string): string {
  return (REASON_TEXT as Record<string, string>)[reason] ?? "its dates don't add up";
}

export function blocksBuyers(reasons: readonly string[]): boolean {
  return reasons.some((r) => BLOCKS_BUYERS.has(r) || !(r in REASON_TEXT));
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
      error: events.map((e) => `${e.title}: ${e.reasons.map(reasonText).join("; ")}`).join(" · "),
    },
  };
}

/**
 * Ops email copy, each event named with words true for its reasons. The
 * headline is "<n> event(s) can't be bought" when any listed event stops
 * buyers, else "<n> event(s) have dates out of step".
 */
export function unsellableEventsAlertCopy(detail: Record<string, unknown>): {
  subject: string;
  paragraphs: string[];
} {
  const events = Array.isArray(detail.events) ? (detail.events as UnsellableEvent[]) : [];
  const n = events.length > 0 ? events.length : Number(detail.count) || 0;
  const anyBlocked = events.length === 0 || events.some((e) => blocksBuyers(e.reasons));
  const subject = anyBlocked
    ? `${eventCountLabel(n)} can't be bought`
    : `${eventCountLabel(n)} ${n === 1 ? "has" : "have"} dates out of step`;
  const paragraphs = events.map((e) => {
    const what = `${e.title} is on sale, but ${e.reasons.map(reasonText).join(", and ")}.`;
    return blocksBuyers(e.reasons)
      ? `${what} Buyers can't get tickets.`
      : `${what} Buyers can still buy; the next date edit in Host may go wrong.`;
  });
  if (paragraphs.length === 0) paragraphs.push(`${eventCountLabel(n)} on sale can't be bought.`);
  return { subject, paragraphs };
}
