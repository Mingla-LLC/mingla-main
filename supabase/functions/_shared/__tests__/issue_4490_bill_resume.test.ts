// Issue #4490 (follow-up to #3645 D1) — a bill-to-phone bill goes to the
// payment provider ONCE (_shared/venueBillResume.ts).
//
// The fake order table applies each conditional write the way Postgres would
// (every .eq / .is filter must hold), so a lost race, a bound reference and a
// failed initialize are real states here, not canned answers.
//
// FAILS-ON-REVERT: re-price or re-send a bill already out, show a link that was
// never bound, mark a live bill failed, re-create a PaymentIntent past the
// idempotency window, or resume a guest's own order -> the matching case fails.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  BILL_ALREADY_SENT,
  BIND_PAYSTACK_RPC,
  bindVenueBillPaystack,
  resumeVenueBill,
  sendVenueBill,
  sendVenueBillPaystack,
  sendVenueBillStripe,
  STRIPE_IDEMPOTENCY_SAFE_MS,
  venueBillAlreadyOut,
  type VenueBillDeps,
  venueBillIdempotencyKey,
  venueBillPaymentIntentBody,
} from "../venueBillResume.ts";
import {
  venueOrderErrorCopy,
  venueOrderErrorStatus,
} from "../venueOrderPricing.ts";

const ORDER = "11111111-1111-4111-8111-111111111111";
const BRAND = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2028-12-12T12:00:00Z");
const URL_A = "https://checkout.paystack.com/aaaa";
const URL_B = "https://checkout.paystack.com/bbbb";
const quiet = () => {};
/** A stand-in sha256: 64 hex characters that differ by input. */
function fakeHash(value: string): string {
  let h = 0;
  for (const c of value) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h.toString(16).padStart(8, "0").repeat(8);
}

type Row = Record<string, unknown>;

function staffBill(overrides: Row = {}): Row {
  return {
    id: ORDER,
    brand_id: BRAND,
    money_path: "mingla",
    provider: "paystack",
    payment_status: "pending",
    total_cents: 52_500,
    currency: "NGN",
    expires_at: null,
    updated_at: new Date(NOW - 60_000).toISOString(),
    buyer_email: "amara@example.com",
    mingla_fee_cents: 1_500,
    platform_service_fee_cents: 900,
    stripe_payment_intent_id: null,
    stripe_checkout_session_id: null,
    stripe_account_id: null,
    paystack_reference: null,
    buyer_status_token_hash: "old-hash",
    metadata: { tab_settlement: true, settlement_method: "bill_to_phone" },
    ...overrides,
  };
}

function holds(row: Row, filters: Array<[string, string, unknown]>): boolean {
  return filters.every(([op, column, value]) =>
    op === "eq" ? row[column] === value : row[column] === null
  );
}

/**
 * The order table with one row. `onRpc` may replace the bind RPC's answer;
 * by default it applies the same conditional write the migration does.
 */
function fakeDb(row: Row | null, opts: {
  bind?: { data?: unknown; error?: unknown } | ((args: Row) => { data?: unknown; error?: unknown });
  readError?: unknown;
  beforeBind?: () => void;
  /** The PaymentIntent bind write fails. */
  intentBindError?: unknown;
} = {}) {
  const state = { row: row === null ? null : structuredClone(row) as Row | null };
  const writes: Array<{ values: Row; filters: Array<[string, string, unknown]>; matched: number }> = [];
  const rpcCalls: Array<{ name: string; args: Row }> = [];
  const reads: string[] = [];
  const client = {
    rpc(name: string, args: Row) {
      rpcCalls.push({ name, args });
      opts.beforeBind?.();
      if (name !== BIND_PAYSTACK_RPC) throw new Error(`unexpected rpc ${name}`);
      const configured = typeof opts.bind === "function" ? opts.bind(args) : opts.bind;
      if (configured !== undefined) {
        return Promise.resolve({ data: configured.data ?? null, error: configured.error ?? null });
      }
      const r = state.row;
      const ok = r !== null && r.money_path === "mingla" && r.payment_status === "pending" &&
        r.provider === "paystack" && r.paystack_reference === null;
      if (ok) {
        r.paystack_reference = args.p_reference;
        r.buyer_status_token_hash = args.p_token_hash;
        r.metadata = {
          ...(r.metadata as Row),
          payment_continuation: {
            authorization_url: args.p_authorization_url,
            reference: args.p_reference,
          },
        };
      }
      return Promise.resolve({ data: ok, error: null });
    },
    from(table: string) {
      assertEquals(table, "venue_orders");
      return {
        select(columns: string) {
          reads.push(columns);
          const chain = {
            eq() {
              return chain;
            },
            maybeSingle() {
              if (opts.readError) return Promise.resolve({ data: null, error: opts.readError });
              return Promise.resolve({
                data: state.row === null ? null : structuredClone(state.row),
                error: null,
              });
            },
          };
          return chain;
        },
        update(values: Row) {
          const filters: Array<[string, string, unknown]> = [];
          const write = { values, filters, matched: 0 };
          writes.push(write);
          const apply = () => {
            if (state.row !== null && holds(state.row, filters)) {
              Object.assign(state.row, structuredClone(values));
              write.matched = 1;
              return [{ id: ORDER }];
            }
            return [];
          };
          const chain = {
            eq(column: string, value: unknown) {
              filters.push(["eq", column, value]);
              return chain;
            },
            is(column: string, value: unknown) {
              assertEquals(value, null);
              filters.push(["is", column, null]);
              return chain;
            },
            select() {
              if (opts.intentBindError && "stripe_payment_intent_id" in values) {
                return Promise.resolve({ data: null, error: opts.intentBindError });
              }
              return Promise.resolve({ data: apply(), error: null });
            },
            then(resolve: (v: unknown) => void) {
              resolve({ data: null, error: (apply(), null) });
            },
          };
          return chain;
        },
      };
    },
  };
  return { client, state, writes, rpcCalls, reads };
}

