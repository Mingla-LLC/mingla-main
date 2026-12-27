// MINGLA-INVARIANT: I-4931-MONEY-REPLY-QUEUED | issue #4931 | notify-support never tells anybody about a reply on a money ticket: the database puts that alert in the queue with the message, for those who may see the money. It works before the money column exists.
// MINGLA-INVARIANT: I-4931-MONEY-ALERT-ASKED-LAST | issue #4931 | Just before a queued alert about a dispute or a money ticket goes, the database is asked whether this person may still see that money. No means it is not sent; no answer means it waits for the next try.
// MINGLA-INVARIANT: I-4931-DISPUTE-PUSH-AS-SAVED | issue #4931 | The push of an alert that asks for dispute proof says what the database saved on its row, so it never gives a day that has passed or is no longer the right one. A repeat says what the row says by then.
// MINGLA-INVARIANT: I-4931-DISPUTE-WORDS-TRUE | issue #4931 | A host's dispute alert says who answers: Mingla answers Paystack, the host answers Stripe with our help. The alert sent for every dispute asks for nothing, because some are answered or too late already; the ones sent while an answer is awaited ask for proof.
// #4931: a payment dispute becomes a support ticket. The ticket and card themselves are proved in
// issue_4931_dispute_tickets.implementor.pg17.test.sql.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ANNA, BEN, calls, db, id, leftOut, post, queued, reset, rewritten, rpcs, SERVICE, start, test } from "./issue_4931_inbox_harness.ts";
import { ALERT_WORDS } from "../alerts.ts";
import { shortLineIn, SHORT_LINES } from "../shortLines.ts";
import { readTicket } from "../../../notify-support/readTicket.ts";
import { runDisputeTickets } from "../../hostMoments.ts";

await start("notify-dispatch", "notify-support");
const { handleNotifyOutboxDrain } = await import("../../../notify-outbox-drain/index.ts");
const drain = async () => {
  const res = await handleNotifyOutboxDrain(new Request("http://x/", { method: "POST", headers: { authorization: `Bearer ${SERVICE}` }, body: "{}" }));
  return [res.status, await res.json()];
};
const quiet = { ok: true, processed: 0, failed: 0 };

test("the minutely run opens the tickets, and says which ones it could not", async () => {
  reset();
  rpcs.claim_notification_outbox = rpcs.claim_source_refund_notification_outbox = () => [];
  rpcs.dispute_ticket_sweep_v1 = () => ({ done: 1, failed: ["stripe:dp_1"] });
  const said: string[] = [], real = console.error;
  console.error = (...a) => said.push(a.join(" "));
  try {
    assertEquals(await drain(), [200, quiet]);
  } finally {
    console.error = real;
  }
  assertEquals(calls.filter((c) => c.fn === "dispute_ticket_sweep_v1").length, 1);
  assertEquals(said, ["[dispute-tickets] not complete, will try again: stripe:dp_1"]);
});

test("a ticket run that breaks changes nothing for the queue", async () => {
  reset();
  rpcs.claim_notification_outbox = rpcs.claim_source_refund_notification_outbox = () => [];
  rpcs.dispute_ticket_sweep_v1 = () => new Response(JSON.stringify({ message: "timeout" }), { status: 500, headers: { "content-type": "application/json" } });
  assertEquals(await drain(), [200, quiet]);
});

test("the host is told who answers, and asked for proof only while an answer is awaited", async () => {
  await Promise.resolve();
  const of = (kind: string, outcome: string) => (ALERT_WORDS as unknown as Record<string, Record<string, string[]>>)[kind][outcome].slice(1).join(" | ");
  assertEquals([
    of("business.dispute_opened", "stripe"), of("business.dispute_opened", "paystack"),
    of("business.dispute_action_needed", "stripe"), of("business.dispute_action_needed", "paystack"), of("business.dispute_due_soon", "all"),
  ], [
    "Payment disputed | A buyer disputed a {amount} payment. Open it to see what happens next. You answer in Stripe, with our help.",
    "Payment disputed | A buyer disputed a {amount} payment. Open it to see what happens next. We answer Paystack for you.",
    "Send us your dispute proof | Send your proof for the {amount} payment before {date}. We'll help you answer the dispute in Stripe.",
    "Send us your dispute proof now | Paystack gives 16 hours to answer the dispute on your {amount} payment. Send us your proof before then and we'll answer it.",
    "Dispute reply due soon | Send us your proof for the {amount} payment before {time}, or the money may go back to the buyer.",
  ]);
});

