// #5022: what the team, the guest and Admin are told when a Till card refund
// does not go through. The wording is approved; every sentence is pinned.
import { assertEquals, assertFalse, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ALERT_WORDS, fill } from "../push/alerts.ts";
import { withPushLink } from "../push/pushKinds.ts";
import { providerSafePayload } from "../notifyV2.ts";
import { renderCategoryMessage } from "../notifyTemplates.ts";
import { renderTillReceiptEmailBody } from "../email/tillReceiptEmail.ts";
import { buildDayClosePdf, buildTillReceiptPdf } from "../ticketPdf.ts";
import { processGenericOutcome, releaseHeldRefundMessages } from "../../notify-outbox-drain/index.ts";
import { createAdminSourceRefundActionHandler } from "../../admin-source-refund-action/index.ts";
import { dayCloseInput, tillReceiptInput } from "../../venue-floor-pdf/index.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
const V = "00000000-0000-4000-8000-0000000000a1";
const S = "00000000-0000-4000-8000-0000000000c1";
const B = "00000000-0000-4000-8000-0000000000b1";

Deno.test("#5022 the team's alert says what happened and opens the check", () => {
  const [, title, body] = ALERT_WORDS["business.refund_stuck"].till_failed;
  assertEquals([title, fill(body, { "check and venue": "Table 3 at Harmattan Kitchen", amount: "$9.00" })], [
    "A refund didn’t go through",
    "Table 3 at Harmattan Kitchen: the guest still needs $9.00 back.",
  ]);
  assertEquals(withPushLink("business.refund_stuck", { brandId: B, venueId: V, saleId: S }).deepLink, `mingla-business://venue/${V}/till/${S}`);
  // A phone order's opens the order.
  const O = "00000000-0000-4000-8000-0000000000d1";
  assertEquals(withPushLink("business.refund_stuck", { brandId: B, venueId: V, orderId: O }).deepLink, `mingla-business://venue/${V}/orders/${O}`);
  // Every other stuck refund opens Payments, as before.
  assertEquals(withPushLink("business.refund_stuck", { brandId: B, eventId: S }).deepLink, `mingla-business://brand/${B}/payments`);
  assertEquals(providerSafePayload("business.refund_stuck", { title: "x", brandId: B, venueId: V, saleId: S }), { brandId: B, venueId: V, saleId: S });
});

const notice = { venue_name: "Harmattan Kitchen", amount: "$9.00", till_payment_id: S, venue_id: V };
const SENTENCE = "Your $9.00 refund from Harmattan Kitchen didn’t go through. Ask them to give it back another way.";

Deno.test("#5022 the guest's email and text say who to ask", () => {
  const message = renderCategoryMessage("buyer_till_refund_failed", notice);
  assertEquals([message.email?.body, message.sms, message.email?.subject], [SENTENCE, `Mingla: ${SENTENCE}`, "Your refund from Harmattan Kitchen didn’t go through"]);
  assertEquals(providerSafePayload("buyer_till_refund_failed", notice), { till_payment_id: S, venue_id: V });
  assertEquals(providerSafePayload("buyer_till_refund_failed", { ...notice, till_payment_id: undefined, venue_order_id: B }), { venue_order_id: B, venue_id: V });
});

const receipt = (over: Any = {}) => ({
  venueName: "Harmattan Kitchen", currency: "USD", receiptNo: 1, paidAt: "2026-12-28T20:00:00Z", timezone: "UTC",
  lines: [{ label: "Jollof", quantity: 1, amountMinor: 900, modifiers: [] }], subtotalMinor: 900, serviceChargeMinor: 0, taxIncludedMinor: 0,
  totalMinor: 1200, paidBeforeMinor: 0, refundedMinor: 0, payment: { method: "card", amountMinor: 900, tipMinor: 0, reference: "A" }, ...over,
});

Deno.test("#5022 the emailed receipt names a refund that did not go through, and a finished check has nothing left to pay", () => {
  const line = "Your $9.00 refund didn’t go through. Ask Harmattan Kitchen to give it back another way.";
  assertStringIncludes(renderTillReceiptEmailBody(receipt({ refundFailedMinor: 900 }))!, line);
  assertFalse(renderTillReceiptEmailBody(receipt())!.includes("didn’t go through"));
  assertStringIncludes(renderTillReceiptEmailBody(receipt())!, "Left to pay");
  assertFalse(renderTillReceiptEmailBody(receipt({ finished: true }))!.includes("Left to pay"));
});