function fakeDeps(over: Partial<VenueBillDeps> = {}) {
  const calls = {
    init: [] as Row[],
    create: [] as Array<{ body: Row; options: Row }>,
    retrieve: [] as Array<[string, string]>,
    markFailed: [] as Array<[string, string]>,
  };
  let refs = 0;
  let tokens = 0;
  const deps: VenueBillDeps = {
    now: () => NOW,
    publishableKey: () => "pk_test",
    retrievePaymentIntent: (id, account) => {
      calls.retrieve.push([id, account]);
      return Promise.resolve({
        id,
        amount: 52_500,
        currency: "gbp",
        status: "requires_payment_method",
        client_secret: `${id}_secret`,
        metadata: { mingla_venue_order_id: ORDER, mingla_brand_id: BRAND },
      });
    },
    retrieveCheckoutSession: () => Promise.reject(new Error("not used")),
    createPaymentIntent: (body, options) => {
      calls.create.push({ body, options });
      return Promise.resolve({
        id: "pi_1",
        amount: body.amount,
        client_secret: "pi_1_secret",
        metadata: body.metadata,
      });
    },
    paymentMethodTypes: () => ["card"],
    initializePaystack: (bill) => {
      calls.init.push({ ...bill });
      return Promise.resolve({ authorization_url: URL_A });
    },
    newPaystackReference: (orderId) => `mingla_vo_${orderId}_r${++refs}`,
    newBuyerStatusToken: () => `token-${++tokens}`,
    sha256Hex: (value) => Promise.resolve(fakeHash(value)),
    describeStripeFailure: () => "stripe_payment_intent_create_failed:400",
    markFailed: (orderId, reason) => {
      calls.markFailed.push([orderId, reason]);
      return Promise.resolve();
    },
    ...over,
  };
  return { deps, calls };
}

const PAYSTACK_SEND = {
  orderId: ORDER,
  brandId: BRAND,
  totalCents: 52_500,
  buyerEmail: "amara@example.com",
  applicationFeeCents: 2_400,
  buyerStatusToken: "token-first",
  resumed: false,
  refusal: "tab_bill_not_sendable" as const,
};

// ---------------------------------------------------------------------------
// Paystack: initialize, then bind once.
// ---------------------------------------------------------------------------
Deno.test("#4490 paystack first send: initialize, then bind reference, token and link in one write", async () => {
  const db = fakeDb(staffBill());
  const { deps, calls } = fakeDeps();
  const result = await sendVenueBillPaystack(db.client, PAYSTACK_SEND, deps, quiet);
  assertEquals(result, {
    ok: true,
    provider: "paystack",
    resumed: false,
    authorizationUrl: URL_A,
    buyerStatusToken: "token-first",
    totalCents: 52_500,
    currency: "NGN",
  });
  assertEquals(calls.init, [{
    orderId: ORDER,
    brandId: BRAND,
    reference: `mingla_vo_${ORDER}_r1`,
    buyerStatusToken: "token-first",
    totalCents: 52_500,
    buyerEmail: "amara@example.com",
    applicationFeeCents: 2_400,
  }]);
  assertEquals(db.rpcCalls, [{
    name: BIND_PAYSTACK_RPC,
    args: {
      p_order_id: ORDER,
      p_reference: `mingla_vo_${ORDER}_r1`,
      p_token_hash: fakeHash("token-first"),
      p_authorization_url: URL_A,
    },
  }]);
  assertEquals(db.state.row?.paystack_reference, `mingla_vo_${ORDER}_r1`);
  assertEquals((db.state.row?.metadata as Row).tab_settlement, true, "marker kept");
  assertEquals(calls.markFailed.length, 0);
});

Deno.test("#4490 paystack: a send that loses the bind hands back the winner's link, never its own", async () => {
  // Pad B binds while pad A is initializing.
  const db = fakeDb(staffBill(), {
    beforeBind: () => {
      const r = db.state.row!;
      if (r.paystack_reference === null) {
        r.paystack_reference = `mingla_vo_${ORDER}_padB`;
        r.buyer_status_token_hash = fakeHash("padB");
        r.metadata = {
          ...(r.metadata as Row),
          payment_continuation: { authorization_url: URL_B, reference: `mingla_vo_${ORDER}_padB` },
        };
      }
    },
  });
  const { deps, calls } = fakeDeps();
  const result = await sendVenueBillPaystack(db.client, PAYSTACK_SEND, deps, quiet);
  assertEquals(result, {
    ok: true,
    provider: "paystack",
    resumed: true,
    authorizationUrl: URL_B,
    buyerStatusToken: null,
    totalCents: 52_500,
    currency: "NGN",
  });
  assertEquals(calls.init.length, 1, "this send initialized, but its link is never shown");
  assertEquals(db.state.row?.paystack_reference, `mingla_vo_${ORDER}_padB`);
  assertEquals(db.state.row?.buyer_status_token_hash, fakeHash("padB"), "the winner's token stands");
  assertEquals(calls.markFailed.length, 0);
});

