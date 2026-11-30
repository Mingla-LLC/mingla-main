// Issue #4490 (follow-up to #3645 D1) — no cash over phone money.
// _shared/venueCardBillCancel.ts, its place in venue-order-staff (read, not
// imported: index.ts calls serve() at load), the staff copy and the late
// refund notice.
//
// FAILS-ON-REVERT: cancel a bill the guest paid, take cash on a Stripe error,
// stamp before Stripe says canceled, cancel before the close RPC has checked
// the caller, or mark a billed single order paid in cash -> a case fails.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  cancelOpenCardBills,
  cardBillCancelKey,
  type CardBillCancelDeps,
  closeTabForCash,
  MARK_CARD_BILL_CANCELLED_RPC,
  TAB_CARD_BILL_OPEN,
  type TabCloseAnswer,
} from "../venueCardBillCancel.ts";
import {
  venueOrderErrorCopy,
  venueOrderErrorStatus,
} from "../venueOrderPricing.ts";
import { sourceRefundNoticeCopy } from "../sourceRefundNotifications.ts";
import { logVenueOrderMoneyReview } from "../venueOrderWebhook.ts";

const SESSION = "33333333-3333-4333-8333-333333333333";
const quiet = () => {};

type Row = Record<string, unknown>;

function bill(id: string, overrides: Row = {}): Row {
  return {
    id,
    stripe_payment_intent_id: `pi_${id}`,
    stripe_account_id: "acct_venue",
    metadata: { tab_settlement: true, settlement_method: "bill_to_phone" },
    ...overrides,
  };
}

function fakeClient(rows: Row[] | null, opts: { readError?: unknown; stampError?: unknown } = {}) {
  const filters: Array<[string, string, unknown]> = [];
  const stamps: Row[] = [];
  const client = {
    from(table: string) {
      assertEquals(table, "venue_orders");
      const chain = {
        select() {
          return chain;
        },
        eq(column: string, value: unknown) {
          filters.push(["eq", column, value]);
          return chain;
        },
        not(column: string, op: string, value: unknown) {
          filters.push(["not", `${column} ${op}`, value]);
          return Promise.resolve({ data: opts.readError ? null : rows, error: opts.readError ?? null });
        },
      };
      return chain;
    },
    rpc(name: string, args: Row) {
      assertEquals(name, MARK_CARD_BILL_CANCELLED_RPC);
      stamps.push(args);
      return Promise.resolve({ data: !opts.stampError, error: opts.stampError ?? null });
    },
  };
  return { client, filters, stamps };
}

function stripe(statuses: Record<string, string | string[]>, over: Partial<CardBillCancelDeps> = {}) {
  const calls = { retrieve: [] as string[], cancel: [] as Array<[string, string, string]> };
  const seen: Record<string, number> = {};
  const deps: CardBillCancelDeps = {
    // A list answers in order, one status per read (the last repeats).
    retrievePaymentIntent: (id, account) => {
      calls.retrieve.push(`${id}@${account}`);
      const answer = statuses[id];
      const n = seen[id] = (seen[id] ?? 0) + 1;
      const status = Array.isArray(answer) ? answer[Math.min(n, answer.length) - 1] : answer;
      return Promise.resolve({ id, status, latest_charge: `ch_${id}_${n}` });
    },
    cancelPaymentIntent: (id, account, key) => {
      calls.cancel.push([id, account, key]);
      return Promise.resolve({ id, status: "canceled" });
    },
    ...over,
  };
  return { deps, calls };
}

Deno.test("#4490 card bill cancel: reads only this tab's failed Stripe bills with a PaymentIntent", async () => {
  const db = fakeClient([]);
  const result = await cancelOpenCardBills(db.client, SESSION, stripe({}).deps, quiet);
  assertEquals(result, { ok: true, cancelled: 0 });
  assertEquals(db.filters, [
    ["eq", "session_id", SESSION],
    ["eq", "money_path", "mingla"],
    ["eq", "provider", "stripe"],
    ["eq", "payment_status", "failed"],
    ["not", "stripe_payment_intent_id is", null],
  ]);
});

