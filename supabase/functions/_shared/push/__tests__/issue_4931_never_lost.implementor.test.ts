// MINGLA-INVARIANT: I-4931-UNKNOWN-TEXT-NOT-TWICE | issue #4931 | A text that was handed over without an answer may have gone, and a text has no key that stops a second one. Its delivery stays failed with this reason, and nothing takes it up again: not a later try here, nor issue_3720_claim_notification_channel. An email has such a key, so it is tried again.
// MINGLA-INVARIANT: I-4931-EMAIL-NEVER-WAITS | issue #4931 | Alert settings decide about the bell and the push only. An email or a text goes at once whatever they say, and never twice however often its alert is tried.
// MINGLA-INVARIANT: I-4931-NEVER-LOST-NEVER-GUESSED | issue #4931 | An alert whose settings cannot be read is neither sent on a guess nor dropped: it waits in the queue under its own key, or the caller hears that it did not go.
// MINGLA-INVARIANT: I-4931-QUEUED-IS-QUEUED | issue #4931 | True means this very message is in the queue. A newer message of the same chat takes the place of the one that waits, even while a run is sending that one: the run only finishes a row it still holds.
// MINGLA-INVARIANT: I-4931-WAITING-DOES-NOT-FLOOD | issue #4931 | What waits for unreadable settings is asked for with one read per run, never sent on its way to find out, so the other alerts of that minute are not held up.
// MINGLA-INVARIANT: I-4931-NOT-AFTER-ITS-MOMENT | issue #4931 | An alert that is only true for a while (momentEnds.ts) is never sent after its end. It is recorded as expired, not as sent.
// MINGLA-INVARIANT: I-4931-EMAIL-WAITS-FOR-OPT-OUTS-ONLY | issue #4931 | An email or text that could not go because can_send could not be read goes as soon as can_send answers, also while alert settings still cannot be read. It never goes without that answer.
// #4931: an alert whose settings cannot be read is not guessed at and not dropped. It waits in the
// queue under its own key and goes once when they can be read, payment alerts above all.
// FAILS-ON-REVERT: without the queue in saveInboxRow every test here loses the message; without
// waitForSettings in the drain "a long failure costs no tries" gives up after three.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ANNA, broken, calls, db, id, mail, mails, oldProvider, post, queued, reset, type Row, rpcs, SERVICE, start, test } from "./issue_4931_inbox_harness.ts";
import { PRODUCTION_BUSINESS_WEB_ORIGIN } from "../../businessWebOrigin.ts";
import { scrubbed } from "../privateLinks.ts";
import { sendPush, type PushPayload } from "../../push-utils.ts";

await start("notify-dispatch");
const { handleNotifyOutboxDrain } = await import("../../../notify-outbox-drain/index.ts");

const rows = () => db.notifications ?? [];
const waiting = () => db.notification_outbox ?? [];
const down = () => new Response(JSON.stringify({ message: "timeout" }), { status: 500, headers: { "content-type": "application/json" } });
const settings = (answer: Row | "unreadable") => {
  rpcs.push_alert_rule_v1 = answer === "unreadable" ? down : () => answer;
};
function fresh() {
  reset();
  db.notification_categories = ["buyer_refund_issued", "buyer_purchase_confirmation"]
    .map((key) => ({ key, active: true, default_channels: ["inapp", "push", "email", "sms"] }));
  // The same answers as the real functions, from the same table.
  rpcs.issue_3720_claim_notification_channel = (a) => {
    const all = db.notification_deliveries ??= [];
    let row = all.find((d) => d.notification_id === a.p_notification_id && d.channel === a.p_channel);
    if (row && (row.status !== "failed" || row.failed_reason === "delivery_ambiguous")) return { outcome: "terminal", deliveryId: row.id, status: row.status, providerMessageId: null };
    if (row) row.status = "queued";
    else all.push(row = { id: crypto.randomUUID(), notification_id: a.p_notification_id, channel: a.p_channel, status: "queued" });
    return { outcome: "claimed", deliveryId: row.id, status: "queued", providerMessageId: null };
  };
  rpcs.issue_3720_complete_notification_channel = (a) => {
    Object.assign(db.notification_deliveries.find((d) => d.id === a.p_delivery_id)!, { status: a.p_status, failed_reason: a.p_failed_reason });
    return true;
  };
}
/** One run of the minute job. Whatever waits for a later try is due. */
async function drain() {
  rpcs.claim_notification_outbox = () => {
    const due = waiting().filter((row) => ["pending", "retry_wait"].includes(row.status));
    for (const row of due) row.status = "processing";
    const taken = structuredClone(due);
    delete rpcs.claim_notification_outbox;
    rpcs.claim_notification_outbox = () => [];
    return taken;
  };
  await handleNotifyOutboxDrain(new Request("http://x/", { method: "POST", headers: { authorization: `Bearer ${SERVICE}` }, body: "{}" }));
}