test("no money ticket is made until the live notify-support leaves their replies to the database", async () => {
  const real = globalThis.fetch, warn = console.warn;
  const run = async (live: () => Response | Promise<Response>) => {
    const swept: unknown[] = [], asked: unknown[] = [];
    globalThis.fetch = (async (to: string, init: RequestInit) => {
      asked.push([to, (init.headers as Record<string, string>).Authorization, init.body]);
      return await live();
    }) as typeof fetch;
    console.warn = () => {};
    try {
      await runDisputeTickets({ rpc: (_name: string, args: Record<string, unknown>) => {
        swept.push(args);
        return Promise.resolve({ data: args.p_replies_ready ? { done: 1, failed: [] } : { waiting: true }, error: null });
      } }, "http://x", "service");
    } finally {
      globalThis.fetch = real;
      console.warn = warn;
    }
    return { swept, asked };
  };
  // What the one before this change answers, and one that cannot be reached.
  assertEquals((await run(() => Response.json({ error: "bad_request" }, { status: 400 }))).swept, [{}]);
  assertEquals((await run(() => Response.json({ ok: true }))).swept, [{}]);
  assertEquals((await run(() => Promise.reject(new Error("down")))).swept, [{}]);
  const ready = await run(() => Response.json({ ok: true, money_tickets: "database" }));
  assertEquals(ready.swept, [{}, { p_replies_ready: true }]);
  assertEquals(ready.asked, [["http://x/functions/v1/notify-support", "Bearer service", '{"event":"money_tickets"}']]);
});

test("a ticket is read before its money column exists, and tried three times", async () => {
  let reads = 0;
  const admin = (answers: unknown[]) => ({ from: (table: string) => ({ select: (columns: string) => ({ eq: () => ({ maybeSingle: () => {
    assertEquals([table, columns], ["support_tickets", "*"]);
    return Promise.resolve(answers[reads++]);
  } }) }) }) });
  const broken = { data: null, error: { message: "timeout" } };
  const old = { id: "t", visibility: "brand" };
  assertEquals(await readTicket(admin([broken, broken, { data: old, error: null }]), "t", 0), { ticket: old, error: null });
  reads = 0;
  assertEquals(await readTicket(admin([broken, broken, broken]), "t", 0), { ticket: null, error: "timeout" });
  assertEquals(reads, 3);
});

const TICKET = id(70), BRAND = id(71), MESSAGE = id(72);
const reply = { event: "message", ticketId: TICKET, senderUserId: id(73), senderIsStaff: true, senderDisplayName: "Bola", messageId: MESSAGE };
const onBrand = (more: Record<string, unknown>) => {
  reset();
  db.support_tickets = [{ id: TICKET, subject: "Payment dispute", requester_segment: "business", brand_id: BRAND, visibility: "brand", ...more }];
  db.brand_team_members = [ANNA, BEN].map((user_id) => ({ user_id, brand_id: BRAND, accepted_at: "2026-01-01" }));
};