Deno.test("#5022 the printed receipt grows by the same sentence", async () => {
  const pdf = (refundFailedMinor?: number) => buildTillReceiptPdf({
    paper: "roll_80", venueName: "Harmattan Kitchen", venueAddress: null, checkLabel: "Table 3", paidAtLocal: "28/12/2026 20:00", receiptNo: 1,
    currency: "USD", lines: [], subtotalMinor: 900, serviceChargeMinor: 0, taxIncludedMinor: 0, totalMinor: 900, paidBeforeMinor: 0,
    paymentAmountMinor: 900, tipMinor: 0, methodLabel: "Card", cashGivenMinor: null, changeMinor: null, refundedMinor: 0, refundFailedMinor,
    paidLate: false, reference: "A", footer: null,
  });
  const [plain, failed] = [await pdf(), await pdf(900)];
  assertEquals(failed.byteLength > plain.byteLength, true);
});

/** The words of a PDF made here: its page streams, unpacked. */
async function wordsOf(base64: string): Promise<string> {
  const raw = atob(base64);
  let all = "";
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    try {
      const packed = Uint8Array.from(m[1], (c) => c.charCodeAt(0));
      const text = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate"))).text();
      for (const t of text.matchAll(/<([0-9A-Fa-f]+)> Tj/g)) all += t[1].replace(/../g, (h) => String.fromCharCode(parseInt(h, 16))) + "\n";
    } catch { /* not a page */ }
  }
  return all;
}

Deno.test("#5022 a card refund is sent until the bank has paid it, on the emailed and the printed receipt", async () => {
  const states: [Any, string[]][] = [
    [{ refundedMinor: 900, refundSentMinor: 900 }, ["Refund sent, $9.00"]],
    [{ refundedMinor: 900, refundSentMinor: 0 }, ["Refunded, $9.00"]],
    [{ refundedMinor: 900, refundSentMinor: 600 }, ["Refunded, $3.00", "Refund sent, $6.00"]],
    [{ refundedMinor: 0, refundFailedMinor: 900 }, []],
  ];
  const says = (text: string) => text.split("\n").filter((l) => /^Refund/.test(l));
  for (const [over, want] of states) {
    assertEquals(says(renderTillReceiptEmailBody(receipt(over))!), want);
    const pdf = await buildTillReceiptPdf(tillReceiptInput({ paper: "roll_80", paidAtLocal: "28/12/2026 20:00", receipt: receipt(over) }));
    assertEquals(says(await wordsOf(pdf.contentBase64)), want.map((l) => l.replace("$", "USD ")));
  }
});

Deno.test("#5022 a guest who was already paid back is not told that it failed", async () => {
  const run = async (due: string | null, about: Any = { till_refund_move_id: B }) => {
    const updates: Any[] = [];
    const asked: Any[] = [];
    const table: Any = {};
    for (const m of ["select", "eq", "in", "is", "limit", "order"]) table[m] = () => table;
    table.update = (row: Any) => (updates.push(row), table);
    table.maybeSingle = () => Promise.resolve({ data: null, error: null });
    table.then = (done: Any) => done({ data: [], error: null });
    const admin = { from: () => table, rpc: (name: string, args: Any) => (asked.push([name, args]), Promise.resolve({ data: due, error: null })) };
    const real = globalThis.fetch;
    let sent = 0;
    let said = "";
    globalThis.fetch = ((_url: string, init: Any) => (sent++, said = JSON.parse(init.body).payload.amount, Promise.resolve(new Response(JSON.stringify({ ok: true, deliveries: [] }), { status: 200 })))) as Any;
    try {
      await processGenericOutcome(admin, { id: S, category_key: "buyer_till_refund_failed", user_id: null, contact: { email: "guest@example.test" }, idempotency_key: "k", attempt_count: 1, payload: { ...notice, ...about } }, "http://127.0.0.1:1", "k");
    } finally {
      globalThis.fetch = real;
    }
    return { sent, said, asked: asked[0], last: updates.at(-1) };
  };
  const sorted = await run(null);
  assertEquals([sorted.sent, sorted.last.status, sorted.last.last_error], [0, "done", "refund_sorted"]);
  assertEquals(sorted.asked, ["issue_5022_till_refund_notice_amount", { p_move_id: B }]);
  // It names what is owed when it leaves, not when it was written.
  const part = await run("$40.08");
  assertEquals([part.sent, part.said, notice.amount === part.said], [1, "$40.08", false]);
  // A phone order's is asked about its own refund.
  const order = await run(null, { refund_event_id: 42 });
  assertEquals([order.sent, order.last.last_error, order.asked], [0, "refund_sorted", ["issue_5022_order_refund_notice_amount", { p_outbox_id: S }]]);
  const all = await run("$9.00", { refund_event_id: 42, all_owed: true });
  assertEquals([all.said, all.asked], ["$9.00", ["issue_5022_order_refund_notice_amount", { p_outbox_id: S }]]);
  // Another message about the order is still being sent (I-5022-MESSAGES-NEVER-NAME-MORE): this one waits, and that is not one of its tries.
  const waits = await run("wait", { refund_event_id: 42 });
  assertEquals([waits.sent, waits.last.status, waits.last.last_error, "attempts" in waits.last, Date.parse(waits.last.next_attempt_at) > Date.now()], [0, "retry_wait", "other_message_open", false, true]);
});