Deno.test("#4490 paystack: a lost bind whose winner left no link answers bill_already_sent", async () => {
  const db = fakeDb(staffBill(), {
    beforeBind: () => {
      db.state.row!.paystack_reference = `mingla_vo_${ORDER}_old`;
    },
  });
  const { deps } = fakeDeps();
  const result = await sendVenueBillPaystack(db.client, PAYSTACK_SEND, deps, quiet);
  assertEquals(result, { ok: false, code: BILL_ALREADY_SENT });
});

Deno.test("#4490 paystack: a failed initialize with nothing bound marks the bill failed (today's answer)", async () => {
  const db = fakeDb(staffBill());
  const { deps, calls } = fakeDeps({
    initializePaystack: () => Promise.reject(new Error("Paystack initialize failed (500)")),
  });
  const result = await sendVenueBillPaystack(db.client, PAYSTACK_SEND, deps, quiet);
  assertEquals(result, { ok: false, code: "internal_error" });
  assertEquals(db.state.row?.payment_status, "failed");
  assertEquals((db.state.row?.metadata as Row).failure_reason, "Paystack initialize failed (500)");
  assertEquals((db.state.row?.metadata as Row).tab_settlement, true, "marker kept");
  const fail = db.writes.find((w) => w.values.payment_status === "failed")!;
  assertEquals(fail.filters, [
    ["eq", "id", ORDER],
    ["eq", "payment_status", "pending"],
    ["is", "paystack_reference", null],
  ]);
  assertEquals(calls.markFailed.length, 0, "the Stripe marker is never used on Paystack");
});

Deno.test("#4490 paystack: a failed initialize never fails a bill another send bound meanwhile", async () => {
  const db = fakeDb(staffBill());
  const { deps } = fakeDeps({
    initializePaystack: () => {
      const r = db.state.row!;
      r.paystack_reference = `mingla_vo_${ORDER}_padB`;
      r.metadata = {
        ...(r.metadata as Row),
        payment_continuation: { authorization_url: URL_B, reference: `mingla_vo_${ORDER}_padB` },
      };
      return Promise.reject(new Error("timeout"));
    },
  });
  const result = await sendVenueBillPaystack(db.client, PAYSTACK_SEND, deps, quiet);
  assert(result.ok && result.provider === "paystack");
  assertEquals(result.authorizationUrl, URL_B);
  assertEquals(db.state.row?.payment_status, "pending");
});

Deno.test("#4490 paystack: a bind error answers internal_error and the unbound link is not shown", async () => {
  const db = fakeDb(staffBill(), { bind: { error: { code: "40001", message: "serialize" } } });
  const { deps } = fakeDeps();
  const result = await sendVenueBillPaystack(db.client, PAYSTACK_SEND, deps, quiet);
  assertEquals(result, { ok: false, code: "internal_error" });
  assertEquals(db.state.row?.paystack_reference, null);
});

Deno.test("#4490 paystack: before the migration, the bind falls back to the same conditional write", async () => {
  const db = fakeDb(staffBill(), {
    bind: { error: { code: "PGRST202", message: "Could not find the function" } },
  });
  const outcome = await bindVenueBillPaystack(db.client, {
    orderId: ORDER,
    reference: `mingla_vo_${ORDER}_1`,
    tokenHash: fakeHash("t1"),
    authorizationUrl: URL_A,
  }, quiet);
  assertEquals(outcome, "bound");
  const bind = db.writes.find((w) => "paystack_reference" in w.values)!;
  assertEquals(bind.filters, [
    ["eq", "id", ORDER],
    ["eq", "money_path", "mingla"],
    ["eq", "payment_status", "pending"],
    ["is", "paystack_reference", null],
  ]);
  assertEquals((db.state.row?.metadata as Row).payment_continuation, {
    authorization_url: URL_A,
    reference: `mingla_vo_${ORDER}_1`,
  });
  assertEquals((db.state.row?.metadata as Row).tab_settlement, true);
  // A second fallback bind finds the reference taken.
  assertEquals(
    await bindVenueBillPaystack(db.client, {
      orderId: ORDER,
      reference: `mingla_vo_${ORDER}_2`,
      tokenHash: fakeHash("t2"),
      authorizationUrl: URL_B,
    }, quiet),
    "lost",
  );
  assertEquals(db.state.row?.paystack_reference, `mingla_vo_${ORDER}_1`);
});

// ---------------------------------------------------------------------------
// Resume
// ---------------------------------------------------------------------------
const BOUND_PAYSTACK = staffBill({
  paystack_reference: `mingla_vo_${ORDER}_r0`,
  metadata: {
    tab_settlement: true,
    settlement_method: "bill_to_phone",
    payment_continuation: { authorization_url: URL_B, reference: `mingla_vo_${ORDER}_r0` },
  },
});

Deno.test("#4490 resume: a bound Paystack bill hands back its link, with nothing written or sent", async () => {
  const db = fakeDb(BOUND_PAYSTACK);
  const { deps, calls } = fakeDeps();
  const result = await resumeVenueBill(db.client, ORDER, "tab_bill_not_sendable", deps, quiet);
  assertEquals(result, {
    ok: true,
    provider: "paystack",
    resumed: true,
    authorizationUrl: URL_B,
    buyerStatusToken: null,
    totalCents: 52_500,
    currency: "NGN",
  });
  assertEquals(db.writes.length, 0);
  assertEquals(db.rpcCalls.length, 0);
  assertEquals(calls.init.length, 0);
  assertEquals(db.state.row, BOUND_PAYSTACK);
});