const host = (type: string, title: string, body: string, data: Row): Row => ({
  userId: ANNA, brandId: id(9), type, title, body, data, deepLink: `mingla-business://brand/${id(9)}/payments`, idempotencyKey: `${type}:1:${ANNA}`,
});
const buyer = (category_key: string, payload: Row): Row => ({
  category_key, user_id: ANNA, contact: null, idempotency_key: `${category_key}:1`,
  payload: { order_id: id(40), event_id: id(41), event_title: "Rooftop", brand_name: "Order", timezone: "Africa/Lagos", ...payload },
});
const SEVEN: [string, Row][] = [
  ["refund processed (host)", host("business.refund_processed", "Refund processed", "$50.00 was refunded.", { orderId: id(40) })],
  ["new sale", host("business.order_paid", "New sale", "You earned $45.00.", { order_id: id(40), event_id: id(41) })],
  ["payout sent", host("business.payout_paid", "Payout sent", "₦5,000 is on its way.", {})],
  ["dispute opened", host("business.dispute_opened", "Dispute opened", "A $50.00 charge is disputed.", { disputeId: "d1" })],
  ["instalment failed (host)", host("business.installment_failed", "Payment failed", "A payment failed.", { orderId: id(40) })],
  ["refund issued (buyer)", buyer("buyer_refund_issued", { amount_cents: 5000, currency: "USD" })],
  ["ticket confirmed (buyer)", buyer("buyer_purchase_confirmation", {})],
];

test("each payment alert waits, once however often it is asked for, and goes once", async () => {
  for (const [name, message] of SEVEN) {
    fresh();
    settings({ on: true });
    await post("notify-dispatch", message);
    const want = [rows()[0].title, rows()[0].body, rows()[0].deep_link, queued[0].title, queued[0].body, queued[0].data.deepLink];

    fresh();
    settings("unreadable");
    for (const _ of [1, 2]) assertEquals((await post("notify-dispatch", message, 202)).reason, "queued", name);
    assertEquals([rows().length, queued.length, oldProvider.length, waiting().length], [0, 0, 0, 1], name);
    settings({ on: true });
    await drain();
    assertEquals([rows()[0].title, rows()[0].body, rows()[0].deep_link, queued[0].title, queued[0].body, queued[0].data.deepLink], want, name);
    await drain();
    await post("notify-dispatch", message);
    assertEquals([rows().length, queued.length, waiting().length, waiting()[0].status], [1, 1, 1, "done"], name);
  }
});

test("asked again after the settings came back and before the queue ran: one row, one push", async () => {
  for (const [name, message] of [SEVEN[0], SEVEN[5]]) {
    fresh();
    settings("unreadable");
    await post("notify-dispatch", message, 202);
    settings({ on: true });
    await post("notify-dispatch", message);
    await drain();
    assertEquals([rows().length, queued.length, waiting()[0].status], [1, 1, "done"], name);
  }
});

test("a long failure costs no tries, and one that turns out to be off sends nothing", async () => {
  for (const [on, want] of [[true, 1], [false, 0]] as const) {
    fresh();
    settings("unreadable");
    await post("notify-dispatch", SEVEN[3][1], 202);
    for (let i = 0; i < 4; i++) {
      await drain();
      assertEquals([waiting()[0].status, waiting()[0].attempts ?? 0, rows().length], ["retry_wait", 0, 0]);
      assert(Date.parse(waiting()[0].next_attempt_at) - Date.now() <= 15 * 60_000);
    }
    settings({ on });
    await drain();
    assertEquals([rows().length, queued.length, waiting()[0].status], [want, want, "done"]);
  }
});