Deno.test("#5022 what sold out is not said to be on its way back to a card that takes no more money", async () => {
  const about = { venue_order_id: S, venue_name: "Harmattan Club", item_name: "Suya", refund_minor: 800, currency: "USD", outcome: "refund", swap_name: null as string | null, message_link_display: "usemingla.com/x" };
  const say = (over: Any) => { const m = renderCategoryMessage("buyer_venue_order_sold_out", { ...about, ...over }); return [m.push?.body, m.email?.body, m.sms]; };
  assertEquals(say({ card_closed: true }), [
    "Ask them to give $8.00 back another way.",
    "Suya sold out after you paid. Ask them to give $8.00 back another way.",
    "Mingla: Harmattan Club: Suya sold out after you paid. Ask them to give $8.00 back another way. usemingla.com/x",
  ]);
  assertEquals(say({ card_closed: true, outcome: "swap", swap_name: "Asun" })[1], "Suya sold out after you paid. The kitchen swapped it for Asun. Ask them to give $8.00 back another way.");
  for (const over of [{}, { card_closed: false }, { card_closed: true, outcome: "swap", swap_name: "Asun", refund_minor: 0 }]) assertFalse(say(over).join().includes("another way"));
  // The order is asked when the message leaves; unread, it is tried again.
  const run = async (order: Any, payload: Any = about) => {
    const [updates, sent]: Any[][] = [[], []];
    const from = (name: string) => {
      const t: Any = { update: (row: Any) => (updates.push(row), t), then: (done: Any) => done({ data: [], error: null }) };
      for (const m of ["select", "eq", "in", "is", "limit", "order"]) t[m] = () => t;
      t.maybeSingle = () => Promise.resolve(name === "venue_orders" ? order : { data: null, error: null });
      return t;
    };
    const real = globalThis.fetch;
    globalThis.fetch = ((_url: string, init: Any) => (sent.push(JSON.parse(init.body).payload.card_closed), Promise.resolve(new Response(JSON.stringify({ ok: true, deliveries: [] }), { status: 200 })))) as Any;
    try {
      await processGenericOutcome({ from, rpc: () => Promise.resolve({ data: null, error: null }) } as Any, { id: S, category_key: "buyer_venue_order_sold_out", user_id: null, contact: "+13365550100", idempotency_key: "k", payload }, "http://127.0.0.1:1", "k");
    } finally {
      globalThis.fetch = real;
    }
    return [sent, updates.at(-1).status];
  };
  assertEquals(await run({ data: { refund_card_closed: true }, error: null }), [[true], "done"]);
  assertEquals(await run({ data: { refund_card_closed: false }, error: null }), [[false], "done"]);
  assertEquals(await run({ data: null, error: { code: "57014" } }), [[], "retry_wait"]);
  assertEquals(await run({ data: null, error: { code: "57014" } }, { ...about, outcome: "swap", refund_minor: 0 }), [[undefined], "done"], "no money, nothing to ask");
});