for (
  const [label, continuation] of [
    ["a link for another reference", { authorization_url: URL_B, reference: "mingla_vo_other" }],
    ["a link off checkout.paystack.com", { authorization_url: "https://evil.example/pay", reference: `mingla_vo_${ORDER}_r0` }],
    ["no stored link (sent before links were stored)", undefined],
  ] as const
) {
  Deno.test(`#4490 resume: a Paystack reference with ${label} answers bill_already_sent`, async () => {
    const metadata: Row = { tab_settlement: true, settlement_method: "bill_to_phone" };
    if (continuation !== undefined) metadata.payment_continuation = continuation;
    const db = fakeDb(staffBill({ paystack_reference: `mingla_vo_${ORDER}_r0`, metadata }));
    const { deps, calls } = fakeDeps();
    const result = await resumeVenueBill(db.client, ORDER, "tab_bill_not_sendable", deps, quiet);
    assertEquals(result, { ok: false, code: BILL_ALREADY_SENT });
    assertEquals(calls.init.length, 0);
    assertEquals(db.writes.length, 0);
  });
}

Deno.test("#4490 resume: on the rail with nothing bound, the bill is sent from the row's own money", async () => {
  const db = fakeDb(staffBill());
  const { deps, calls } = fakeDeps();
  const result = await resumeVenueBill(db.client, ORDER, "transition_not_allowed", deps, quiet);
  assert(result.ok && result.provider === "paystack");
  assertEquals(result.resumed, true);
  assertEquals(result.buyerStatusToken, "token-1", "a new token: nothing was out");
  assertEquals(calls.init, [{
    orderId: ORDER,
    brandId: BRAND,
    reference: `mingla_vo_${ORDER}_r1`,
    buyerStatusToken: "token-1",
    totalCents: 52_500,
    buyerEmail: "amara@example.com",
    applicationFeeCents: 2_400,
  }]);
  assertEquals(db.state.row?.buyer_status_token_hash, fakeHash("token-1"));
});

Deno.test("#4490 resume: sendIfUnbound false never initializes Paystack or creates a PaymentIntent", async () => {
  for (const row of [staffBill(), staffBill({ provider: "stripe", currency: "GBP", stripe_account_id: "acct_1" })]) {
    const db = fakeDb(row);
    const { deps, calls } = fakeDeps();
    const result = await resumeVenueBill(db.client, ORDER, "transition_not_allowed", deps, quiet, {
      sendIfUnbound: false,
    });
    assertEquals(result, { ok: false, code: "transition_not_allowed" });
    assertEquals(calls.init.length + calls.create.length, 0);
    assertEquals(db.writes.length + db.rpcCalls.length, 0);
  }
});

for (
  const [label, row] of [
    ["a guest's own order (no bill_to_phone settlement)", staffBill({ ...BOUND_PAYSTACK, metadata: { payment_continuation: (BOUND_PAYSTACK.metadata as Row).payment_continuation } })],
    ["a guest web order with a Checkout Session", staffBill({ provider: "stripe", currency: "GBP", stripe_account_id: "acct_1", stripe_checkout_session_id: "cs_1" })],
    ["a paid bill", staffBill({ ...BOUND_PAYSTACK, payment_status: "paid" })],
    ["a failed bill", staffBill({ ...BOUND_PAYSTACK, payment_status: "failed" })],
    ["a venue_collected order", staffBill({ money_path: "venue_collected", provider: null })],
    ["a missing order", null],
  ] as const
) {
  Deno.test(`#4490 resume: ${label} is refused with the caller's code, nothing created`, async () => {
    const db = fakeDb(row as Row | null);
    const { deps, calls } = fakeDeps();
    for (const refusal of ["tab_bill_not_sendable", "transition_not_allowed"] as const) {
      const result = await resumeVenueBill(db.client, ORDER, refusal, deps, quiet);
      assertEquals(result, { ok: false, code: refusal });
    }
    assertEquals(calls.init.length + calls.create.length + calls.retrieve.length, 0);
    assertEquals(db.writes.length + db.rpcCalls.length, 0);
  });
}

Deno.test("#4490 resume: an unreadable order answers internal_error", async () => {
  const db = fakeDb(BOUND_PAYSTACK, { readError: { message: "boom" } });
  const { deps } = fakeDeps();
  assertEquals(
    await resumeVenueBill(db.client, ORDER, "tab_bill_not_sendable", deps, quiet),
    { ok: false, code: "internal_error" },
  );
});

// ---------------------------------------------------------------------------
// Stripe
// ---------------------------------------------------------------------------
const STRIPE_SEND = {
  orderId: ORDER,
  brandId: BRAND,
  totalCents: 52_500,
  currency: "GBP",
  buyerEmail: "amara@example.com",
  applicationFeeCents: 2_400,
  stripeAccountId: "acct_1",
  buyerStatusToken: "token-first",
  refusal: "transition_not_allowed" as const,
};
const SENT_AT = new Date(NOW - 60_000).toISOString();
const STRIPE_ROW = staffBill({
  provider: "stripe",
  currency: "GBP",
  stripe_account_id: "acct_1",
  metadata: { tab_settlement: true, settlement_method: "bill_to_phone", bill_sent_at: SENT_AT },
});
const stripeRowSentAt = (sentAt: string | null, extra: Row = {}): Row => ({
  ...STRIPE_ROW,
  ...extra,
  metadata: sentAt === null
    ? { tab_settlement: true, settlement_method: "bill_to_phone" }
    : { tab_settlement: true, settlement_method: "bill_to_phone", bill_sent_at: sentAt },
});