test("if it cannot be queued either, the caller is told and nothing is sent", async () => {
  for (const [message, status] of [[SEVEN[3][1], 503], [SEVEN[5][1], 400]] as const) {
    fresh();
    settings("unreadable");
    broken.add("notification_outbox");
    const answer = await post("notify-dispatch", message, status);
    assertEquals([answer.success, answer.reason, rows().length, queued.length], [false, "alert_settings_unavailable", 0, 0]);
  }
});

test("a message the queue once gave up on gets another go when it is asked for again", async () => {
  fresh();
  settings("unreadable");
  await post("notify-dispatch", SEVEN[0][1], 202);
  Object.assign(waiting()[0], { status: "failed", attempts: 3 });
  await post("notify-dispatch", SEVEN[0][1], 202);
  assertEquals([waiting().length, waiting()[0].status, waiting()[0].attempts], [1, "pending", 0]);
});

test("a pay link is never stored: from the queue the push goes as its row does", async () => {
  fresh();
  settings("unreadable");
  const link = `${PRODUCTION_BUSINESS_WEB_ORIGIN}/pay/${"a".repeat(43)}`;
  const message = {
    transientPayLinkPush: true, userId: ANNA, type: "installment_pay_link", title: "Your next payment",
    body: "$20.00 is due. Tap to pay securely", data: { orderId: id(40), url: link }, deepLink: link, oneSignalIdempotencyKey: id(60),
  };
  assertEquals((await post("notify-dispatch", message, 202)).reason, "queued");
  assert(!JSON.stringify(db).includes("/pay/"));
  settings({ on: true });
  await drain();
  assertEquals([rows().length, queued.length, queued[0].body], [1, 1, "$20.00 is due. We sent you a link to pay"]);
  assert(!JSON.stringify([rows(), queued]).includes("/pay/"));
});

// FAILS-ON-REVERT: with only "Tap to pay securely" handled this one reads "Pay $50.00 here:" with nothing after it.
test("a waiting pay link says what to do in whole words and opens the order", async () => {
  const link = `${PRODUCTION_BUSINESS_WEB_ORIGIN}/pay/${"a".repeat(43)}`;
  for (const [body, want] of [
    [`Pay $50.00 here: ${link}`, "Pay $50.00 with the link we sent you."],
    ["Pay $50.00 here:", "Pay $50.00 with the link we sent you."],
    [`Pay ${link} before Friday.`, "Pay with the link we sent you before Friday."],
    ["Your payment for Rooftop is due soon. Tap to pay securely.", "Your payment for Rooftop is due soon. We sent you a link to pay."],
    ["Your bank needs you to approve your payment for Rooftop.", "Your bank needs you to approve your payment for Rooftop."],
  ]) {
    fresh();
    settings("unreadable");
    await post("notify-dispatch", {
      transientPayLinkPush: true, userId: ANNA, type: "installment_pay_link", title: "Your next payment is due",
      body, data: { orderId: id(40), url: link }, deepLink: link, oneSignalIdempotencyKey: id(60),
    }, 202);
    settings({ on: true });
    await drain();
    assertEquals([rows()[0].body, queued[0].body], [want, want]);
    assert(queued[0].data.deepLink.endsWith(`purchases/order/${id(40)}`), queued[0].data.deepLink);
  }
});

test("an address and a private button never go in the queued message", async () => {
  fresh();
  settings("unreadable");
  await post("notify-dispatch", { ...SEVEN[5][1], contact: "+15555550100" }, 202);
  assertEquals([waiting()[0].contact, JSON.stringify(waiting()[0].payload).includes("5555550100")], ["+15555550100", false]);
  assertEquals(
    scrubbed({ a: ["see https://x.test/pay/abc now"], email_cta: { url: "x" }, b: { url: "https://x.test/claim?t=1", id: 4 } }),
    { a: ["see … now"], b: { url: "…", id: 4 } },
  );
});