// I-4931-MONEY-REPLY-QUEUED (#4931): notify-support never tells anybody about a reply on a money ticket: the database puts that alert in the queue with the message, for those who may see the money. It works before the money column exists.
test("notify-support before the money column, with it, and when it cannot read the ticket", async () => {
  const real = globalThis.fetch, error = console.error;
  // The database refuses a column it does not have.
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const named = /support_tickets\?.*select=([^&]*)/.exec(String(input instanceof Request ? input.url : input))?.[1] ?? "";
    if (named.includes("money_only") && !("money_only" in db.support_tickets[0])) return Response.json({ message: "no such column" }, { status: 400 });
    if (named && db.support_tickets.length === 0) return Response.json({ message: "timeout" }, { status: 500 });
    return await real(input, init);
  }) as typeof fetch;
  console.error = () => {};
  try {
    onBrand({});
    assertEquals((await post("notify-support", reply)).dispatched, 2);
    assertEquals(queued.map((push) => push.to).sort(), [ANNA, BEN]);
    onBrand({ money_only: false });
    assertEquals((await post("notify-support", reply)).dispatched, 2);
    onBrand({ money_only: true });
    assertEquals(await post("notify-support", reply), { ok: true, event: "message", ticket_id: TICKET, dispatched: 0, routed: "queue" });
    assertEquals(queued, []);
    db.support_tickets = [];
    await post("notify-support", reply, 503);
  } finally {
    globalThis.fetch = real;
    console.error = error;
  }
  assertEquals(await post("notify-support", { event: "money_tickets" }), { ok: true, money_tickets: "database" });
  await post("notify-support", { event: "money_tickets" }, 401, "someone");
});

test("the queue sends a money ticket's reply like any other, once", async () => {
  onBrand({ money_only: true });
  // As money_ticket_reply_v1 writes it (DT-15).
  const key = `business.support_message:${MESSAGE}:${ANNA}`;
  const row = { id: id(80), category_key: "legacy_quiet_hours_push", user_id: ANNA, brand_id: BRAND, idempotency_key: `quiet_hours:${key}`, status: "processing", attempts: 0,
    created_at: new Date().toISOString(), payload: { legacy: { userId: ANNA, brandId: BRAND, type: "business.support_message", title: "Bola \u00b7 Mingla Support", body: "Bola replied on: Payment dispute",
      words: { outcome: "staff", details: { name: "Bola", subject: "Payment dispute" } }, data: { ticketId: TICKET }, relatedId: TICKET, relatedType: "support_ticket",
      idempotencyKey: key, deepLink: `mingla-business://support/${TICKET}`, quietHoursRetry: false } } };
  db.notification_outbox = [row];
  let claimed = false;
  rpcs.claim_notification_outbox = () => claimed ? [] : (claimed = true, [row]);
  rpcs.claim_source_refund_notification_outbox = () => [];
  assertEquals((await drain())[1].failed, 0);
  assertEquals(queued.map((push) => [push.to, push.title, push.body]), [[ANNA, "Bola \u00b7 Mingla Support", "Bola replied on: Payment dispute"]]);
  assertEquals(db.notifications.length, 1);
  assertEquals(row.status, "done");
});

// I-4931-MONEY-ALERT-ASKED-LAST (#4931): Just before a queued alert about a dispute or a money ticket goes, the database is asked whether this person may still see that money. No means it is not sent; no answer means it waits for the next try.
test("a queued money alert goes only to somebody who may still see the money", async () => {
  const words = { outcome: "staff", details: { name: "Bola", subject: "Payment dispute" } };
  const legacy = (type: string, more: Record<string, unknown> = {}) => ({ category_key: "legacy_quiet_hours_push", brand_id: BRAND, payload: { legacy: {
    userId: ANNA, brandId: BRAND, type, title: "Title", body: "Body", data: { ticketId: TICKET }, relatedId: TICKET, relatedType: "support_ticket", idempotencyKey: `k:${type}`, ...more } } });
  const kinds: [string, Record<string, unknown>][] = [
    ["business.support_message", legacy("business.support_message", { words })],
    ["business.dispute_opened", legacy("business.dispute_opened")],
    ["admin.dispute", { category_key: "admin.dispute", brand_id: null, payload: { title: "Title", body: "Body", mention_id: id(82), deep_link: `mingla-business://team/mention/${id(82)}` } }],
    ["business.support_new_ticket", { category_key: "business.support_new_ticket", brand_id: null, payload: { title: "Title", body: "Body", ticket_id: TICKET, deep_link: `mingla-business://support/${TICKET}` } }],
  ];
  const error = console.error;
  console.error = () => {};
  try {
    for (const [kind, shape] of kinds) {
      for (const [says, answer, sent, status] of [
        ["yes", () => true, 1, "done"],
        ["no", () => false, 0, "done"],
        ["no answer", () => Response.json({ message: "timeout" }, { status: 500 }), 0, "retry_wait"],
        ["nothing", () => null, 0, "retry_wait"],
        ["not there yet", () => Response.json({ code: "PGRST202", message: "no function" }, { status: 404 }), 1, "done"],
      ] as [string, () => unknown, number, string][]) {
        onBrand({ money_only: true });
        const row = { id: id(81), user_id: ANNA, idempotency_key: `q:${kind}`, status: "processing", attempts: 0, created_at: new Date().toISOString(), ...structuredClone(shape) } as Record<string, unknown>;
        db.notification_outbox = [row];
        db.notification_categories = [{ key: kind, active: true, default_channels: ["inapp", "push"] }];
        let claimed = false;
        rpcs.claim_notification_outbox = () => claimed ? [] : (claimed = true, [row]);
        rpcs.claim_source_refund_notification_outbox = () => [];
        rpcs.money_alert_theirs_v1 = answer;
        await drain();
        assertEquals([queued.length, (db.notifications ?? []).length, row.status], [sent, sent, status], `${kind}: ${says}`);
        const asked = calls.filter((c) => c.fn === "money_alert_theirs_v1").map((c) => [c.args.p_user, c.args.p_kind, c.args.p_brand]);
        assertEquals(asked, [[ANNA, kind, shape.brand_id]], `${kind}: ${says}`);
      }
    }
  } finally {
    console.error = error;
  }
});

