// #4931: what the callers of notify-dispatch make of an alert that waits because its settings cannot
// be read. It is waiting: not sent, not failed, and not a try.
// FAILS-ON-REVERT: before, the plan and match alerts counted as failed, the payment reminder's push as
// skipped, RSVP news used one of its 8 tries, a refund notice one of its 4, an invitation counted as failed, and a reminder said "tomorrow" a day later.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { ANNA, BEN, calls, db, id, post, queued, reset, type Row, rpcs, SENDER, SERVICE, start, test } from "./issue_4931_inbox_harness.ts";
import { endOfToday, KINDS_THAT_END, momentEnd } from "../momentEnds.ts";

await start("notify-dispatch", "notify-session-lock", "notify-session-match", "send-installment-reminder",
  "notify-calendar-reminder", "notify-birthday-reminder", "notify-holiday-reminder");
const { handler: lifecycle } = await import("../../../notify-lifecycle/index.ts");
const { dispatchRsvpChannel } = await import("../../notifyV2.ts");
const { processSource } = await import("../../../notify-outbox-drain/index.ts");

const down = () => new Response(JSON.stringify({ message: "timeout" }), { status: 500, headers: { "content-type": "application/json" } });
const waiting = () => db.notification_outbox ?? [];
const HOUR = 3_600_000;
const inHours = (n: number) => new Date(Date.now() + n * HOUR).toISOString();
function fresh(readable = false) {
  reset();
  rpcs.push_alert_rule_v1 = readable ? () => ({ on: true }) : down;
}

test("a locked plan and a match are reported as waiting", async () => {
  fresh();
  const people = [ANNA, BEN].map((user_id) => ({ session_id: id(80), user_id, has_accepted: true }));
  Object.assign(db, {
    session_participants: people, collaboration_sessions: [{ id: id(80), name: "Lagos", created_by: SENDER }],
    board_saved_cards: [{ id: id(81), session_id: id(80), card_data: { title: "Nok" } }],
  });
  const lock = await post("notify-session-lock", { sessionId: id(80), savedCardId: id(81), event: "card_locked" });
  assertEquals([lock.participants, lock.delivered, lock.waiting], [2, 0, 2]);
  const match = await post("notify-session-match", { sessionId: id(80), savedCardId: id(81), experienceId: "e", cardTitle: "Nok", matchedUserIds: [ANNA, BEN] });
  assertEquals([match.participants, match.delivered, match.waiting], [2, 0, 2]);
  assertEquals(db.match_telemetry_events.map((row) => [row.event_type, row.reason]),
    Array(2).fill(["collab_match_notification_waiting", "alert_settings_unavailable"]));
  assertEquals([waiting().length, queued.length], [4, 0]);
});

test("a payment reminder the host sends says its push is waiting, and its email went", async () => {
  fresh();
  rpcs.biz_send_installment_reminder = () => ({ ok: true, reminder_id: id(70), brand_id: id(9) });
  Object.assign(db, {
    orders: [{ id: id(40), event_id: id(41), buyer_name: "Anna", buyer_email: "anna@example.test", buyer_user_id: ANNA, total_cents: 5000, currency: "USD" }],
    events: [{ id: id(41), title: "Rooftop", timezone: "Africa/Lagos" }], brands: [{ id: id(9), name: "Order" }],
    manual_buyer_reminders: [{ id: id(70) }],
  });
  assertEquals((await post("send-installment-reminder", { orderId: id(40) })).deliveredVia, ["email"]);
  assertEquals(db.manual_buyer_reminders[0].delivery_results, { email: "sent", push: "waiting" });
  assertEquals(waiting().length, 1);
});

test("RSVP news whose settings cannot be read is put off, which is not a try", async () => {
  fresh();
  db.notification_categories = [{ key: "rsvp_pass", active: true, default_channels: ["inapp", "push"] }];
  const client = createClient("https://db.example.test", SERVICE);
  for (const channel of ["in_app", "push"] as const) {
    // deno-lint-ignore no-explicit-any
    const result = await dispatchRsvpChannel(client as any, {
      channel, category_key: "rsvp_pass", push_kind: "rsvp_approved", user_id: ANNA, contact: null, idempotency_key: "r1",
      title: "You're in", body: "Rooftop is on.", payload: { event_id: id(41), rsvp_id: id(42) }, deep_link: "mingla://x", delivery_id: id(43), lease_id: id(44),
    // deno-lint-ignore no-explicit-any
    } as any);
    assertEquals([result.outcome, result.safeCode], ["deferred", "alert_settings_unavailable"]);
    const wait = Date.parse(result.nextAttemptAt!) - Date.now();
    assert(wait > 4 * 60_000 && wait <= 5 * 60_000, String(wait));
  }
  assertEquals(queued.length, 0);
});

