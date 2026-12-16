// MINGLA-INVARIANT: I-4928-REMIND-GATES | issue #4928 | A reminder email is sent only when every spec §4.2 check passes in order (flag on; reminders on for the event/brand and the person; not paid; not sold out, sales closed or started; not within 2 h of the start; not unsubscribed or suppressed; no host message since the previous reminder; at most 2 per address per event and 4 per address in 7 days, both re-checked by begin_send under one lock per address), outside 22:00-08:00 in the buyer's zone, and only after unfinished_checkout_begin_send re-confirms it under a lock; it goes as the brand (brandCampaignSender) in the fixed frame with one button and one-click global unsubscribe headers.
// #4928 S2 unfinished-checkout-remind.
import { assert, assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  buildReminderEmail,
  decideReminder,
  quietHoursUntil,
  type ReminderContext,
  resumeExpiresAt,
  runRemind,
  type RemindDeps,
} from "./remind.ts";
import { renderUnfinishedCheckoutReminder } from "../_shared/email/templates/unfinishedCheckoutReminder.ts";

const NOW = new Date("2026-12-20T12:00:00Z"); // 13:00 in Lagos
const EVENT = "49280000-0000-4000-8000-000000000001";
const TT = "49280000-0000-4000-8000-0000000000b1";

export function ctx(over: Partial<ReminderContext> = {}): ReminderContext {
  return {
    messageId: "49280000-0000-4000-8000-0000000000d1",
    kind: "reminder_1",
    state: "scheduled",
    dueAt: NOW.toISOString(),
    unfinishedId: "49280000-0000-4000-8000-0000000000e1",
    status: "unfinished",
    email: "ada@harmattan-guest.ng",
    name: "Ada Obi",
    remindersOn: true,
    clientTz: "Africa/Lagos",
    cart: { lines: [{ ticket_type_id: TT, qty: 2 }] },
    cartTotalMinor: 5275000,
    currency: "NGN",
    eventId: EVENT,
    eventDateId: null,
    brandId: "49280000-0000-4000-8000-0000000000f1",
    paid: false,
    flagOn: true,
    remindersEnabled: true,
    eventTitle: "Harmattan Nights",
    eventTimezone: "Africa/Lagos",
    eventLive: true,
    occurrenceStart: "2026-12-27T18:00:00Z",
    soldOut: false,
    quoteError: null,
    unsubscribed: false,
    canSend: true,
    hostMessageAfterPrevious: false,
    remindersSentThisRecord: 0,
    remindersSentToAddress7d: 0,
    reminder2DueAt: "2026-12-21T11:00:00Z",
    brandName: "Harmattan Club",
    brandSlug: "harmattan-club",
    brandContactEmail: "hello@harmattan.club",
    discount: null,
    ticketNames: { [TT]: "General" },
    ...over,
  };
}

Deno.test("SC-C1: a waiting person with every check passing is sent", () => {
  assertEquals(decideReminder(ctx(), NOW), { action: "send" });
});

// SC-C2 / SC-G2 / SC-C6, in the spec's order; each row is the FIRST failing check.
Deno.test("SC-C2: each rule skips with its reason, in order", () => {
  const cases: Array<[Partial<ReminderContext>, string]> = [
    [{ flagOn: false, paid: true }, "flag_off"],
    [{ remindersEnabled: false, paid: true }, "host_off"],
    [{ remindersOn: false, paid: true }, "person_stopped"],
    [{ paid: true, soldOut: true }, "paid"],
    [{ status: "paid" }, "not_waiting"],
    [{ eventLive: false }, "event_gone"],
    [{ quoteError: "ticket_sales_ended", unsubscribed: true }, "sales_closed"],
    [{ quoteError: "event_already_ended" }, "event_started"],
    [{ soldOut: true, unsubscribed: true }, "sold_out"],
    [{ occurrenceStart: "2026-12-20T11:00:00Z" }, "event_started"],
    [{ occurrenceStart: "2026-12-20T13:30:00Z" }, "starts_soon"],
    [{ unsubscribed: true, canSend: false }, "unsubscribed"],
    [{ canSend: false }, "suppressed"],
    [{ remindersSentThisRecord: 2 }, "cap_event"],
    [{ remindersSentToAddress7d: 4 }, "cap_week"],
    [{ email: null }, "no_email"],
  ];
  for (const [over, reason] of cases) {
    assertEquals(decideReminder(ctx(over), NOW), { action: "skip", state: "skipped_rule", reason }, reason);
  }
  assertEquals(decideReminder(ctx({ hostMessageAfterPrevious: true }), NOW), {
    action: "skip",
    state: "skipped_host_message",
    reason: "host_message",
  });
  assertEquals(decideReminder(ctx({ remindersSentToAddress7d: 3 }), NOW), { action: "send" });
});

