// A buyer paid with Link: Stripe's charge id is `py_…`, not `ch_…`. The
// paid-identity check refused it, the sweep failed every 15 minutes, and the
// buyer had no ticket and no refund, with nobody told.
//
// This suite drives the REAL sweep handler over a fake database and a fake
// Stripe that answer exactly as production did, and proves:
//   1. the `py_…` charge id reaches the identity check unchanged, and when the
//      check succeeds the sale finalizes and nobody is alerted;
//   2. when a paid session cannot be finalized, a person is alerted once per
//      run, with the session and payment reference;
//   3. the shared charge-id rule accepts both Stripe shapes and nothing else,
//      and the payout sweep routes a `py_…` reference as a Stripe charge.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { createReconcileStuckCheckoutsHandler } from "../index.ts";
import {
  hasStripeChargePrefix,
  isStripeChargeId,
} from "../../_shared/stripeChargeId.ts";
import { paidCheckoutUnfinishedAlertKey } from "../../_shared/paidCheckoutUnfinishedAlert.ts";
import type { PaidCheckoutUnfinished } from "../../_shared/paidCheckoutUnfinishedAlert.ts";

type Result = { data: unknown; error: { message: string } | null };

const SESSION = {
  id: "00000000-0000-4000-8000-0000000000a1",
  status: "awaiting_web_redirect",
  expires_at: "2026-12-16T21:40:33.941Z",
  order_id: null,
  stripe_payment_intent_id: "pi_TestLinkPayment01",
  stripe_checkout_session_id: "cs_live_TestLinkCheckout01",
  stripe_account_id: "acct_TestConnected01",
  brand_id: "00000000-0000-4000-8000-0000000000b1",
  buyer_email: "buyer@example.com",
};

// The in-flight batch read returns the stuck session; every other table read
// (evidence holds, waitlist, persist writes) is empty.
function fakeClient(rpc: (fn: string, args: Record<string, unknown>) => Result) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const from = () => {
    let inFlightBatch = false;
    const chain: Record<string, unknown> = {};
    for (
      const m of ["select", "lt", "eq", "is", "order", "limit", "update", "not", "gt", "lte", "gte"]
    ) chain[m] = () => chain;
    chain.in = (col: string, values: string[]) => {
      if (col === "status" && values.includes("awaiting_web_redirect")) inFlightBatch = true;
      return chain;
    };
    chain.then = (resolve: (v: Result) => unknown) =>
      resolve({ data: inFlightBatch ? [SESSION] : [], error: null });
    chain.maybeSingle = () => Promise.resolve({ data: null, error: null });
    return chain;
  };
  return {
    calls,
    from,
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return Promise.resolve(rpc(fn, args));
    },
  };
}

// Exactly what Stripe returned for the live session: Checkout complete,
// PaymentIntent succeeded, latest_charge a `py_…` Charge (paid with Link).
const fakeStripe = {
  checkout: {
    sessions: {
      retrieve: () =>
        Promise.resolve({
          id: SESSION.stripe_checkout_session_id,
          status: "complete",
          payment_status: "paid",
          payment_intent: SESSION.stripe_payment_intent_id,
        }),
    },
  },
  paymentIntents: {
    retrieve: () =>
      Promise.resolve({
        id: SESSION.stripe_payment_intent_id,
        status: "succeeded",
        amount: 1500,
        amount_received: 1500,
        currency: "usd",
        payment_method_types: ["card", "klarna", "link", "cashapp"],
        latest_charge: "py_TestLinkCharge01",
      }),
  },
};

async function run(rpc: (fn: string) => Result) {
  const client = fakeClient((fn) => rpc(fn));
  const alerts: PaidCheckoutUnfinished[][] = [];
  const handler = createReconcileStuckCheckoutsHandler({
    serviceClient: () => client as never,
    stripeClient: () => fakeStripe as never,
    qrTokenPepper: () => "pepper",
    paystackVerifier: () => Promise.reject(new Error("no network in tests")),
    notifyOrder: () => Promise.resolve(true),
    alertPaidUnfinished: (rows) => {
      alerts.push(rows);
      return Promise.resolve(rows.length);
    },
  });
  const auth = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const res = await handler(
    new Request("http://x", {
      method: "POST",
      headers: { authorization: `Bearer ${auth}` },
    }),
  );
  return {
    client,
    alerts,
    status: res.status,
    body: await res.json() as Record<string, unknown>,
  };
}

