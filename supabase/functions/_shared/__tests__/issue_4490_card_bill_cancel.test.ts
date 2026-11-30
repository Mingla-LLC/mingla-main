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
  MARK_CARD_BILL_CANCELLED_RPC,
  TAB_CARD_BILL_OPEN,
} from "../venueCardBillCancel.ts";
import {
  venueOrderErrorCopy,
  venueOrderErrorStatus,
} from "../venueOrderPricing.ts";
import { sourceRefundNoticeCopy } from "../sourceRefundNotifications.ts";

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

function stripe(statuses: Record<string, string>, over: Partial<CardBillCancelDeps> = {}) {
  const calls = { retrieve: [] as string[], cancel: [] as Array<[string, string, string]> };
  const deps: CardBillCancelDeps = {
    retrievePaymentIntent: (id, account) => {
      calls.retrieve.push(`${id}@${account}`);
      return Promise.resolve({ id, status: statuses[id] });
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
    assertEquals(calls.cancel, [["pi_a", "acct_venue", cardBillCancelKey("a")]]);
    assertEquals(cardBillCancelKey("a"), "venue_card_bill_cancel:a");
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

Deno.test("#4490 card bill cancel: a cancel that loses to the guest paying answers paid by card", async () => {
  const db = fakeClient([bill("a")]);
  const { deps } = stripe({ pi_a: "requires_payment_method" }, {
    cancelPaymentIntent: (id) => Promise.resolve({ id, status: "succeeded" }),
  });
  assertEquals(
    await cancelOpenCardBills(db.client, SESSION, deps, quiet),
    { ok: false, code: "tab_bill_paid_by_card" },
  );
  assertEquals(db.stamps.length, 0);
});

for (
  const [label, over] of [
    ["the retrieve throws", { retrievePaymentIntent: () => Promise.reject(new Error("ECONNRESET")) }],
    ["the cancel throws", { cancelPaymentIntent: () => Promise.reject({ statusCode: 500 }) }],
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

Deno.test("#4490 venue-order-staff: the cancel runs only after the close RPC refused tab_card_bill_open", () => {
  const close = between("async function handleTabClose(", "function mapTabRpcError(");
  const firstClose = close.indexOf("let { data, error } = await close();");
  const guard = close.indexOf(
    'if (error && method === "venue_collected" && error.message.includes(TAB_CARD_BILL_OPEN)) {',
  );
  const cancel = close.indexOf("await cancelOpenCardBills(");
  const retry = close.indexOf("({ data, error } = await close());");
  const mapped = close.indexOf("if (error) return mapTabRpcError(error.message);");
  assert(firstClose > 0 && guard > firstClose && cancel > guard && retry > cancel && mapped > retry);
  assertEquals(close.split("await cancelOpenCardBills(").length, 2, "one cancel site");
  assertEquals(close.split("await close()").length, 3, "the close runs at most twice");
  assert(close.slice(cancel, retry).includes("if (!cancelled.ok) return fail(cancelled.code);"));
  assertEquals(TAB_CARD_BILL_OPEN, "tab_card_bill_open");
});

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

Deno.test("#4490 tab_bill_failed no longer sends staff to the guest's link", () => {
  const staff = venueOrderErrorCopy("tab_bill_failed", "staff") ?? "";
  assertEquals(staff.includes("check with them"), false);
  assert(staff.includes("Take payment at the venue"));
  assert(staff.includes("cancelled first"));
});

Deno.test("#4490 the late refund tells the guest and the brand the tab was already settled", () => {
  for (const state of ["queued", "provider_pending", "processed"]) {
    const copy = sourceRefundNoticeCopy({
      state,
      amountLabel: "£22.60",
      sourceLabel: "The Lantern",
      sourceType: "venue_menu_order",
      refundKind: "late_payment_no_value",
      fullRefund: true,
    });
    assert(copy.buyer.includes("already settled at the venue"), copy.buyer);
    assert(copy.buyer.includes("£22.60") && copy.buyer.includes("in full"));
    assert(copy.brand.startsWith("The Lantern: "));
  }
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
