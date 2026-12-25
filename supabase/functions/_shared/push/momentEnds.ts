// #4931: when an alert stops being true. "Starts in 2 hours" is no use after the start, so an alert
// that waited in the queue past its moment is dropped there and recorded as expired. A kind that is
// not here stays true and goes whenever it can: a sale, a refund, a payout, an approval.
//
// A sender says it with `valid_until`. The kinds below already say it in another detail.
type Data = Record<string, unknown>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A kind without an end of its own: true for about this long after it was made. */
const after = (ms: number) => (_data: Data, made: number) => made + ms;
const at = (detail: string) => (data: Data) => data[detail];
/** The end of a day given as a date, where it ends last: 12 hours behind UTC. */
const endOf = (detail: string) => (data: Data) => Date.parse(String(data[detail] ?? "").slice(0, 10)) + DAY + 12 * HOUR;
/** Places are picked by the 7th, by the same clock as local_timer_tick. */
const pickedBy = (data: Data) => Date.parse(String(data.month ?? "")) + 7 * DAY;

const ENDS: Record<string, (data: Data, made: number) => unknown> = {
  // Before a start
  buyer_event_reminder: at("reserved_for"),
  buyer_reservation_reminder: at("reserved_for"),
  event_reminder_guest: at("startsAt"),
  venue_visit_reminder: at("starts_at"),
  brand_form_request: at("event_date"),
  // Before a deadline
  venue_hold_expiring: at("hold_until"),
  venue_payment_required: at("hold_until"),
  venue_balance_due: at("balance_due_at"),
  venue_membership_renewal: endOf("grace_ends_on"),
  stay_payment_required: at("payment_deadline"),
  "business.stay_request_received": at("request_deadline"),
  "creator.gig.offer": at("deadline_at"),
  "creator.gig.offer_expiring": at("deadline_at"),
  "creator.gig.script_locked": at("deadline_at"),
  "creator.gig.video_approved": at("deadline_at"),
  "creator.gig.post_reminder": at("deadline_at"),
  "business.gig.counter": at("deadline_at"),
  "business.gig.script_ready": at("deadline_at"),
  "business.gig.video_ready": at("deadline_at"),
  "business.gig.post_due_soon": at("deadline_at"),
  "business.ad_credit_low": endOf("stops_on"),
  "consumer.local.pick_open": pickedBy,
  "consumer.local.pick_reminder": pickedBy,
  // Until the 3rd of the next month
  "consumer.local.submit_reminder": (_data, made) => {
    const day = new Date(made);
    return Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 4);
  },
  // Held or counted for a while
  waitlist_spot_open: after(DAY),
  venue_waitlist_ready: after(2 * HOUR),
  "business.ad_last_tickets": after(DAY),
  "business.low_inventory": after(DAY),
  // Each nudge until the next one is due, at 5 and 10 minutes. The last one for an hour.
  "business.venue_order_unacknowledged": (data, made) => {
    const until = data.escalationLevel === 1 ? 5 : data.escalationLevel === 2 ? 10 : 60;
    return made + until * 60_000 - Number(data.unackedSeconds ?? 0) * 1000;
  },
  // The next one replaces it
  "admin.morning_summary": after(DAY),
  "business.daily_count": after(DAY),
  "business.team_due": after(DAY),
  "stripe.kyc_stall_reminder": after(DAY),
  weekly_digest: after(7 * DAY),
  ...Object.fromEntries([1, 3, 7].map((days) => [`stripe.deadline_warning_${days}d`, (data: Data) => Number(data.current_deadline) * 1000])),
};
export const KINDS_THAT_END = Object.keys(ENDS);

/** When this queued message stops being true, in milliseconds. Null: it stays true. */
export function momentEnd(row: Data): number | null {
  const kept = (row.payload as { legacy?: Data } | null)?.legacy;
  const message = row.category_key === "legacy_quiet_hours_push" ? kept : row;
  if (!message) return null;
  const old = !("category_key" in message);
  const kind = String(old ? message.type : message.category_key);
  const data = ((old ? message.data : message.payload) ?? {}) as Data;
  const made = Date.parse(String(row.created_at));
  const said = message.valid_until ?? data.valid_until;
  const from = said ?? ENDS[kind]?.(data, made);
  const end = typeof from === "number" ? from : Date.parse(String(from ?? ""));
  // A detail from before it was even made says something else, so it is not used.
  return Number.isFinite(end) && (said != null || !(end <= made)) ? end : null;
}

/** When the day it is now in this time zone ends, for words like "tomorrow". */
export function endOfToday(timezone: string, now = new Date()): string {
  let clock: string;
  const options = { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" } as const;
  try {
    clock = now.toLocaleTimeString("en-GB", { ...options, timeZone: timezone });
  } catch {
    clock = now.toLocaleTimeString("en-GB", { ...options, timeZone: "UTC" });
  }
  const [hours, minutes, seconds] = clock.split(":").map(Number);
  return new Date(now.getTime() + DAY - (hours * 3600 + minutes * 60 + seconds) * 1000).toISOString();
}