Deno.test("SC-C3: due 23:30 in the buyer's zone goes out at 08:00 there; 07:59 too; 08:00 sends", () => {
  assertEquals(quietHoursUntil(new Date("2026-12-20T22:30:00Z"), "Africa/Lagos", null), "2026-12-21T07:00:00.000Z");
  assertEquals(quietHoursUntil(new Date("2026-12-21T06:59:00Z"), "Africa/Lagos", null), "2026-12-21T07:00:00.000Z");
  assertEquals(quietHoursUntil(new Date("2026-12-21T07:00:00Z"), "Africa/Lagos", null), null);
  // Falls back to the event's zone, then UTC, when the buyer's is unusable.
  assertEquals(quietHoursUntil(new Date("2026-12-20T23:30:00Z"), "Not/AZone", "Europe/London"), "2026-12-21T08:00:00.000Z");
  assertEquals(
    decideReminder(ctx(), new Date("2026-12-20T22:30:00Z")),
    { action: "defer", dueAt: "2026-12-21T07:00:00.000Z" },
  );
});

Deno.test("Q6: the link lasts 24 h after Reminder 2, capped at the start", () => {
  assertEquals(resumeExpiresAt(ctx(), NOW), "2026-12-22T11:00:00.000Z");
  assertEquals(resumeExpiresAt(ctx({ occurrenceStart: "2026-12-21T20:00:00Z" }), NOW), "2026-12-21T20:00:00.000Z");
});

const TOKEN = "tok_abcdefghijklmnopqrstuvwxyz0123456789ABCD";