Deno.test("#4490 stripe first send: one create under the order's key, bound only while unbound", async () => {
  const db = fakeDb(STRIPE_ROW);
  const { deps, calls } = fakeDeps();
  const result = await sendVenueBillStripe(db.client, STRIPE_SEND, deps, quiet);
  assertEquals(result, {
    ok: true,
    provider: "stripe",
    resumed: false,
    paymentIntentId: "pi_1",
    clientSecret: "pi_1_secret",
    stripeAccountId: "acct_1",
    buyerStatusToken: "token-first",
    totalCents: 52_500,
    currency: "GBP",
  });
  assertEquals(calls.create.length, 1);
  assertEquals(calls.create[0].options, {
    idempotencyKey: venueBillIdempotencyKey(ORDER),
    stripeAccount: "acct_1",
  });
  assertEquals(venueBillIdempotencyKey(ORDER), `venue_order:${ORDER}`);
  assertEquals(db.writes[0].filters, [["eq", "id", ORDER], ["is", "stripe_payment_intent_id", null]]);
  assertEquals(db.state.row?.stripe_payment_intent_id, "pi_1");
});

for (
  const [label, error] of [
    ["an idempotency mismatch", { type: "StripeIdempotencyError", rawType: "idempotency_error" }],
    ["a key still in use by another send", { type: "StripeInvalidRequestError", code: "idempotency_key_in_use" }],
  ] as const
) {
  Deno.test(`#4490 stripe first send: ${label} answers bill_already_sent and never marks the bill failed`, async () => {
    const db = fakeDb(STRIPE_ROW);
    const { deps, calls } = fakeDeps({ createPaymentIntent: () => Promise.reject(error) });
    const result = await sendVenueBillStripe(db.client, STRIPE_SEND, deps, quiet);
    assertEquals(result, { ok: false, code: BILL_ALREADY_SENT });
    assertEquals(calls.markFailed.length, 0);
    assertEquals(db.state.row?.payment_status, "pending");
  });
}

Deno.test("#4490 stripe first send: any other create failure marks it failed (today's answer)", async () => {
  const db = fakeDb(STRIPE_ROW);
  const { deps, calls } = fakeDeps({
    createPaymentIntent: () => Promise.reject({ type: "StripeAPIError", statusCode: 500 }),
  });
  const result = await sendVenueBillStripe(db.client, STRIPE_SEND, deps, quiet);
  assertEquals(result, { ok: false, code: "internal_error" });
  assertEquals(calls.markFailed, [[ORDER, "stripe_payment_intent_create_failed:400"]]);
});

for (const status of ["requires_payment_method", "requires_confirmation", "requires_action"]) {
  Deno.test(`#4490 resume: a bound PaymentIntent in ${status} is handed back on the row's account`, async () => {
    const db = fakeDb({ ...STRIPE_ROW, stripe_payment_intent_id: "pi_live" });
    const { deps, calls } = fakeDeps({
      retrievePaymentIntent: (id, account) => {
        calls.retrieve.push([id, account]);
        return Promise.resolve({
          id,
          amount: 52_500,
          currency: "gbp",
          status,
          client_secret: "pi_live_secret",
          metadata: { mingla_venue_order_id: ORDER, mingla_brand_id: BRAND },
        });
      },
    });
    const result = await resumeVenueBill(db.client, ORDER, "tab_bill_not_sendable", deps, quiet);
    assertEquals(result, {
      ok: true,
      provider: "stripe",
      resumed: true,
      paymentIntentId: "pi_live",
      clientSecret: "pi_live_secret",
      stripeAccountId: "acct_1",
      buyerStatusToken: null,
      totalCents: 52_500,
      currency: "GBP",
    });
    assertEquals(calls.retrieve, [["pi_live", "acct_1"]]);
    assertEquals(calls.create.length, 0);
    assertEquals(db.writes.length, 0);
  });
}

for (
  const [label, intent] of [
    ["another amount", { amount: 1 }],
    ["another order", { metadata: { mingla_venue_order_id: "other", mingla_brand_id: BRAND } }],
    ["already processing", { status: "processing" }],
    ["already succeeded", { status: "succeeded" }],
    ["cancelled", { status: "canceled" }],
    ["no client secret", { client_secret: "" }],
  ] as const
) {
  Deno.test(`#4490 resume: a bound PaymentIntent with ${label} answers bill_already_sent, never a second`, async () => {
    const db = fakeDb({ ...STRIPE_ROW, stripe_payment_intent_id: "pi_live" });
    const { deps, calls } = fakeDeps({
      retrievePaymentIntent: (id) =>
        Promise.resolve({
          id,
          amount: 52_500,
          currency: "gbp",
          status: "requires_payment_method",
          client_secret: "s",
          metadata: { mingla_venue_order_id: ORDER, mingla_brand_id: BRAND },
          ...intent,
        }),
    });
    const result = await resumeVenueBill(db.client, ORDER, "tab_bill_not_sendable", deps, quiet);
    assertEquals(result, { ok: false, code: BILL_ALREADY_SENT });
    assertEquals(calls.create.length + calls.markFailed.length, 0);
  });
}

Deno.test("#4490 resume: a Stripe retrieve that throws is retryable, not final", async () => {
  const db = fakeDb({ ...STRIPE_ROW, stripe_payment_intent_id: "pi_live" });
  const { deps, calls } = fakeDeps({
    retrievePaymentIntent: () => Promise.reject(new Error("ECONNRESET")),
  });
  const result = await resumeVenueBill(db.client, ORDER, "tab_bill_not_sendable", deps, quiet);
  assertEquals(result, { ok: false, code: "internal_error" });
  assertEquals(calls.create.length + calls.markFailed.length, 0);
});