test("news whose push switch cannot be read is saved, not pushed on a guess, and pushed once it can be", async () => {
  fresh();
  settings({ on: true });
  db.notification_categories = [{ key: "mingla_updates", active: true, default_channels: ["inapp", "push"] }];
  const claims = new Map<string, string>();
  rpcs.issue_3720_claim_notification_channel = (a) => {
    const slot = `${a.p_notification_id}:${a.p_channel}`, was = claims.get(slot);
    return { outcome: was === "delivered" || was === "sent" ? "terminal" : "claimed", deliveryId: slot, status: was ?? "queued", providerMessageId: null };
  };
  rpcs.issue_3720_complete_notification_channel = (a) => {
    claims.set(a.p_delivery_id, a.p_status);
    return true;
  };
  db.notification_outbox = [{
    id: id(70), category_key: "mingla_updates", user_id: ANNA, contact: null, idempotency_key: "news-1", status: "pending", attempts: 0,
    created_at: new Date().toISOString(), payload: { title: "News", body: "Hello", deep_link: "mingla://home" },
  }];
  rpcs.can_send = down;
  await drain();
  assertEquals([rows().length, queued.length, waiting()[0].status], [1, 0, "retry_wait"]);
  rpcs.can_send = () => true;
  await drain();
  await drain();
  assertEquals([rows().length, queued.length, waiting()[0].status], [1, 1, "done"]);
});

test("sendPush refuses a push without its saved row, in both apps and for an invitation", async () => {
  for (const rowId of [undefined, null, "", " "]) {
    for (const app of ["consumer", "business"] as const) {
      reset();
      let why = "";
      const push = { targetUserId: ANNA, rowId, title: "a", body: "b", app, onRejected: (code: string) => why = code } as unknown as PushPayload;
      assertEquals([await sendPush(push), why, queued.length, oldProvider.length], [false, "push_row_missing", 0, 0]);
    }
    const invite = await sendPush({ targetUserId: ANNA, rowId, title: "a", body: "b", offeringAttemptId: id(1) } as unknown as Parameters<typeof sendPush>[0]) as unknown as Row;
    assertEquals([invite.outcome, invite.safeCode, queued.length, oldProvider.length], ["definitive_unsent_terminal", "push_row_missing", 0, 0]);
  }
});

const MAIL = "anna@example.test";
const mailed = () => mails.filter((m) => m.by === "email").map((m) => m.to);

// FAILS-ON-REVERT: without `meanwhile` in saveInboxRow no email leaves here until the drain runs.
test("the email goes at once and once; only the bell row and the push wait", async () => {
  const message = { ...SEVEN[6][1], contact: MAIL };
  fresh();
  settings("unreadable");
  const first = await post("notify-dispatch", message, 202);
  assertEquals([first.reason, first.deliveries.filter((d: Row) => d.channel === "email").map((d: Row) => d.status)], ["queued", ["sent"]]);
  assertEquals([mailed(), rows().length, queued.length], [[MAIL], 0, 0]);
  await post("notify-dispatch", message, 202);
  await drain();
  assertEquals([mailed().length, waiting()[0].status], [1, "retry_wait"]);
  settings({ on: true });
  await drain();
  await post("notify-dispatch", message);
  assertEquals([mailed().length, rows().length, queued.length, waiting()[0].status], [1, 1, 1, "done"]);
  assertEquals(db.notification_deliveries.filter((d) => d.channel === "email").map((d) => [d.status, d.notification_id]), [["sent", rows()[0].id]]);
});

test("a text goes at once and once too", async () => {
  const message = { ...SEVEN[6][1], contact: "+12025550123", country_code: "US" };
  fresh();
  settings("unreadable");
  await post("notify-dispatch", message, 202);
  await post("notify-dispatch", message, 202);
  assertEquals(mails.map((m) => m.by), ["sms"]);
  settings({ on: true });
  await drain();
  assertEquals([mails.length, rows().length, queued.length], [1, 1, 1]);
});

test("an email that failed is tried again from the queue, and one nobody can remember is not sent", async () => {
  const message = { ...SEVEN[6][1], contact: MAIL };
  for (const later of [false, true]) {
    fresh();
    settings("unreadable");
    mail.down = true;
    await post("notify-dispatch", message, 202);
    mail.down = false;
    if (later) settings({ on: true });
    await drain();
    settings({ on: true });
    await drain();
    assertEquals([mailed().length, rows().length, queued.length], [1, 1, 1]);
  }
  fresh();
  settings("unreadable");
  broken.add("notification_deliveries");
  await post("notify-dispatch", message, 202);
  assertEquals(mails.length, 0);
  broken.clear();
  settings({ on: true });
  await drain();
  assertEquals([mailed().length, queued.length], [1, 1]);
});