test("an alert the database leaves out is never pushed", async () => {
  onBrand({ money_only: false });
  leftOut.add("notifications");
  const error = console.error;
  console.error = () => {};
  try {
    await post("notify-support", reply);
  } finally {
    console.error = error;
  }
  assertEquals(queued, []);
});

// I-4931-DISPUTE-PUSH-AS-SAVED (#4931): The push of an alert that asks for dispute proof says what the database saved on its row, so it never gives a day that has passed or is no longer the right one. A repeat says what the row says by then.
test("a dispute alert is pushed with the words the database saved", async () => {
  const send = (type: string, quietHoursRetry = false) => post("notify-dispatch", { userId: ANNA, brandId: BRAND, type, title: "Send us your dispute proof", body: "Before Dec 28.",
    data: { disputeId: "dp_1" }, relatedId: "dp_1", relatedType: "dispute", idempotencyKey: `late:${type}`, quietHoursRetry });
  for (const [type, title] of [["business.dispute_action_needed", "Time to answer has passed"], ["business.dispute_due_soon", "Time to answer has passed"], ["business.dispute_opened", "Send us your dispute proof"]]) {
    onBrand({});
    rewritten.notifications = (row) => Object.assign(row, { title: "Time to answer has passed", body: "Nothing to send now." });
    await send(type);
    assertEquals(queued.map((push) => push.title), [title], type);
    if (type === "business.dispute_opened") continue;
    db.notifications[0].title = "Dispute won";
    queued.length = 0;
    // The first push did not get through, so the queue sends it again.
    delete db.push_messages;
    delete db.notification_deliveries;
    await send(type, true);
    assertEquals(queued.map((push) => push.title), ["Dispute won"], `${type}, a repeat`);
  }
});

test("a brand's new owner is not called a share, in any language", async () => {
  await Promise.resolve();
  assertEquals([shortLineIn("business.partner_transfer_completed", "en"), shortLineIn("business.partner_first_split", "en")], ["The brand has a new owner", "Your share is in"]);
  const languages = Object.keys(SHORT_LINES).filter((language) => language !== "en");
  assert(languages.length >= 27);
  for (const language of languages) {
    const [owner, share] = ["business.partner_transfer_completed", "business.partner_first_split"].map((kind) => shortLineIn(kind, language));
    assert(owner && owner !== share && owner !== "The brand has a new owner", language);
  }
});

test("nothing that handles a dispute's payment knows about tickets", async () => {
  for (const file of ["stripeDisputeHandlers.ts", "paystackDisputeRouter.ts", "stripeWebhookRouter.ts"]) {
    assert(!/dispute_ticket|DisputeTicket/.test(await Deno.readTextFile(new URL(`../../${file}`, import.meta.url))), file);
  }
});