Deno.test("#4490 resume: no PaymentIntent bound, the row's own parameters reach the same key", async () => {
  // The first send's body, then a resume from the row that send wrote: the
  // parameters must be identical or Stripe refuses the key.
  const first = fakeDeps();
  await sendVenueBillStripe(fakeDb(STRIPE_ROW).client, STRIPE_SEND, first.deps, quiet);
  const db = fakeDb(STRIPE_ROW);
  const { deps, calls } = fakeDeps();
  const result = await resumeVenueBill(db.client, ORDER, "transition_not_allowed", deps, quiet);
  assert(result.ok && result.provider === "stripe");
  assertEquals(result.resumed, true);
  assertEquals(result.buyerStatusToken, null);
  assertEquals(calls.create.length, 1);
  assertEquals(calls.create[0].body, first.calls.create[0].body);
  assertEquals(calls.create[0].options, first.calls.create[0].options);
  assertEquals(db.state.row?.stripe_payment_intent_id, "pi_1");
  assertEquals(db.writes[0].filters, [["eq", "id", ORDER], ["is", "stripe_payment_intent_id", null]]);
});

for (
  const [label, sentAt] of [
    ["past the idempotency window", new Date(NOW - STRIPE_IDEMPOTENCY_SAFE_MS - 1).toISOString()],
    ["with no send time (sent before it was stored)", null],
  ] as const
) {
  Deno.test(`#4490 resume: no PaymentIntent bound ${label} is never re-created`, async () => {
    // updated_at is fresh: a later write must not restart the window.
    const db = fakeDb(stripeRowSentAt(sentAt, { updated_at: new Date(NOW).toISOString() }));
    const { deps, calls } = fakeDeps();
    const result = await resumeVenueBill(db.client, ORDER, "transition_not_allowed", deps, quiet);
    assertEquals(result, { ok: false, code: BILL_ALREADY_SENT });
    assertEquals(calls.create.length, 0);
  });
}

Deno.test("#4490 resume: just inside the window is re-created under the same key", async () => {
  const db = fakeDb(stripeRowSentAt(new Date(NOW - STRIPE_IDEMPOTENCY_SAFE_MS).toISOString()));
  const { deps, calls } = fakeDeps();
  const result = await resumeVenueBill(db.client, ORDER, "transition_not_allowed", deps, quiet);
  assert(result.ok);
  assertEquals(calls.create.length, 1);
});

for (
  const [label, error, code] of [
    ["an idempotency mismatch", { type: "StripeIdempotencyError" }, BILL_ALREADY_SENT],
    ["a key in use", { code: "idempotency_key_in_use" }, BILL_ALREADY_SENT],
    ["a network failure", new Error("ECONNRESET"), "internal_error"],
  ] as const
) {
  Deno.test(`#4490 resume: a re-create that meets ${label} answers ${code} and is never marked failed`, async () => {
    const db = fakeDb(STRIPE_ROW);
    const { deps, calls } = fakeDeps({ createPaymentIntent: () => Promise.reject(error) });
    const result = await resumeVenueBill(db.client, ORDER, "transition_not_allowed", deps, quiet);
    assertEquals(result, { ok: false, code });
    assertEquals(calls.markFailed.length, 0);
    assertEquals(db.state.row?.payment_status, "pending");
  });
}

Deno.test("#4490 resume: a re-created PaymentIntent that is not this bill's is not handed over", async () => {
  const db = fakeDb(STRIPE_ROW);
  const { deps } = fakeDeps({
    createPaymentIntent: () =>
      Promise.resolve({ id: "pi_x", amount: 1, client_secret: "s", metadata: { mingla_venue_order_id: ORDER } }),
  });
  const result = await resumeVenueBill(db.client, ORDER, "transition_not_allowed", deps, quiet);
  assertEquals(result, { ok: false, code: BILL_ALREADY_SENT });
  assertEquals(db.state.row?.stripe_payment_intent_id, null);
});

Deno.test("#4490 the PaymentIntent body: amount, lower-case currency, metadata, fee only when above zero", () => {
  const input = {
    orderId: ORDER,
    brandId: BRAND,
    totalCents: 52_500,
    currency: "GBP",
    buyerEmail: "amara@example.com",
    applicationFeeCents: 2_400,
    paymentMethodTypes: ["card", "link"],
  };
  assertEquals(venueBillPaymentIntentBody(input), {
    amount: 52_500,
    currency: "gbp",
    payment_method_types: ["card", "link"],
    metadata: {
      mingla_venue_order_id: ORDER,
      mingla_brand_id: BRAND,
      mingla_buyer_email: "amara@example.com",
    },
    application_fee_amount: 2_400,
  });
  assertEquals("application_fee_amount" in venueBillPaymentIntentBody({ ...input, applicationFeeCents: 0 }), false);
});

// ---------------------------------------------------------------------------
// The early read in billToPhone, and the staff copy.
// ---------------------------------------------------------------------------
for (
  const [label, row, expected] of [
    ["a bound Paystack reference", BOUND_PAYSTACK, true],
    ["a bound PaymentIntent", { ...STRIPE_ROW, stripe_payment_intent_id: "pi_1" }, true],
    ["a guest's Checkout Session", { ...STRIPE_ROW, stripe_checkout_session_id: "cs_1" }, true],
    ["on the rail with nothing bound", staffBill(), false],
    ["venue_collected", staffBill({ money_path: "venue_collected" }), false],
    ["paid", { ...BOUND_PAYSTACK, payment_status: "paid" }, false],
    ["missing", null, false],
  ] as const
) {
  Deno.test(`#4490 venueBillAlreadyOut: ${label} -> ${expected}`, async () => {
    assertEquals(await venueBillAlreadyOut(fakeDb(row as Row | null).client, ORDER), expected);
  });
}