// FAILS-ON-REVERT: with a plain neq on failed_reason a row without a reason is never taken up again.
test("an email or a text that failed without a reason is tried again, once", async () => {
  for (const contact of [MAIL, "+12025550123"]) {
    const message = { ...SEVEN[6][1], contact, country_code: "US" };
    fresh();
    settings("unreadable");
    mail.down = true;
    await post("notify-dispatch", message, 202);
    mail.down = false;
    const [row] = db.notification_deliveries;
    assertEquals([row.status, row.notification_id ?? null], ["failed", null]);
    row.failed_reason = null;
    mails.length = 0;
    await post("notify-dispatch", message, 202);
    assertEquals([mails.length, row.status], [1, "sent"]);
    await post("notify-dispatch", message, 202);
    assertEquals(mails.length, 1);
  }
});

const TEXT = { ...SEVEN[6][1], contact: "+12025550123", country_code: "US" };
const texts = () => db.notification_deliveries.filter((d) => d.channel === "sms").map((d) => [d.status, d.failed_reason]);

// FAILS-ON-REVERT: without OUTCOME_UNKNOWN the text goes again from the queue.
test("a text whose answer was lost does not go twice, and its record says so; an email with the same key is tried again", async () => {
  for (const readable of [false, true]) {
    fresh();
    settings(readable ? { on: true } : "unreadable");
    mail.lost = true;
    await post("notify-dispatch", TEXT, readable ? 200 : 202);
    mail.lost = false;
    assertEquals([mails.length, texts()], [1, [["failed", "delivery_ambiguous"]]]);
    await post("notify-dispatch", TEXT, readable ? 200 : 202);
    if (!readable) await drain();
    settings({ on: true });
    await drain();
    await post("notify-dispatch", TEXT);
    assertEquals([mails.length, rows().length, texts()], [1, 1, [["failed", "delivery_ambiguous"]]]);
  }
  // The run that was sending it was cut off, and nobody came back for ten minutes.
  fresh();
  settings("unreadable");
  await post("notify-dispatch", TEXT, 202);
  Object.assign(db.notification_deliveries[0], { status: "queued", attempt_at: new Date(Date.now() - 600_000).toISOString() });
  settings({ on: true });
  await drain();
  assertEquals([mails.length, texts()], [1, [["failed", "delivery_ambiguous"]]]);
  // Refused is not unknown: it goes when it can.
  fresh();
  settings("unreadable");
  mail.down = true;
  await post("notify-dispatch", TEXT, 202);
  mail.down = false;
  settings({ on: true });
  await drain();
  assertEquals([mails.length, texts()], [1, [["sent", null]]]);
  fresh();
  settings("unreadable");
  mail.lost = true;
  await post("notify-dispatch", { ...SEVEN[6][1], contact: MAIL }, 202);
  mail.lost = false;
  await drain();
  assertEquals(mails.map((m) => m.key), Array(2).fill(`${SEVEN[6][1].idempotency_key}:email`));
});