for (const status of ["requires_payment_method", "requires_confirmation", "requires_action"]) {
  Deno.test(`#4490 card bill cancel: a payable ${status} is cancelled on the venue's account, then stamped`, async () => {
    const db = fakeClient([bill("a")]);
    const { deps, calls } = stripe({ pi_a: status });
    const result = await cancelOpenCardBills(db.client, SESSION, deps, quiet);
    assertEquals(result, { ok: true, cancelled: 1 });
    assertEquals(calls.cancel, [["pi_a", "acct_venue", cardBillCancelKey("a", "ch_pi_a_1")]]);
    assertEquals(cardBillCancelKey("a", "ch_pi_a_1"), "venue_card_bill_cancel:a:ch_pi_a_1");
    assertEquals(db.stamps, [{ p_order_id: "a", p_session_id: SESSION }]);
  });
}

Deno.test("#4490 card bill cancel: one already canceled at Stripe is stamped without a second cancel", async () => {
  const db = fakeClient([bill("a")]);
  const { deps, calls } = stripe({ pi_a: "canceled" });
  assertEquals(await cancelOpenCardBills(db.client, SESSION, deps, quiet), { ok: true, cancelled: 1 });
  assertEquals(calls.cancel.length, 0);
  assertEquals(db.stamps.length, 1);
});

for (const status of ["succeeded", "processing", "requires_capture"]) {
  Deno.test(`#4490 card bill cancel: a ${status} bill means the guest paid by card: no cancel, no stamp, no cash`, async () => {
    const db = fakeClient([bill("a")]);
    const { deps, calls } = stripe({ pi_a: status });
    assertEquals(
      await cancelOpenCardBills(db.client, SESSION, deps, quiet),
      { ok: false, code: "tab_bill_paid_by_card" },
    );
    assertEquals(calls.cancel.length, 0);
    assertEquals(db.stamps.length, 0);
  });
}

// Stripe refuses (throws) to cancel a PaymentIntent the guest is paying or has
// paid; the PaymentIntent is read again and routed on what it is now.
for (
  const [label, after, expected, stamped] of [
    ["the guest paid meanwhile", "succeeded", { ok: false, code: "tab_bill_paid_by_card" }, 0],
    ["the guest is paying", "processing", { ok: false, code: "tab_bill_paid_by_card" }, 0],
    ["it was cancelled meanwhile", "canceled", { ok: true, cancelled: 1 }, 1],
    ["it is payable again (the attempt declined)", "requires_payment_method", { ok: false, code: "internal_error" }, 0],
  ] as const
) {
  Deno.test(`#4490 card bill cancel: a refused cancel is read again: ${label}`, async () => {
    const db = fakeClient([bill("a")]);
    const { deps, calls } = stripe({ pi_a: ["requires_payment_method", after] }, {
      cancelPaymentIntent: () =>
        Promise.reject({ type: "StripeInvalidRequestError", code: "payment_intent_unexpected_state" }),
    });
    assertEquals(await cancelOpenCardBills(db.client, SESSION, deps, quiet), expected);
    assertEquals(calls.retrieve.length, 2);
    assertEquals(db.stamps.length, stamped);
  });
}

Deno.test("#4490 card bill cancel: a later attempt uses a new key, so a refused cancel is never replayed", async () => {
  // First close: the guest was paying; the cancel was refused under attempt 1's key.
  const first = fakeClient([bill("a")]);
  const one = stripe({ pi_a: ["requires_payment_method", "requires_payment_method"] }, {
    cancelPaymentIntent: (_id, _acct, key) => {
      one.calls.cancel.push(["pi_a", "acct_venue", key]);
      return Promise.reject({ code: "payment_intent_unexpected_state" });
    },
  });
  await cancelOpenCardBills(first.client, SESSION, one.deps, quiet);
  // The attempt declined: Stripe now shows a new latest charge, so a new key.
  const again = fakeClient([bill("a")]);
  const two = stripe({ pi_a: "requires_payment_method" }, {
    retrievePaymentIntent: (id) =>
      Promise.resolve({ id, status: "requires_payment_method", latest_charge: { id: "ch_second" } }),
  });
  assertEquals(await cancelOpenCardBills(again.client, SESSION, two.deps, quiet), { ok: true, cancelled: 1 });
  assertEquals(one.calls.cancel[0][2], "venue_card_bill_cancel:a:ch_pi_a_1");
  assertEquals(two.calls.cancel[0][2], "venue_card_bill_cancel:a:ch_second");
  assertEquals(cardBillCancelKey("a", null), "venue_card_bill_cancel:a:none");
});

