// #4931: a pay-link push counts as sent only when notify-dispatch says it went. One that waits in the
// queue, or that the alert's switch stopped, is not recorded or told to the host as sent.
// FAILS-ON-REVERT: with `return res.ok` back in defaultSendBuyerPush, a waiting push and a switched-off
// alert count as sent, and the host reads "email + push".
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ANNA, db, id, post, queued, reset, type Row, rpcs, start, test } from "../../_shared/push/__tests__/issue_4931_inbox_harness.ts";
import { defaultSendBuyerPush } from "../../_shared/installments/installmentPayLinks.ts";

await start("notify-dispatch", "send-installment-reminder");
const [ORDER, EVENT, PART, BRAND, REMINDER] = [40, 41, 43, 9, 70].map(id);
const URL_ = `https://host.usemingla.com/pay/${"a".repeat(43)}`;
const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const down = () => json({ message: "down" }, 500);

// The harness answers everything; this only counts push requests and lets a test answer one itself.
const asked: string[] = [];
let reply: (() => Promise<Response>) | null = null;
let emailDown = false;
const harness = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.endsWith("/ticket-confirmation-dispatch") && emailDown) return Promise.resolve(json({ ok: false }, 500));
  if (url.startsWith("https://") && url.endsWith("/notify-dispatch")) {
    asked.push(url);
    if (reply) return reply();
  }
  return harness(input, init);
}) as typeof fetch;

function fresh(rule: () => unknown) {
  reset();
  asked.length = 0;
  reply = null;
  emailDown = false;
  rpcs.push_alert_rule_v1 = rule;
}
const on = () => ({ on: true });
const push = () =>
  defaultSendBuyerPush({
    userId: ANNA, brandId: BRAND, type: "installment_pay_link", title: "Your next payment is due", body: "Your payment is due soon. Tap to pay securely.",
    data: { orderId: ORDER, installmentId: PART, url: URL_ }, relatedId: PART, idempotencyKey: `installment_pay_link:${PART}:1`, deepLink: URL_,
  });

test("only a push that went counts as sent, by notify-dispatch's own answers", async () => {
  fresh(on);
  assertEquals([await push(), queued.length], [true, 1], "sent");
  fresh(down);
  assertEquals([await push(), queued.length, db.notification_outbox.length], [false, 0, 1], "waiting");
  fresh(() => ({ on: false }));
  assertEquals([await push(), queued.length], [false, 0], "alert off");
  fresh(on);
  rpcs.push_enqueue_v1 = down;
  assertEquals([await push(), queued.length], [false, 0], "not accepted");
});

test("a refusal, a lost connection or an unreadable answer is not sent, and never throws", async () => {
  const answers: [string, () => Promise<Response>][] = [
    ["400", () => Promise.resolve(json({ success: false, pushSent: false, reason: "invalid_transient_pay_link_push" }, 400))],
    ["500", () => Promise.resolve(json({ success: false, reason: "Internal server error" }, 500))],
    ["503", () => Promise.resolve(json({ success: false, pushSent: false, reason: "inbox_unavailable" }, 503))],
    ["network", () => Promise.reject(new TypeError("connection reset"))],
    ["not JSON", () => Promise.resolve(new Response("<html>", { status: 200 }))],
    ["empty", () => Promise.resolve(new Response(null, { status: 200 }))],
    ["null", () => Promise.resolve(json(null, 200))],
    ["says nothing", () => Promise.resolve(json({ success: true }, 200))],
    ["not a yes", () => Promise.resolve(json({ pushSent: "true" }, 200))],
  ];
  for (const [name, answer] of answers) {
    fresh(on);
    reply = answer;
    assertEquals([await push(), asked.length], [false, 1], name);
  }
});

// #4931: notify-dispatch never says "sent" on a refusal, so its answer alone is enough.
test("every notify-dispatch answer that can say a push went is a 200", async () => {
  const source = await Deno.readTextFile(new URL("../../notify-dispatch/index.ts", import.meta.url));
  const answers = source.split("return jsonResponse(").slice(1).map((part) => part.slice(0, part.indexOf(");")));
  const maybe = answers.filter((answer) => /\bpushSent\b(?!: false)/.test(answer));
  assertEquals(maybe.map((answer) => answer.trim().endsWith("}, pushSent ? 200 : 503") || answer.trim().endsWith("}")), [true, true]);
});

async function remind(rule: () => unknown, noEmail = false): Promise<Row> {
  fresh(rule);
  emailDown = noEmail;
  rpcs.biz_send_installment_reminder = () => ({ ok: true, reminder_id: REMINDER, brand_id: BRAND });
  rpcs.issue_3645_issue_pay_link = () => ({ ok: true, link_id: id(52) });
  const order = { id: ORDER, event_id: EVENT, buyer_name: "Anna", buyer_email: "anna@example.test", buyer_user_id: ANNA, total_cents: 5000, currency: "USD" };
  Object.assign(db, {
    orders: [order], events: [{ id: EVENT, title: "Rooftop", timezone: "Africa/Lagos" }], brands: [{ id: BRAND, name: "Order" }],
    order_installments: [{
      id: PART, order_id: ORDER, ordinal: 1, status: "scheduled", collection_method: "pay_link", buyer_action: null, amount_cents: 5000, buyer_total_cents: 5000,
      currency: "USD", due_at: "2027-01-02T09:00:00Z", orders: { ...order, events: { brand_id: BRAND, title: "Rooftop" } },
    }],
    manual_buyer_reminders: [{ id: REMINDER }],
  });
  const answer = await post("send-installment-reminder", { orderId: ORDER });
  assertEquals(asked.length, 1, "one push request, none again");
  return { via: answer.deliveredVia, saved: db.manual_buyer_reminders[0].delivery_results };
}

test("the host's reminder record and message name the push only when it went", async () => {
  assertEquals(await remind(on), { via: ["email", "push"], saved: { email: "sent", push: "sent" } });
  assertEquals(queued.length, 1);
  assertEquals(await remind(down), { via: ["email"], saved: { email: "sent", push: "skipped" } });
  assertEquals([queued.length, db.notification_outbox.length], [0, 1], "it still waits in the queue, once");
  assertEquals(await remind(down, true), { via: [], saved: { email: "failed", push: "skipped" } });
  assertEquals([queued.length, db.notification_outbox.length], [0, 1]);
});