// FAILS-ON-REVERT: without optOutsReader in the drain it waits until the settings can be read.
test("an email or text goes as soon as opt-outs can be read, whatever the settings do, and never before", async () => {
  for (const contact of [MAIL, TEXT.contact]) {
    // Opt-outs first, then the settings; and the other way round.
    for (const first of ["opt-outs", "settings"]) {
      fresh();
      settings("unreadable");
      rpcs.can_send = down;
      await post("notify-dispatch", { ...TEXT, contact }, 202);
      for (let run = 0; run < 3; run++) await drain();
      assertEquals([mails.length, waiting()[0].status, waiting()[0].attempts ?? 0], [0, "retry_wait", 0]);
      // However long it lasted, the next try is a minute away.
      waiting()[0].parked_at = new Date(Date.now() - 5 * 3_600_000).toISOString();
      const asked = calls.length;
      await drain();
      assert(Date.parse(waiting()[0].next_attempt_at) - Date.now() <= 60_000);
      assertEquals(calls.slice(asked).map((c) => c.fn).filter((fn) => fn !== "claim_notification_outbox" && /push_alert_rule|can_send/.test(fn)), ["push_alert_rule_v1", "can_send"]);
      if (first === "opt-outs") delete rpcs.can_send;
      else settings({ on: true });
      await drain();
      assertEquals([mails.length, rows().length, waiting()[0].status], first === "opt-outs" ? [1, 0, "retry_wait"] : [0, 1, "retry_wait"]);
      if (first === "opt-outs") settings({ on: true });
      else delete rpcs.can_send;
      await drain();
      await drain();
      assertEquals([mails.length, rows().length, queued.length, waiting()[0].status, waiting()[0].last_error], [1, 1, 1, "done", null]);
    }
    // One the database put in the queue, with the settings fine.
    fresh();
    settings({ on: true });
    db.notification_outbox = [{ id: id(70), ...TEXT, contact, status: "pending", created_at: new Date().toISOString() }];
    rpcs.can_send = down;
    for (let run = 0; run < 4; run++) await drain();
    assertEquals([mails.length, rows().length, waiting()[0].status], [0, 1, "retry_wait"]);
    // The words the database knows it by: counted in Admin, and last in the queue (20290325144931).
    assert(/: email or text not tried: /.test(waiting()[0].last_error), waiting()[0].last_error);
    delete rpcs.can_send;
    await drain();
    assertEquals([mails.length, rows().length, queued.length, waiting()[0].status], [1, 1, 1, "done"]);
    // They said no: it never goes.
    fresh();
    settings("unreadable");
    rpcs.can_send = down;
    await post("notify-dispatch", { ...TEXT, contact }, 202);
    rpcs.can_send = (a) => a.p_channel === "push" || a.p_channel === "inapp";
    await drain();
    settings({ on: true });
    await drain();
    assertEquals([mails.length, rows().length, queued.length], [0, 1, 1]);
  }
});

test("an alert that is off sends its email once, also when it is asked again", async () => {
  fresh();
  settings({ on: false });
  const message = { ...SEVEN[6][1], contact: MAIL };
  for (const _ of [1, 2]) await post("notify-dispatch", message);
  assertEquals([mailed().length, rows().length, queued.length], [1, 0, 0]);
  settings({ on: true });
  await post("notify-dispatch", message);
  assertEquals([mailed().length, rows().length], [1, 1]);
});

const chat = (n: number, body: string): Row => ({
  userId: ANNA, type: "board_message_received", title: "Lagos trip", body, data: { sessionId: id(80), messageId: id(n) },
  idempotencyKey: `board_message:${id(80)}:${ANNA}:1`,
});

// FAILS-ON-REVERT: sendLater used to answer "queued" for the second message and keep the first.
test("of two group chat messages that wait, the newest is the one that comes, once", async () => {
  for (const meanwhile of ["pending", "retry_wait", "failed", "done"]) {
    fresh();
    settings("unreadable");
    await post("notify-dispatch", chat(81, "first"), 202);
    waiting()[0].status = meanwhile;
    assertEquals((await post("notify-dispatch", chat(82, "second"), 202)).reason, "queued");
    assertEquals([waiting().length, waiting()[0].payload.legacy.body, waiting()[0].status], [1, "second", "pending"], meanwhile);
    settings({ on: true });
    await drain();
    await drain();
    assertEquals([rows().map((r) => r.body), queued.map((q) => q.body)], [["second"], ["second"]], meanwhile);
  }
});

test("a sender that pushes by itself gets its row from the queue, with no second push, and hears what the team chose", async () => {
  fresh();
  settings("unreadable");
  const nudge = { userId: ANNA, type: "explorer_save_nudge", title: "Save a place", body: "Start your list.", data: { step: 24 }, idempotencyKey: "nudge:1", skipPush: true };
  assertEquals((await post("notify-dispatch", nudge, 202)).notificationId, null);
  settings({ on: true, sound: "list" });
  await drain();
  assertEquals([rows().length, queued.length], [1, 0]);
  const again = await post("notify-dispatch", nudge);
  assertEquals([again.notificationId, again.listOnly, queued.length], [rows()[0].id, true, 0]);
});