test("an invitation's email counts as sent, and its push waits and goes once", async () => {
  fresh();
  const { handleWizardWorker } = await import("../../../offering-invite-dispatch/index.ts");
  const records: unknown[] = [];
  db.notification_categories = [{ key: "brand_offering_invite", active: true, default_channels: ["inapp", "push", "email"] }];
  const real = createClient("https://db.example.test", SERVICE);
  const work = (["email", "push"] as const).map((channel, n) => ({ deliveryId: id(60 + n), userId: ANNA, ring: "follower", channel, email: channel === "email" ? "anna@example.test" : null }));
  const answers: Record<string, unknown> = {
    issue_1780_claim_wizard_invite_outbox_v1: [{ outboxJobId: id(70), sealedSelectionId: id(71), eventId: id(41), eventType: "event", actorId: SENDER,
      brandPersonIds: [], accountRecipientCount: 1, selectionHash: "a", selectionRevision: 1, leaseToken: id(72), attemptCount: 1 }],
    issue_3682_build_wizard_account_invites_v1: { context: { brandName: "Club", brandSlug: "club", eventTitle: "Rooftop", eventSlug: "rooftop" }, work },
  };
  const service = {
    from: real.from.bind(real),
    rpc: (name: string, args: Record<string, unknown>) => {
      if (name === "issue_3682_record_wizard_account_invite_v1") records.push([args.p_state, args.p_reason]);
      return name.startsWith("issue_") ? Promise.resolve({ data: answers[name] ?? (name.includes("claim") ? [] : true), error: null }) : real.rpc(name, args);
    },
  };
  await handleWizardWorker(service as never, "https://db.example.test", SERVICE);
  assertEquals(records, [["sent", "delivered"], ["sent", "waiting_for_settings"]]);
  assertEquals([queued.length, waiting().map((r) => [r.contact, r.payload.legacy.requested_channel])], [0, [[null, "push"]]]);
  rpcs.push_alert_rule_v1 = () => ({ on: true });
  const again = () => post("notify-dispatch", { ...waiting()[0].payload.legacy, queued_at: new Date().toISOString() });
  await again();
  await again();
  assertEquals([queued.length, db.notifications.length], [1, 1]);
});

test("a refund notice for the bell or a phone waits before it is claimed; an email does not wait", async () => {
  const client = createClient("https://db.example.test", SERVICE);
  for (const [channel, waits] of [["inapp", true], ["push", true], ["email", false]] as const) {
    fresh();
    rpcs.claim_source_refund_notification_delivery = () => ({ outcome: "busy" });
    const row = { id: id(60), channel, status: "processing", attempts: 1, last_error: null, parked_at: null };
    db.notification_outbox = [row];
    assertEquals(await processSource(client, row, "https://db.example.test", SERVICE), false);
    assertEquals(calls.some((c) => c.fn === "claim_source_refund_notification_delivery"), !waits, channel);
    assertEquals([db.notification_outbox[0].status, !!db.notification_outbox[0].parked_at], waits ? ["retry_wait", true] : ["processing", false]);
  }
});