Deno.test("py charge: a Link payment reaches the identity check as py_ and finalizes with no alert", async () => {
  const { client, alerts, body, status } = await run((fn) => {
    if (fn === "issue_2079_verify_ticket_paid_identity") {
      return { data: { outcome: "verified" }, error: null };
    }
    if (fn === "biz_ticket_checkout_finalize") {
      return { data: { outcome: "finalized", orderId: "order-1" }, error: null };
    }
    return { data: [], error: null };
  });
  assertEquals(status, 200);
  const verify = client.calls.find((c) => c.fn === "issue_2079_verify_ticket_paid_identity");
  assertEquals(verify?.args.p_stripe_charge_id, "py_TestLinkCharge01");
  const finalize = client.calls.find((c) => c.fn === "biz_ticket_checkout_finalize");
  assertEquals(finalize?.args.p_stripe_charge_id, "py_TestLinkCharge01");
  assertEquals(body.reconciled, 1);
  assertEquals(alerts, []);
  assertEquals("paidUnfinished" in body, false);
});

Deno.test("py charge: a paid session the identity check cannot pass alerts a person (the 16 Dec failure)", async () => {
  const { alerts, body, status } = await run((fn) =>
    fn === "issue_2079_verify_ticket_paid_identity"
      ? { data: null, error: { message: "invalid_stripe_evidence" } }
      : { data: [], error: null }
  );
  assertEquals(status, 200);
  assertEquals(body.errors, 1);
  assertEquals(body.paidUnfinished, 1);
  assertEquals(alerts.length, 1);
  assertEquals(alerts[0], [{
    sessionId: SESSION.id,
    provider: "stripe",
    reference: SESSION.stripe_payment_intent_id,
    outcome: "paid_identity_capture_failed",
  }]);
});

Deno.test("py charge: an identity hold (paid, refund pending review) also alerts", async () => {
  const { alerts } = await run((fn) =>
    fn === "issue_2079_verify_ticket_paid_identity"
      ? { data: { outcome: "attention", refundId: "r-1" }, error: null }
      : { data: [], error: null }
  );
  assertEquals(alerts.length, 1);
  assertEquals(alerts[0][0].outcome, "paid_identity_attention");
});

Deno.test("py charge: an alert that throws never fails the sweep", async () => {
  const client = fakeClient((fn) =>
    fn === "issue_2079_verify_ticket_paid_identity"
      ? { data: null, error: { message: "boom" } }
      : { data: [], error: null }
  );
  const handler = createReconcileStuckCheckoutsHandler({
    serviceClient: () => client as never,
    stripeClient: () => fakeStripe as never,
    qrTokenPepper: () => "pepper",
    paystackVerifier: () => Promise.reject(new Error("no network in tests")),
    notifyOrder: () => Promise.resolve(true),
    alertPaidUnfinished: () => Promise.reject(new Error("resend down")),
  });
  const auth = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const res = await handler(
    new Request("http://x", { method: "POST", headers: { authorization: `Bearer ${auth}` } }),
  );
  assertEquals(res.status, 200);
  assertEquals((await res.json()).paidUnfinished, 1);
});

Deno.test("py charge: the alert repeats at most once a day per session", () => {
  const a = paidCheckoutUnfinishedAlertKey("s-1", "2026-12-20T20:45:00.000Z");
  const b = paidCheckoutUnfinishedAlertKey("s-1", "2026-12-20T23:59:00.000Z");
  const c = paidCheckoutUnfinishedAlertKey("s-1", "2026-12-21T00:00:00.000Z");
  assertEquals(a, b);
  assert(a !== c);
});

Deno.test("py charge: the charge-id rule accepts ch_ and py_ only", () => {
  assert(isStripeChargeId("ch_3UnPicIfGCcFkA7k0abc"));
  assert(isStripeChargeId("py_3UnPicIfGCcFkA7k0L8laJqg"));
  for (const bad of ["pi_123", "cs_live_x", "ch_", "py_", "py_abc-def", "", null, undefined, 42]) {
    assertEquals(isStripeChargeId(bad), false, String(bad));
  }
});

Deno.test("py charge: no ch_-only charge check is left in the money paths", async () => {
  for (
    const [rel, helper] of [
      ["../../_shared/sourceRefundControlPlane.ts", "isStripeChargeId("],
      ["../../payout-release-sweep/index.ts", "hasStripeChargePrefix("],
    ]
  ) {
    const src = await Deno.readTextFile(new URL(rel, import.meta.url));
    assertEquals(/startsWith\("ch_"\)/.test(src), false, rel);
    assert(src.includes(helper), rel);
  }
  assert(hasStripeChargePrefix("py_live_clear_date"));
  assert(hasStripeChargePrefix("ch_live_clear_date"));
  assertEquals(hasStripeChargePrefix("pi_123"), false);
});