Deno.test("#4490 venueBillAlreadyOut: a read failure or throw answers false (the reprice still guards)", async () => {
  assertEquals(
    await venueBillAlreadyOut(fakeDb(BOUND_PAYSTACK, { readError: { message: "x" } }).client, ORDER),
    false,
  );
  assertEquals(
    await venueBillAlreadyOut({ from: () => { throw new Error("x"); } }, ORDER),
    false,
  );
});

Deno.test("#4490 bill_already_sent: 409, staff-only, says use the link they have, nothing new charged", () => {
  assertEquals(venueOrderErrorStatus("bill_already_sent"), 409);
  const staff = venueOrderErrorCopy("bill_already_sent", "staff") ?? "";
  assert(staff.includes("already sent"));
  assert(staff.includes("charge the guest twice"));
  assert(staff.includes("If they have the payment link"), "never claims the guest has one");
  assert(staff.includes("Nothing new has been charged."));
  assertEquals(venueOrderErrorCopy("bill_already_sent", "guest"), null);
});

// ---------------------------------------------------------------------------
// Review fixes: a resume never fails a bill, and no unbound PaymentIntent is
// ever reported.
// ---------------------------------------------------------------------------
Deno.test("#4490 paystack: a resume whose initialize throws never fails the bill the first send is binding", async () => {
  // Pad A moved the bill onto the rail and is initializing; pad B resumes it.
  const db = fakeDb(staffBill());
  const { deps, calls } = fakeDeps({
    initializePaystack: () => Promise.reject(new Error("Paystack initialize failed (502)")),
  });
  const b = await sendVenueBillPaystack(db.client, { ...PAYSTACK_SEND, resumed: true }, deps, quiet);
  assertEquals(b, { ok: false, code: "internal_error" });
  assertEquals(db.state.row?.payment_status, "pending", "pad B never fails it");
  assertEquals(calls.markFailed.length, 0);
  // Pad A's bind still wins, and its link is the bill.
  const a = await sendVenueBillPaystack(db.client, PAYSTACK_SEND, fakeDeps().deps, quiet);
  assert(a.ok && a.provider === "paystack");
  assertEquals(a.authorizationUrl, URL_A);
  assertEquals(db.state.row?.paystack_reference, `mingla_vo_${ORDER}_r1`);
});

Deno.test("#4490 paystack: the same failure through resumeVenueBill (nothing bound) leaves the bill pending", async () => {
  const db = fakeDb(staffBill());
  const { deps } = fakeDeps({ initializePaystack: () => Promise.reject(new Error("timeout")) });
  const result = await resumeVenueBill(db.client, ORDER, "tab_bill_not_sendable", deps, quiet);
  assertEquals(result, { ok: false, code: "internal_error" });
  assertEquals(db.state.row?.payment_status, "pending");
});

Deno.test("#4490 stripe: a PaymentIntent the row could not bind is never reported to the pad", async () => {
  const first = fakeDb(STRIPE_ROW, { intentBindError: { code: "40001", message: "x" } });
  const { deps, calls } = fakeDeps();
  assertEquals(
    await sendVenueBillStripe(first.client, STRIPE_SEND, deps, quiet),
    { ok: false, code: "internal_error" },
  );
  assertEquals(calls.markFailed.length, 0, "the PaymentIntent exists; a retry binds it");
  const again = fakeDb(STRIPE_ROW, { intentBindError: { code: "40001", message: "x" } });
  assertEquals(
    await resumeVenueBill(again.client, ORDER, "transition_not_allowed", fakeDeps().deps, quiet),
    { ok: false, code: "internal_error" },
  );
});

Deno.test("#4490 stripe: a first send whose bind finds one already bound hands that one back", async () => {
  // Another send bound pi_live between this create and its bind.
  const db = fakeDb(STRIPE_ROW);
  const { deps } = fakeDeps({
    createPaymentIntent: (body) => {
      db.state.row!.stripe_payment_intent_id = "pi_live";
      return Promise.resolve({ id: "pi_live", amount: body.amount, client_secret: "s", metadata: body.metadata });
    },
  });
  const result = await sendVenueBillStripe(db.client, STRIPE_SEND, deps, quiet);
  assert(result.ok && result.provider === "stripe");
  assertEquals(result.resumed, true);
  assertEquals(result.paymentIntentId, "pi_live");
});

// ---------------------------------------------------------------------------
// Tester review: the dispatch billToPhone uses, the re-create checks, and the
// bind's own input checks.
// ---------------------------------------------------------------------------
const DISPATCH = {
  orderId: ORDER,
  brandId: BRAND,
  // This request's fresh price differs from the bill that is out.
  totalCents: 99_999,
  currency: "NGN",
  buyerEmail: "someone.else@example.com",
  applicationFeeCents: 7_777,
  stripeAccountId: null,
  buyerStatusToken: "token-request",
  refusal: "tab_bill_not_sendable" as const,
};

Deno.test("#4490 sendVenueBill: resume sends from the row's own money, never this request's", async () => {
  const db = fakeDb(staffBill());
  const { deps, calls } = fakeDeps();
  const result = await sendVenueBill(db.client, { ...DISPATCH, resume: true, provider: "paystack" }, deps, quiet);
  assert(result.ok && result.provider === "paystack");
  assertEquals(result.resumed, true);
  assertEquals(result.totalCents, 52_500);
  assertEquals(calls.init[0].totalCents, 52_500);
  assertEquals(calls.init[0].buyerEmail, "amara@example.com");
  assertEquals(calls.init[0].applicationFeeCents, 2_400);
  assert(calls.init[0].buyerStatusToken !== "token-request");
});