for (
  const [label, over] of [
    ["the retrieve throws", { retrievePaymentIntent: () => Promise.reject(new Error("ECONNRESET")) }],
    ["the cancel throws and the read again throws", {
      cancelPaymentIntent: () => Promise.reject({ statusCode: 500 }),
      retrievePaymentIntent: (() => {
        let n = 0;
        return (id: string) =>
          ++n === 1 ? Promise.resolve({ id, status: "requires_payment_method" }) : Promise.reject(new Error("down"));
      })(),
    }],
    ["Stripe answers an unknown status", { retrievePaymentIntent: (id: string) => Promise.resolve({ id, status: "weird" }) }],
  ] as const
) {
  Deno.test(`#4490 card bill cancel: ${label} is retryable and never stamps`, async () => {
    const db = fakeClient([bill("a")]);
    const { deps } = stripe({ pi_a: "requires_payment_method" }, over as Partial<CardBillCancelDeps>);
    assertEquals(
      await cancelOpenCardBills(db.client, SESSION, deps, quiet),
      { ok: false, code: "internal_error" },
    );
    assertEquals(db.stamps.length, 0);
  });
}

Deno.test("#4490 card bill cancel: a stamp that fails after the cancel is retryable, and the retry stamps", async () => {
  const first = fakeClient([bill("a")], { stampError: { code: "40001", message: "x" } });
  assertEquals(
    await cancelOpenCardBills(first.client, SESSION, stripe({ pi_a: "requires_payment_method" }).deps, quiet),
    { ok: false, code: "internal_error" },
  );
  // The retry finds it canceled at Stripe and only stamps.
  const again = fakeClient([bill("a")]);
  const { deps, calls } = stripe({ pi_a: "canceled" });
  assertEquals(await cancelOpenCardBills(again.client, SESSION, deps, quiet), { ok: true, cancelled: 1 });
  assertEquals(calls.cancel.length, 0);
});

Deno.test("#4490 card bill cancel: rounds, stamped bills and bills with no account are handled", async () => {
  // A non-settlement order and an already stamped bill are skipped.
  const db = fakeClient([
    bill("round", { metadata: { settlement_method: "bill_to_phone" } }),
    bill("stamped", { metadata: { tab_settlement: true, provider_cancelled_at: "2028-12-14T00:00:00Z" } }),
    // A mismatch: the money moved but not as billed; nothing more can be charged.
    bill("review", {
      metadata: { tab_settlement: true, provider_money_review: { reason: "amount_or_currency_mismatch" } },
    }),
    bill("open"),
  ]);
  const { deps, calls } = stripe({ pi_open: "requires_payment_method" });
  assertEquals(await cancelOpenCardBills(db.client, SESSION, deps, quiet), { ok: true, cancelled: 1 });
  assertEquals(calls.retrieve, ["pi_open@acct_venue"]);
  // A bill with no connected account cannot be cancelled: never cash.
  const noAccount = fakeClient([bill("a", { stripe_account_id: null })]);
  assertEquals(
    await cancelOpenCardBills(noAccount.client, SESSION, stripe({}).deps, quiet),
    { ok: false, code: "internal_error" },
  );
  // An unreadable tab: never cash.
  assertEquals(
    await cancelOpenCardBills(fakeClient(null, { readError: { message: "x" } }).client, SESSION, stripe({}).deps, quiet),
    { ok: false, code: "internal_error" },
  );
});

Deno.test("#4490 card bill cancel: two open bills stop at the first that the guest paid", async () => {
  const db = fakeClient([bill("a"), bill("b")]);
  const { deps, calls } = stripe({ pi_a: "requires_payment_method", pi_b: "succeeded" });
  assertEquals(
    await cancelOpenCardBills(db.client, SESSION, deps, quiet),
    { ok: false, code: "tab_bill_paid_by_card" },
  );
  assertEquals(calls.cancel.length, 1);
});

// ---------------------------------------------------------------------------
// venue-order-staff: where the cancel runs, and the single-order cash guard.
// ---------------------------------------------------------------------------
const source = await Deno.readTextFile(new URL("../../venue-order-staff/index.ts", import.meta.url));

function between(start: string, end: string): string {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + 1);
  assert(a >= 0 && b > a, `${start} not found`);
  return source.slice(a, b);
}

