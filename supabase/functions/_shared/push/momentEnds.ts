// #4931: when an alert stops being true. "Starts in 2 hours" is no use after the start, so a reminder
// or an offer that waited in the queue past its moment is dropped there and recorded as expired.
type Data = Record<string, unknown>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A kind without an end of its own: true for about this long after it was made. */
const after = (ms: number) => (_data: Data, made: number) => made + ms;
const at = (detail: string) => (data: Data) => data[detail];
/** Its sender works the end out, because no other detail says it. */
const said = at("valid_until");
/** The end of a day given as a date, where it ends last: 12 hours behind UTC. */
const lastEndOf = (date: unknown) => Date.parse(String(date ?? "").slice(0, 10)) + DAY + 12 * HOUR;
/** Places are picked by the 7th, by the same clock as local_timer_tick. */
const pickedBy = (data: Data) => Date.parse(String(data.month ?? "")) + 7 * DAY;

type End = [end: (data: Data, made: number) => unknown, why: string];

// MINGLA-INVARIANT: I-4931-NEWS-NEVER-EXPIRES | issue #4931 | Only a kind in this list may end: a reminder or an offer that is no use after a moment. News that something happened (booked, cancelled, sent in, approved, paid, refunded) is not here and goes however late. A time a sender adds to it is ignored. When in doubt a kind stays out: late is better than lost. issue_4931_moment_ends.implementor.test.ts holds the other kinds, so a new one has to be decided.
const ENDS: Record<string, End> = {
  // Before a start
  buyer_event_reminder: [at("reserved_for"), "The event has begun"],
  buyer_reservation_reminder: [at("reserved_for"), "The booking has begun"],
  event_reminder_guest: [at("startsAt"), "The event has begun"],
  venue_visit_reminder: [at("starts_at"), "The visit has begun"],
  brand_form_request: [at("event_date"), "The form is for before the event"],
  stay_check_in_tomorrow: [said, "Check-in is no longer tomorrow"],
  calendar_reminder_today: [said, "The plan has begun"],
  calendar_reminder_tomorrow: [said, "The plan is no longer tomorrow"],
  birthday_reminder: [said, "The day is over"],
  holiday_reminder: [said, "The day is over"],
  "business.event_day": [said, "The event has begun"],
  "business.door_duty": [said, "The event has begun"],
  "business.meeting_point_due": [said, "The event has begun"],
  custom_alert: [said, "The event has begun, when the alert is about one"],
  "business.custom_alert": [said, "The event has begun, when the alert is about one"],
  // Before a deadline
  venue_hold_expiring: [at("hold_until"), "The hold is over"],
  venue_payment_required: [at("hold_until"), "The hold to pay for is over"],
  venue_balance_due: [at("balance_due_at"), "The overdue alert takes over"],
  venue_membership_renewal: [(data) => lastEndOf(data.grace_ends_on), "The membership can no longer be renewed"],
  stay_payment_required: [at("payment_deadline"), "The stay can no longer be paid for"],
  trial_ending: [said, "The trial has ended"],
  "creator.gig.offer": [at("deadline_at"), "The offer has lapsed"],
  "creator.gig.offer_expiring": [at("deadline_at"), "The offer has lapsed"],
  "creator.gig.post_reminder": [at("deadline_at"), "The missed post alert takes over"],
  "business.gig.post_due_soon": [at("deadline_at"), "The missed post alert takes over"],
  "business.dispute_due_soon": [said, "The dispute can no longer be answered"],
  "business.ad_credit_low": [(data) => lastEndOf((data.details as Data | undefined)?.stops_on), "The credit has run out"],
  "consumer.local.pick_open": [pickedBy, "Picking has closed"],
  "consumer.local.pick_reminder": [pickedBy, "Picking has closed"],
  "consumer.local.submit_reminder": [(_data, made) => {
    const day = new Date(made);
    return Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 4);
  }, "Sending in closes on the 3rd of the next month"],
  ...Object.fromEntries([1, 3, 7].map((days): [string, End] => [
    `stripe.deadline_warning_${days}d`,
    [(data) => Number(data.current_deadline) * 1000, "The deadline has passed"],
  ])),
  // Held for a while
  venue_table_opened: [said, "The table's time has come"],
  venue_waitlist_ready: [after(2 * HOUR), "The table is no longer kept"],
  // The next one replaces it
  "business.venue_order_unacknowledged": [(data, made) => {
    // Nudges at 5 and 10 minutes. The last one has no next, so it stays.
    const until = data.escalationLevel === 1 ? 5 : data.escalationLevel === 2 ? 10 : NaN;
    return made + until * 60_000 - Number(data.unackedSeconds ?? 0) * 1000;
  }, "The next nudge takes over"],
  "admin.morning_summary": [after(DAY), "The next morning's takes over"],
  "business.daily_count": [after(DAY), "The next day's takes over"],
  "business.team_due": [after(DAY), "The next day's takes over"],
  weekly_digest: [after(7 * DAY), "The next week's takes over"],
};
export const KINDS_THAT_END: Record<string, string> = Object.fromEntries(Object.entries(ENDS).map(([kind, [, why]]) => [kind, why]));

/** When this queued message stops being true, in milliseconds. Null: it stays true. */
export function momentEnd(row: Data): number | null {
  const kept = (row.payload as { legacy?: Data } | null)?.legacy;
  const message = row.category_key === "legacy_quiet_hours_push" ? kept : row;
  if (!message) return null;
  const old = !("category_key" in message);
  const kind = String(old ? message.type : message.category_key);
  if (!Object.hasOwn(ENDS, kind)) return null;
  const data = { ...(old ? message.data : message.payload) as Data | null };
  data.valid_until ??= message.valid_until;
  const made = Date.parse(String(row.created_at));
  const from = ENDS[kind][0](data, made);
  const end = typeof from === "number" ? from : Date.parse(String(from ?? ""));
  // One that was over before the alert was even made is no reason to drop it.
  return end > made ? end : null;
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