Deno.test("#5022 Admin is told when the venue already gave the money back", async () => {
  const ask = async (message: string) => {
    const handler = createAdminSourceRefundActionHandler(() => Promise.resolve({ userId: B, userEmail: "a@example.test", isActiveAdmin: true, rpc: () => Promise.resolve({ data: null, error: { message } }) }) as Any);
    const res = await handler(new Request("http://x", { method: "POST", body: JSON.stringify({ refundId: S, action: "retry_terminal", reason: "try again" }) }));
    return [res.status, (await res.json()).error];
  };
  assertEquals(await ask("till_refund_already_sorted"), [409, "till_refund_already_sorted"]);
  assertEquals(await ask("anything else"), [409, "action_failed"]);
});

Deno.test("#5022 the printed day says what was given back, and every movement signed", () => {
  const m = (method: string) => ({ method, count: 1, amountMinor: 900, tipMinor: 0 });
  const lines = (totals: Any) => dayCloseInput({ currency: "USD", state: "open", totals }).lines
    .filter((l) => /refunds/i.test(l.label) && !/Deposit/.test(l.label)).map((l) => [l.label, l.amountMinor]);
  assertEquals(lines({ refunds: { count: 1, amountMinor: 900, byMethod: [m("scan_card"), m("cash")] }, refundsReturned: { count: 1, amountMinor: 900 } }), [
    ["Refunds", 900], ["Card refunds", -900], ["Refunds that didn't go through", 900], ["Cash refunds", -900],
  ]);
  assertEquals(lines({ refunds: { count: 1, amountMinor: 900, byMethod: [m("own_machine")] } }), [["Refunds", 900]]);
});

Deno.test("#5022 the printed day says a refund didn't go through: open, closed, and learned after the close", async () => {
  const refunds = { count: 1, amountMinor: 900, byMethod: [{ method: "scan_card", count: 1, amountMinor: 900, tipMinor: 0 }] };
  const back = { count: 1, amountMinor: 900 };
  const close = { closedAtLocal: "28/12/2026 23:00", cashExpectedMinor: 0, cashCountedMinor: 0, differenceMinor: 0 };
  const print = async (over: Any) => {
    const pdf = await buildDayClosePdf(dayCloseInput({ currency: "USD", businessDate: "2026-12-28", venueName: "Harmattan Kitchen", ...over }));
    return (await wordsOf(pdf.contentBase64)).split("\n");
  };
  const line = "Refunds that didn't go through (1)";
  const has = (words: string[], label: string) => words.flatMap((w, i) => w === label ? [words[i + 1]] : []);
  for (const over of [{ state: "open" }, { state: "closed", close }]) {
    assertEquals(has(await print({ ...over, totals: { refunds, refundsReturned: back } }), line), ["USD 9.00"]);
  }
  // Closed while it was on its way, then it failed: under Late, on its own.
  const late = await print({ state: "closed", close, totals: { refunds, refundsReturned: { count: 0, amountMinor: 0 } }, late: { payments: [], refundsReturned: back } });
  assertEquals([has(late, line), late.indexOf(line) > late.indexOf("Late payments since close"), late.includes("Late payments since close")], [["USD 9.00"], true, true]);
  // And beside cash given back since, and Mingla's fee.
  const more = await print({ state: "closed", close, totals: { refunds }, late: { payments: [], refundCount: 1, refundMinor: 900, refundsReturned: back, minglaFeesReturnedMinor: 19 } });
  assertEquals([has(more, "Refunded since close (1)"), has(more, line), has(more, "Mingla fees given back")], [["-USD 9.00"], ["USD 9.00"], ["USD 0.19"]]);
  assertFalse((await print({ state: "closed", close, totals: { refunds }, late: { payments: [], refundCount: 0, refundMinor: 0 } })).includes("Late payments since close"));
});

Deno.test("#5022 the drain that knows these words lets the held messages go, and no others", async () => {
  const asked: unknown[] = [];
  const query = {
    update: (v: unknown) => (asked.push(v), query),
    eq: (c: string, v: unknown) => (asked.push([c, v]), query),
    then: (ok: (v: unknown) => void) => ok({ error: null }),
  };
  await releaseHeldRefundMessages({ from: (t: string) => (asked.push(t), query) });
  assertEquals(asked, ["notification_outbox", { status: "pending", next_attempt_at: null }, ["category_key", "buyer_till_refund_failed"],
    ["status", "retry_wait"], ["next_attempt_at", "infinity"]]);
});