test("a reminder that says today or tomorrow is queued with the end of that", async () => {
  fresh();
  const now = new Date();
  const noon = (days: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days, 12)).toISOString();
  const plan = (n: number, scheduled_at: string) => ({ id: id(n), user_id: ANNA, card_data: { title: "Nok" }, scheduled_at, status: "confirmed", profiles: { timezone: "Africa/Lagos" } });
  db.calendar_entries = [plan(50, noon(1)), plan(51, noon(0))];
  for (const reminderType of ["tomorrow", "today"]) await post("notify-calendar-reminder", { reminderType });
  Object.assign(db.profiles.find((p) => p.id === ANNA)!, { timezone: "Africa/Lagos" });
  Object.assign(db.profiles.find((p) => p.id === BEN)!, { timezone: "Africa/Lagos", first_name: "Ben", birthday: new Date(Date.now() + HOUR).toISOString().slice(0, 10) });
  db.pairings = [{ id: id(52), user_a_id: ANNA, user_b_id: BEN }];
  await post("notify-birthday-reminder", {});
  const tomorrow = new Date(Date.now() + 25 * HOUR);
  db.custom_holidays = [{ id: id(53), user_id: ANNA, name: "Eid", month: tomorrow.getUTCMonth() + 1, day: tomorrow.getUTCDate(), year: null, person_id: null, paired_user_id: null, saved_people: null }];
  await post("notify-holiday-reminder", {});
  db.subscriptions = [{ user_id: ANNA, trial_ends_at: inHours(5), tier: "free", is_active: true }];
  await lifecycle(new Request("http://x/", { method: "POST", headers: { authorization: `Bearer ${SERVICE}` }, body: JSON.stringify({ lifecycleType: "trial_ending" }) }));
  const ends = Object.fromEntries(waiting().map((row) => [row.payload.legacy.type, row.payload.legacy.valid_until]));
  const tonight = endOfToday("Africa/Lagos");
  const same = (got: string, want: string) => assert(Math.abs(Date.parse(got) - Date.parse(want)) < 60_000, `${got} is not ${want}`);
  assertEquals(Object.keys(ends).sort(), ["birthday_reminder", "calendar_reminder_today", "calendar_reminder_tomorrow", "holiday_reminder", "trial_ending"]);
  same(ends.calendar_reminder_tomorrow, tonight < noon(1) ? tonight : noon(1));
  same(ends.calendar_reminder_today, noon(0));
  same(ends.birthday_reminder, tonight);
  same(ends.holiday_reminder, tonight);
  same(ends.trial_ending, db.subscriptions[0].trial_ends_at);
});

test("each kind that ends has an end from its own details", async () => {
  await Promise.resolve();
  const made = "2026-12-20T10:00:00.000Z";
  const details: Row = {
    reserved_for: "2026-12-21T10:00:00Z", startsAt: "2026-12-21T10:00:00Z", starts_at: "2026-12-21T10:00:00Z", event_date: "2026-12-21T10:00:00Z",
    hold_until: "2026-12-21T10:00:00Z", balance_due_at: "2026-12-21T10:00:00Z", grace_ends_on: "2026-12-21", payment_deadline: "2026-12-21T10:00:00Z",
    request_deadline: "2026-12-21T10:00:00Z", deadline_at: "2026-12-21T10:00:00Z", stops_on: "2026-12-21", month: "2026-12-15",
    escalationLevel: 1, unackedSeconds: 60, current_deadline: Date.parse("2026-12-21T10:00:00Z") / 1000,
  };
  const end = (kind: string, data = details, more: Row = {}) => momentEnd({ category_key: kind, payload: data, created_at: made, ...more });
  for (const kind of KINDS_THAT_END) assert(end(kind)! > Date.parse(made), kind);
  assertEquals(end("business.venue_order_unacknowledged"), Date.parse("2026-12-20T10:04:00Z"));
  assertEquals(end("consumer.local.submit_reminder"), Date.parse("2027-01-04T00:00:00Z"));
  // A deadline that was over when it was made says something else; an end the sender gave is an end.
  assertEquals(end("venue_visit_reminder", { starts_at: "2026-12-19T10:00:00Z" }), null);
  assertEquals(end("venue_visit_reminder", { starts_at: "2026-12-19T10:00:00Z" }, { valid_until: "2026-12-19T10:00:00Z" }), Date.parse("2026-12-19T10:00:00Z"));
  for (const stays of ["buyer_refund_issued", "business.order_paid", "business.payout_paid", "rsvp_approved"]) assertEquals(end(stays), null, stays);
  assertEquals(endOfToday("Africa/Lagos", new Date("2026-12-20T22:30:00Z")), "2026-12-20T23:00:00.000Z");
  assertEquals(endOfToday("no/where", new Date("2026-12-20T22:30:00Z")), "2026-12-21T00:00:00.000Z");
});