// FAILS-ON-REVERT: without newestAt the older message takes the row back and rings after the newer one.
test("a chat message that waited does not take the place of a newer one that went before it", async () => {
  for (const wasThere of [false, true]) {
    fresh();
    settings({ on: true });
    if (wasThere) await post("notify-dispatch", chat(83, "before"));
    queued.length = 0;
    settings("unreadable");
    await post("notify-dispatch", chat(81, "first"), 202);
    settings({ on: true });
    await new Promise((later) => setTimeout(later, 5));
    await post("notify-dispatch", chat(82, "second"));
    await drain();
    assertEquals([rows().map((r) => r.body), queued.map((q) => q.body), waiting()[0].status], [["second"], ["second"], "done"], String(wasThere));
  }
});

test("a chat message that comes while the queue is sending the one before it is not lost", async () => {
  fresh();
  settings("unreadable");
  await post("notify-dispatch", chat(81, "first"), 202);
  let second: Promise<Row> | null = null;
  rpcs.push_alert_rule_v1 = () => {
    if (second) return down();
    // The run holds the first message now. The second arrives while the settings still cannot be read for it.
    second = post("notify-dispatch", chat(82, "second"), 202);
    return second.then(() => ({ on: true })) as unknown as Row;
  };
  await drain();
  assertEquals([rows().map((r) => r.body), waiting()[0].status], [["first"], "pending"]);
  settings({ on: true });
  await drain();
  assertEquals([rows().map((r) => r.body), queued.map((q) => q.body), waiting()[0].status], [["second"], ["first", "second"], "done"]);
});

// FAILS-ON-REVERT: without momentEnd in the drain each of these arrives after its end.
test("an alert that is only true for a while is dropped after its end; a sale still comes", async () => {
  const past = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const wait = (row: Row): Row => ({ id: crypto.randomUUID(), user_id: ANNA, contact: null, status: "pending", attempts: 0, created_at: past(120), ...row });
  const old = (type: string, message: Row): Row => ({
    category_key: "legacy_quiet_hours_push", idempotency_key: `quiet_hours:${type}`,
    payload: { legacy: { userId: ANNA, type, title: "a", body: "b", data: {}, idempotencyKey: type, quietHoursRetry: false, ...message } },
  });
  for (const [row, comes] of [
    [old("calendar_reminder_today", { valid_until: past(1) }), false],
    [old("calendar_reminder_today", { valid_until: past(-60) }), true],
    [old("event_reminder_guest", { data: { startsAt: past(5) } }), false],
    [old("business.order_paid", {}), true],
    [{ category_key: "legacy_quiet_hours_push", idempotency_key: "quiet_hours:r", payload: { legacy: { ...buyer("buyer_event_reminder", { reserved_for: past(3) }) } } }, false],
    [{ category_key: "custom_alert", payload: { person_id: 7, valid_until: past(1) }, idempotency_key: "custom_alert:7" }, false],
    [{ ...buyer("buyer_event_reminder", { reserved_for: past(3) }) }, false],
    [{ ...buyer("buyer_refund_issued", { amount_cents: 5000, currency: "USD" }) }, true],
  ] as [Row, boolean][]) {
    fresh();
    settings({ on: true });
    db.notification_categories.push({ key: "buyer_event_reminder", active: true, default_channels: ["inapp", "push"] });
    db.notification_outbox = [wait(row)];
    db.custom_alert_people = [{ id: 7, state: "sent" }];
    await drain();
    assertEquals(db.custom_alert_people[0].state, row.payload.person_id ? "dropped" : "sent");
    assertEquals([rows().length, queued.length, waiting()[0].status, waiting()[0].last_error], comes ? [1, 1, "done", null] : [0, 0, "done", "expired"], JSON.stringify(row));
  }
});

// FAILS-ON-REVERT: without settingsReader in the drain every waiting alert goes to notify-dispatch and its two tries.
test("what waits is asked for with one read per run and does not hold up the others", async () => {
  fresh();
  settings("unreadable");
  for (const [, message] of SEVEN) await post("notify-dispatch", message, 202);
  await drain();
  assertEquals(new Set(waiting().map((w) => w.status)), new Set(["retry_wait"]));
  const since = waiting().map((w) => w.parked_at);
  assert(since.every(Boolean));
  calls.length = 0;
  await drain();
  assertEquals(calls.filter((c) => c.fn === "push_alert_rule_v1").length, 1);
  assertEquals(waiting().map((w) => w.parked_at), since);
  settings({ on: true });
  await drain();
  assertEquals([rows().length, queued.length], [7, 7]);
});