Deno.test("email: Reminder 1 copy, brand sender and Reply-To, one solid button with no ring, unsubscribe", () => {
  const e = buildReminderEmail({ ctx: ctx(), token: TOKEN, unsubscribeToken: "u.sig", webOrigin: "https://host.usemingla.com/" });
  assertEquals(e.subject, "Your Harmattan Nights tickets are one tap away");
  assertEquals(e.from, "Harmattan Club <harmattanclub@campaigns.usemingla.com>");
  assertEquals(e.replyTo, "hello@harmattan.club");
  assertEquals(e.finishUrl, `https://host.usemingla.com/checkout/${EVENT}?resume=${TOKEN}`);
  assertEquals(e.unsubscribeUrl, "https://usemingla.com/unsubscribe/u.sig?scope=global");
  assertStringIncludes(e.html, "Your details are saved.");
  assertStringIncludes(e.html, "Finish in one tap.");
  assertStringIncludes(e.html, "Hi Ada, you started booking tickets for Harmattan Nights with Harmattan Club but didn&#39;t finish.");
  assertStringIncludes(e.html, "2 × General");
  assertStringIncludes(e.html, "₦52,750");
  assertStringIncludes(e.html, "Sun 27 Dec, 7:00 pm (Lagos time)");
  assertStringIncludes(e.html, "Sent for Harmattan Club because you started a checkout on Mingla.");
  assertStringIncludes(e.html, "Unsubscribe");
  assertEquals((e.html.match(/border-radius:999px;background:#111110/g) ?? []).length, 1, "one button");
  assertEquals(/EB7825|box-shadow:0 0 0 3px/i.test(e.html), false, "no orange ring");
  assertStringIncludes(e.text, `Finish booking: ${e.finishUrl}`);
});

Deno.test("email: Reminder 2 with a code shows the box and carries &code=; without one, no box", () => {
  const withCode = buildReminderEmail({
    ctx: ctx({
      kind: "reminder_2",
      discount: { id: "d1", code: "COMEBACK10", valueType: "percent", valueBps: 1000, valueMinor: null, currency: null },
    }),
    token: TOKEN,
    unsubscribeToken: "u.sig",
    webOrigin: "https://host.usemingla.com",
  });
  assertEquals(withCode.subject, "Still coming to Harmattan Nights?");
  assertStringIncludes(withCode.html, "Harmattan Club added a code for you: COMEBACK10, 10% off. It&#39;s already applied when you tap the button.");
  assert(withCode.finishUrl.endsWith("&code=COMEBACK10"));
  assertEquals(withCode.discountId, "d1");
  assertStringIncludes(withCode.html, "your 2 tickets are still in your cart. This is the last reminder we&#39;ll send.");
  const noCode = buildReminderEmail({ ctx: ctx({ kind: "reminder_2" }), token: TOKEN, unsubscribeToken: "u", webOrigin: "https://h" });
  assertEquals(noCode.html.includes("added a code for you"), false);
  assertEquals(noCode.finishUrl.includes("&code="), false);
  // A code is never put in Reminder 1.
  const r1 = buildReminderEmail({
    ctx: ctx({ discount: { id: "d1", code: "X", valueType: "percent", valueBps: 1000, valueMinor: null, currency: null } }),
    token: TOKEN, unsubscribeToken: "u", webOrigin: "https://h",
  });
  assertEquals(r1.discountId, null);
});

Deno.test("email: brand, event and name text are escaped; no name reads 'Hi there,'; one ticket reads 'a ticket'", () => {
  const r = renderUnfinishedCheckoutReminder({
    kind: "reminder_1", brandName: "<script>alert(1)</script>", eventTitle: "A&B <b>", occurrenceName: null,
    whenLine: null, ticketsLine: "1 × VIP", ticketCount: 1, totalLine: "£25", firstName: null,
    finishUrl: "https://h/x?a=1&b=2", unsubscribeUrl: "https://u", code: null, supportEmail: "s@x.com", footerAddress: "Addr",
  });
  assertEquals(r.html.includes("<script>"), false);
  assertStringIncludes(r.html, "&lt;script&gt;");
  assertStringIncludes(r.html, "Hi there, you started booking a ticket for A&amp;B &lt;b&gt;");
});

function deps(contexts: ReminderContext[], over: Partial<RemindDeps> = {}) {
  const marks: Array<[string, string, string | null, string | null | undefined]> = [];
  const sends: Array<Record<string, unknown>> = [];
  const begins: string[] = [];
  const d: RemindDeps = {
    isServiceBearer: (r) => r.headers.get("authorization") === "Bearer svc",
    claimDue: () => Promise.resolve(contexts),
    mark: (id, state, reason, dueAt) => {
      marks.push([id, state, reason, dueAt]);
      return Promise.resolve();
    },
    beginSend: (id) => {
      begins.push(id);
      return Promise.resolve(true);
    },
    signUnsubscribe: () => Promise.resolve("u.sig"),
    sendEmail: (input) => {
      sends.push(input);
      return Promise.resolve({ ok: true });
    },
    hasProviderKey: () => true,
    webOrigin: "https://host.usemingla.com",
    now: () => NOW,
    randomToken: () => TOKEN,
    sha256Hex: () => Promise.resolve("a".repeat(64)),
    log: () => {},
    ...over,
  };
  return { d, marks, sends, begins };
}
const post = (auth = "Bearer svc") => new Request("https://x/", { method: "POST", headers: { authorization: auth } });

Deno.test("run: only the service bearer; flag off sends nothing and claims are released as skipped", async () => {
  const anon = deps([ctx()]);
  assertEquals((await runRemind(post("Bearer anon"), anon.d)).status, 401);
  assertEquals(anon.sends.length, 0);
  const off = deps([ctx({ flagOn: false })]);
  await runRemind(post(), off.d);
  assertEquals(off.sends.length, 0);
  assertEquals(off.begins.length, 0);
  assertEquals(off.marks[0].slice(1, 3), ["skipped_rule", "flag_off"]);
});

Deno.test("run: unsubscribed, suppressed, paid or capped people are never emailed", async () => {
  for (const over of [{ unsubscribed: true }, { canSend: false }, { paid: true }, { remindersSentToAddress7d: 4 }, { remindersSentThisRecord: 2 }]) {
    const h = deps([ctx(over)]);
    await runRemind(post(), h.d);
    assertEquals(h.sends.length, 0, JSON.stringify(over));
  }
});

// FAILS-ON-REVERT: send before begin_send (or ignore its false) and a person who paid between the
// claim and the send is emailed.
Deno.test("run: paid between claim and send (begin_send false) -> no email, released as skipped", async () => {
  const h = deps([ctx()], { beginSend: () => Promise.resolve(false) });
  await runRemind(post(), h.d);
  assertEquals(h.sends.length, 0);
  assertEquals(h.marks[0].slice(1, 3), ["skipped_rule", "changed_before_send"]);
});

Deno.test("run: a send goes to the address as the brand with one-click unsubscribe; provider failure is marked failed", async () => {
  const h = deps([ctx()]);
  const res = await runRemind(post(), h.d);
  assertEquals((await res.json()).sent, 1);
  assertEquals(h.sends.length, 1);
  assertEquals(h.sends[0].to, "ada@harmattan-guest.ng");
  assertEquals(h.sends[0].from, "Harmattan Club <harmattanclub@campaigns.usemingla.com>");
  assertEquals(h.sends[0].unsubscribeUrl, "https://usemingla.com/unsubscribe/u.sig?scope=global");
  assertEquals(h.sends[0].idempotencyKey, "unfinished-checkout-49280000-0000-4000-8000-0000000000d1");
  const fail = deps([ctx()], { sendEmail: () => Promise.resolve({ ok: false, error: "provider_500" }) });
  await runRemind(post(), fail.d);
  assertEquals(fail.marks[0].slice(1, 3), ["failed", "provider_500"]);
  const deferred = deps([ctx()], { now: () => new Date("2026-12-20T22:30:00Z") });
  await runRemind(post(), deferred.d);
  assertEquals(deferred.marks[0], [ctx().messageId, "scheduled", null, "2026-12-21T07:00:00.000Z"]);
  assertEquals(deferred.sends.length, 0);
});

// #4928 S2 rework (P3): a code that stopped applying between the claim and the send (the brand's
// discounts switched off, the code paused) is never promised. begin_send refuses the code; the
// reminder then goes without it, never with it.
// FAILS-ON-REVERT: drop the retry without the code and the email is lost (no send); send the first
// build anyway and the email carries &code= and the code box.
Deno.test("run: Reminder 2 whose code no longer applies at send time goes without the code", async () => {
  const discount = { id: "d1", code: "COMEBACK10", valueType: "percent" as const, valueBps: 1000, valueMinor: null, currency: null };
  const asked: Array<string | null> = [];
  const h = deps([ctx({ kind: "reminder_2", discount })], {
    beginSend: (_id, _hash, _exp, discountId) => {
      asked.push(discountId);
      return Promise.resolve(discountId === null);
    },
  });
  await runRemind(post(), h.d);
  assertEquals(asked, ["d1", null]);
  assertEquals(h.sends.length, 1);
  assert(!String(h.sends[0].html).includes("COMEBACK10"), "no code in the email");
  assert(!String(h.sends[0].html).includes("code="), "no &code= on the link");
  assertEquals(h.marks.length, 0);
});

Deno.test("run: Reminder 2 with a code that still applies is sent with it, in one begin_send", async () => {
  const discount = { id: "d1", code: "COMEBACK10", valueType: "percent" as const, valueBps: 1000, valueMinor: null, currency: null };
  const asked: Array<string | null> = [];
  const h = deps([ctx({ kind: "reminder_2", discount })], {
    beginSend: (_id, _hash, _exp, discountId) => {
      asked.push(discountId);
      return Promise.resolve(true);
    },
  });
  await runRemind(post(), h.d);
  assertEquals(asked, ["d1"]);
  assertStringIncludes(String(h.sends[0].html), "COMEBACK10");
});