Deno.test("#4490 venue-order-staff: only the cash close goes through closeTabForCash", () => {
  const close = between("async function handleTabClose(", "function mapTabRpcError(");
  const call = close.indexOf("? await closeTabForCash(");
  assert(close.indexOf('const answer = method === "venue_collected"') > 0 && call > 0);
  assert(close.slice(call).startsWith("? await closeTabForCash(\n      close,\n      () => cancelOpenCardBills(supabase, sessionId, cardBillCancelDeps()),"));
  assert(close.includes(": await close();"), "a phone close never cancels");
  assert(close.includes('if ("refusal" in answer) return fail(answer.refusal);'));
  assertEquals(close.split("cancelOpenCardBills(").length, 2, "one cancel site");
  assertEquals(TAB_CARD_BILL_OPEN, "tab_card_bill_open");
});

// closeTabForCash: the sequence the cash close runs, with fakes.
function closes(...answers: TabCloseAnswer[]) {
  let n = 0;
  return {
    calls: () => n,
    close: () => Promise.resolve(answers[Math.min(n++, answers.length - 1)]),
  };
}
const REFUSED: TabCloseAnswer = { data: null, error: { message: "tab_card_bill_open" } };
const CLOSED: TabCloseAnswer = { data: { tabState: "closed" }, error: null };

Deno.test("#4490 closeTabForCash: a close that is not refused for a card bill never cancels", async () => {
  for (const first of [CLOSED, { data: null, error: { message: "not_authorized" } }, { data: null, error: { message: "tab_not_open" } }, { data: null, error: { message: "tab_on_till" } }]) {
    const c = closes(first);
    let cancels = 0;
    const answer = await closeTabForCash(c.close, () => {
      cancels += 1;
      return Promise.resolve({ ok: true, cancelled: 1 });
    });
    assertEquals(answer, first);
    assertEquals([c.calls(), cancels], [1, 0]);
  }
});

Deno.test("#4490 closeTabForCash: refused, cancelled, then the second close's answer", async () => {
  const c = closes(REFUSED, CLOSED);
  assertEquals(await closeTabForCash(c.close, () => Promise.resolve({ ok: true, cancelled: 1 })), CLOSED);
  assertEquals(c.calls(), 2);
});

Deno.test("#4490 closeTabForCash: refused twice hands back the second refusal (staff try again)", async () => {
  const c = closes(REFUSED, REFUSED);
  assertEquals(await closeTabForCash(c.close, () => Promise.resolve({ ok: true, cancelled: 1 })), REFUSED);
  assertEquals(c.calls(), 2);
});

for (const code of ["tab_bill_paid_by_card", "internal_error"] as const) {
  Deno.test(`#4490 closeTabForCash: a cancel that answers ${code} closes nothing`, async () => {
    const c = closes(REFUSED, CLOSED);
    assertEquals(await closeTabForCash(c.close, () => Promise.resolve({ ok: false, code })), { refusal: code });
    assertEquals(c.calls(), 1);
  });
}

Deno.test("#4490 venue-order-staff: tab_card_bill_open maps to its own staff answer", () => {
  const map = between("function mapTabRpcError(", "function cardBillCancelDeps(");
  assert(map.includes('if (message.includes(TAB_CARD_BILL_OPEN)) {'));
  assert(map.includes('return fail("tab_card_bill_open");'));
});

Deno.test("#4490 venue-order-staff: the Stripe cancel carries its idempotency key on the venue's account", () => {
  const deps = between("function cardBillCancelDeps(", "// =====");
  assert(deps.includes("stripe.paymentIntents.cancel(id, {}, {"));
  assert(deps.includes("idempotencyKey: idempotencyKey,"));
  assert(deps.includes("stripeAccount: account,"));
});

Deno.test("#4490 venue-order-staff: one order with its bill on the phone is never marked paid in cash", () => {
  const settle = between("async function handleSettle(", "async function billToPhone(");
  const cash = settle.slice(settle.indexOf('if (method === "venue_collected") {'));
  assert(cash.includes('.eq("money_path", "venue_collected")'));
  assert(cash.includes('.select("id");'));
  assert(cash.includes('order.money_path === "mingla" ? "order_bill_on_phone" : "transition_not_allowed"'));
  assert(settle.includes('"id, brand_id, venue_id, session_id, money_path, payment_status, currency, "'));
});

