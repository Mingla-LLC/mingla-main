// #5022: "Try again" on an order whose card refund did not go through.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { refundRetry } from "../refundRetry.ts";

const ORDER = "50220000-0000-4000-8000-0000000000d1";
const VENUE = "50220000-0000-4000-8000-0000000000a1";
const WHO = "50220000-0000-4000-8000-0000000000e1";
const REQUEST = "50220000-0000-4000-8000-0000000000f1";
const respond = (body: Record<string, unknown>, status = 200) => new Response(JSON.stringify(body), { status });

async function ask(body: Record<string, unknown>, over: { device?: boolean; message?: string; payment?: Record<string, unknown> } = {}) {
  const sent: unknown[] = [];
  const row = { select: () => row, eq: () => row, limit: () => Promise.resolve({ data: over.payment ? [over.payment] : [], error: null }), maybeSingle: () => Promise.resolve({ data: { id: ORDER, venue_id: VENUE }, error: null }) } as Record<string, unknown>;
  const client = {
    from: () => row,
    rpc: (name: string, args: unknown) => {
      if (name === "issue_4490_pin_gate") return Promise.resolve({ data: over.device === true, error: null });
      sent.push([name, args]);
      return Promise.resolve(over.message ? { data: null, error: { message: over.message } } : { data: { orderId: ORDER, refundFailedMinor: 0, replayed: false }, error: null });
    },
  };
  const res = await refundRetry(client, { userId: WHO, jwt: "", body }, respond, (message) => respond({ error: message }, 409));
  return { status: res.status, body: await res.json(), sent };
}

Deno.test("#5022 trying again asks the database once, as the person who pressed", async () => {
  const done = await ask({ orderId: ORDER, clientRequestId: REQUEST });
  assertEquals([done.status, done.body], [200, { kind: "refund_retried", orderId: ORDER, refundFailedMinor: 0, replayed: false }]);
  assertEquals(done.sent, [["issue_5022_order_refund_retry", { p_order_id: ORDER, p_actor: WHO, p_client_request_id: REQUEST }]]);
  const sorted = await ask({ orderId: ORDER, clientRequestId: REQUEST }, { message: "order_refund_not_failed" });
  assertEquals([sorted.status, sorted.body.error], [409, "order_refund_not_failed"]);
});

Deno.test("#5022 with no request name, or no PIN on a Till device, nothing is sent", async () => {
  for (const [body, status] of [[{ orderId: "x", clientRequestId: REQUEST }, 404], [{ orderId: ORDER }, 400]] as const) {
    const no = await ask(body);
    assertEquals([no.status, no.sent.length], [status, 0]);
  }
  const device = await ask({ orderId: ORDER, clientRequestId: REQUEST }, { device: true });
  assertEquals([device.status, device.body.error, device.sent.length], [401, "pin_session_required", 0]);
});

Deno.test("#5022 before the money is sent, what was given back in the dashboard is counted", async () => {
  const payment = { id: "ours", provider: "stripe", currency: "USD", provider_payment_reference: "pi_1", provider_account_reference: "acct_1" };
  const real = globalThis.fetch;
  const env = { MINGLA_STRIPE_MODE: "test", STRIPE_RAK_TICKET_REFUND_TEST: "rk_test_stand_in" };
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  let answer = () => new Response(JSON.stringify({ has_more: false, data: [
    { id: "re_dash", amount: 1000, status: "succeeded", metadata: {} },
    { id: "re_ours", amount: 6011, status: "failed", metadata: { source_refund_id: "ours" } },
  ] }), { headers: { "content-type": "application/json" } });
  globalThis.fetch = (() => Promise.resolve(answer())) as typeof fetch;
  try {
    const done = await ask({ orderId: ORDER, clientRequestId: REQUEST }, { payment });
    assertEquals(done.sent[0], ["issue_5022_order_outside_refund", { p_provider: "stripe", p_payment_reference: "pi_1", p_account: "acct_1", p_provider_refund_id: "re_dash", p_amount_minor: 1000, p_currency: "USD", p_failed: false }]);
    assertEquals((done.sent[1] as unknown[])[0], "issue_5022_order_refund_retry");
    assertEquals(done.sent.length, 2);
    // Stripe cannot be read: what we know decides.
    answer = () => new Response("{}", { status: 400, headers: { "content-type": "application/json" } });
    const blind = await ask({ orderId: ORDER, clientRequestId: REQUEST }, { payment });
    assertEquals([blind.status, blind.sent.length], [200, 1]);
  } finally {
    globalThis.fetch = real;
    for (const k of Object.keys(env)) Deno.env.delete(k);
  }
});