Deno.test("#4490 sendVenueBill: resume of a bound bill hands it back with no provider call", async () => {
  const db = fakeDb(BOUND_PAYSTACK);
  const { deps, calls } = fakeDeps();
  const result = await sendVenueBill(db.client, { ...DISPATCH, resume: true, provider: "paystack" }, deps, quiet);
  assert(result.ok && result.provider === "paystack");
  assertEquals(result.authorizationUrl, URL_B);
  assertEquals(calls.init.length, 0);
});

Deno.test("#4490 sendVenueBill: a first send uses this request's money on each rail", async () => {
  const paystack = fakeDb(staffBill());
  const p = fakeDeps();
  const pr = await sendVenueBill(paystack.client, { ...DISPATCH, resume: false, provider: "paystack" }, p.deps, quiet);
  assert(pr.ok && pr.provider === "paystack" && pr.resumed === false);
  assertEquals(p.calls.init[0].totalCents, 99_999);
  assertEquals(pr.buyerStatusToken, "token-request");

  const stripe = fakeDb(STRIPE_ROW);
  const s = fakeDeps();
  const sr = await sendVenueBill(stripe.client, {
    ...DISPATCH,
    resume: false,
    provider: "stripe",
    currency: "GBP",
    stripeAccountId: "acct_1",
  }, s.deps, quiet);
  assert(sr.ok && sr.provider === "stripe");
  assertEquals(s.calls.create[0].body.amount, 99_999);
  assertEquals(s.calls.create[0].body.application_fee_amount, 7_777);
  // A Stripe first send with no account never calls Stripe.
  const none = fakeDeps();
  assertEquals(
    await sendVenueBill(fakeDb(STRIPE_ROW).client, { ...DISPATCH, resume: false, provider: "stripe" }, none.deps, quiet),
    { ok: false, code: "internal_error" },
  );
  assertEquals(none.calls.create.length, 0);
});

Deno.test("#4490 sendVenueBill: the first Stripe body equals the body a resume builds from the row it wrote", async () => {
  // The row the reprice writes holds the same money the first send priced.
  const priced = { ...DISPATCH, totalCents: 52_500, currency: "GBP", buyerEmail: "amara@example.com", applicationFeeCents: 2_400, stripeAccountId: "acct_1" };
  const first = fakeDeps();
  await sendVenueBill(fakeDb(STRIPE_ROW).client, { ...priced, resume: false, provider: "stripe" }, first.deps, quiet);
  const again = fakeDeps();
  await sendVenueBill(fakeDb(STRIPE_ROW).client, { ...priced, resume: true, provider: "stripe" }, again.deps, quiet);
  assertEquals(again.calls.create[0].body, first.calls.create[0].body);
  assertEquals(again.calls.create[0].options, first.calls.create[0].options);
});

for (
  const [label, intent] of [
    ["another order's metadata", { metadata: { mingla_venue_order_id: "other" } }],
    ["no metadata", { metadata: undefined }],
    ["an empty client secret", { client_secret: "" }],
  ] as const
) {
  Deno.test(`#4490 resume: a re-created PaymentIntent with ${label} is refused and not bound`, async () => {
    const db = fakeDb(STRIPE_ROW);
    const { deps } = fakeDeps({
      createPaymentIntent: (body) =>
        Promise.resolve({ id: "pi_x", amount: body.amount, client_secret: "s", metadata: body.metadata, ...intent }),
    });
    const result = await resumeVenueBill(db.client, ORDER, "transition_not_allowed", deps, quiet);
    assertEquals(result, { ok: false, code: BILL_ALREADY_SENT });
    assertEquals(db.state.row?.stripe_payment_intent_id, null);
  });
}

for (
  const [label, input] of [
    ["a link off Paystack", { authorizationUrl: "https://evil.example/pay" }],
    ["another order's reference", { reference: "mingla_vo_other_1" }],
    ["a token hash that is not sha256 hex", { tokenHash: "not-a-hash" }],
  ] as const
) {
  Deno.test(`#4490 bind: ${label} binds nothing, through the function or the fallback`, async () => {
    for (const bind of [undefined, { error: { code: "PGRST202", message: "" } }]) {
      const db = fakeDb(staffBill(), bind === undefined ? {} : { bind });
      const outcome = await bindVenueBillPaystack(db.client, {
        orderId: ORDER,
        reference: `mingla_vo_${ORDER}_1`,
        tokenHash: fakeHash("t"),
        authorizationUrl: URL_A,
        ...input,
      }, quiet);
      assertEquals(outcome, "error");
      assertEquals(db.rpcCalls.length + db.writes.length, 0);
    }
  });
}

Deno.test("#4490 bind: a 42883 for another function is an error, never the fallback", async () => {
  const db = fakeDb(staffBill(), {
    bind: { error: { code: "42883", message: "function public.some_inner_helper(uuid) does not exist" } },
  });
  const outcome = await bindVenueBillPaystack(db.client, {
    orderId: ORDER,
    reference: `mingla_vo_${ORDER}_1`,
    tokenHash: fakeHash("t"),
    authorizationUrl: URL_A,
  }, quiet);
  assertEquals(outcome, "error");
  assertEquals(db.writes.length, 0);
});