// ---------------------------------------------------------------------------
// Copy.
// ---------------------------------------------------------------------------
for (
  const [code, must] of [
    ["tab_card_bill_open", ["still open", "Try again", "Nothing new has been charged."]],
    ["tab_bill_paid_by_card", ["paid this tab by card", "don't take cash"]],
    ["order_bill_on_phone", ["on the guest's phone", "charge them twice"]],
  ] as const
) {
  Deno.test(`#4490 ${code}: 409, staff-only, says what to do`, () => {
    assertEquals(venueOrderErrorStatus(code), 409);
    const staff = venueOrderErrorCopy(code, "staff") ?? "";
    for (const words of must) assert(staff.includes(words), `${code}: ${words}`);
    assertEquals(venueOrderErrorCopy(code, "guest"), null);
  });
}

Deno.test("#4490 tab_bill_failed keeps telling staff to check with the guest until the migration is live", () => {
  // The edge deploys before 20281214004490 is applied by hand: promising
  // "the card bill is cancelled first" before then would be untrue.
  const staff = venueOrderErrorCopy("tab_bill_failed", "staff") ?? "";
  assert(staff.includes("check with them before you take payment at the venue"));
  assertEquals(staff.includes("cancelled first"), false);
});

Deno.test("#4490 the late refund tells the guest and the brand the tab was already settled", () => {
  const copyFor = (state: string) =>
    sourceRefundNoticeCopy({
      state,
      amountLabel: "£22.60",
      sourceLabel: "The Lantern",
      sourceType: "venue_menu_order",
      refundKind: "late_payment_no_value",
      fullRefund: true,
    });
  for (const state of ["queued", "provider_pending"]) {
    assertEquals(copyFor(state), {
      buyer: "Your tab was already settled at the venue, so we're refunding your phone payment of £22.60 in full.",
      brand: "The Lantern: A tab was already settled at the venue when the guest's phone payment arrived, so their £22.60 is being refunded in full.",
    });
  }
  assertEquals(copyFor("processed"), {
    buyer: "Your tab was already settled at the venue, so your phone payment of £22.60 has been refunded in full.",
    brand: "The Lantern: A tab was already settled at the venue when the guest's phone payment arrived, so their £22.60 has been refunded in full.",
  });
  // Any other state uses the generic wording, never this.
  assertEquals(copyFor("needs_attention").buyer.includes("already settled"), false);
  // Another venue refund kind keeps the generic wording.
  const generic = sourceRefundNoticeCopy({
    state: "processed",
    amountLabel: "£5.00",
    sourceLabel: "The Lantern",
    sourceType: "venue_menu_order",
    refundKind: "venue_order_venue_approved",
  });
  assertEquals(generic.buyer.includes("already settled"), false);
});

// ---------------------------------------------------------------------------
// The webhook's log for money that did not buy what it was billed for.
// ---------------------------------------------------------------------------
Deno.test("#4490 webhook: a mismatch and a late refund are logged with ids only", () => {
  const logged: Array<[string, Record<string, unknown> | undefined]> = [];
  const log = (m: string, d?: Record<string, unknown>) => logged.push([m, d]);
  logVenueOrderMoneyReview({ matched: true, status: "amount_or_currency_mismatch" } as never, "o1", "stripe", log);
  logVenueOrderMoneyReview(
    { matched: true, status: "finalized", lateRefund: { refundId: "r1", reason: "queued", amountCents: 2260 } } as never,
    "o2",
    "paystack",
    log,
  );
  logVenueOrderMoneyReview({ matched: true, status: "finalized", tabClosed: true } as never, "o3", "stripe", log);
  logVenueOrderMoneyReview({ matched: true, status: "replayed" } as never, "o4", "stripe", log);
  assertEquals(logged, [
    ["[venue-order-webhook] provider money did not match the bill", { orderId: "o1", provider: "stripe" }],
    ["[venue-order-webhook] payment after the tab was settled; refunded in full", {
      orderId: "o2",
      provider: "paystack",
      refundId: "r1",
      refundReason: "queued",
    }],
  ]);
});

Deno.test("#4490 webhook: both rails log the finalize result before the new-order alert", async () => {
  const webhook = await Deno.readTextFile(new URL("../venueOrderWebhook.ts", import.meta.url));
  assertEquals(webhook.split('logVenueOrderMoneyReview(result, orderId, "stripe");').length, 2);
  assertEquals(webhook.split('logVenueOrderMoneyReview(result, order.id, "paystack");').length, 2);
});
