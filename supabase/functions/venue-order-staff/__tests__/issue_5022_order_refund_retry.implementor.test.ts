// #5022: "Try again" on an order whose card refund did not go through.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { PAYSTACK_MIN_REFUND_SUBUNITS } from "../../_shared/paystackRefunds.ts";
import { refundRetry } from "../refundRetry.ts";

const ORDER = "50220000-0000-4000-8000-0000000000d1";
const VENUE = "50220000-0000-4000-8000-0000000000a1";
const WHO = "50220000-0000-4000-8000-0000000000e1";
const REQUEST = "50220000-0000-4000-8000-0000000000f1";
const AMOUNTS = { p_minor: 1200, p_card_min: PAYSTACK_MIN_REFUND_SUBUNITS };
const respond = (body: Record<string, unknown>, status = 200) => new Response(JSON.stringify(body), { status });

async function ask(body: Record<string, unknown>, over: { device?: boolean; message?: string; busy?: number; changed?: number; closed?: boolean; payment?: Record<string, unknown> } = {}) {
  const sent: unknown[] = [];
  const row = { select: () => row, eq: () => row, order: () => Promise.resolve({ data: over.payment ? [over.payment] : [], error: null }), maybeSingle: () => Promise.resolve({ data: { id: ORDER, venue_id: VENUE }, error: null }) } as Record<string, unknown>;
  let busy = over.busy ?? 0;
  const client = {
    from: () => row,
    rpc: (name: string, args: unknown) => {
      if (name === "issue_4490_pin_gate") return Promise.resolve({ data: over.device === true, error: null });
      sent.push([name, args]);
      if (busy-- > 0) return Promise.resolve({ data: null, error: { code: "40P01", message: "deadlock detected" } });
      return Promise.resolve(over.message ? { data: null, error: { message: over.message } } : { data: { orderId: ORDER, refundFailedMinor: over.changed ?? 0, ...(over.closed ? { cardClosed: true } : over.changed === undefined ? { replayed: false } : { changed: true }) }, error: null });
    },
  };
  const res = await refundRetry(client, { userId: WHO, jwt: "", body }, respond, (message) => respond({ error: message }, 409));
  return { status: res.status, body: await res.json(), sent };
}

/** Exactly these settings, whatever another file of the same run left behind; the answer puts everything back. */
function onlyEnv(env: Record<string, string>): () => void {
  const before = Deno.env.toObject();
  const put = (all: Record<string, string>) => {
    for (const k of Object.keys(Deno.env.toObject())) if (!(k in all)) Deno.env.delete(k);
    for (const [k, v] of Object.entries(all)) Deno.env.set(k, v);
  };
  put(env);
  return () => put(before);
}

Deno.test("#5022 trying again asks the database once, as the person who pressed", async () => {
  const done = await ask({ orderId: ORDER, amountMinor: 1200, clientRequestId: REQUEST });
  assertEquals([done.status, done.body], [200, { kind: "refund_retried", orderId: ORDER, refundFailedMinor: 0, replayed: false }]);
  assertEquals(done.sent, [["issue_5022_order_refund_retry", { p_order_id: ORDER, p_actor: WHO, p_client_request_id: REQUEST, p_provider: [], ...AMOUNTS }]]);
  const sorted = await ask({ orderId: ORDER, amountMinor: 1200, clientRequestId: REQUEST }, { message: "order_refund_not_failed" });
  assertEquals([sorted.status, sorted.body.error], [409, "order_refund_not_failed"]);
});

Deno.test("#5022 a card that takes no more money back is refused, though the app asked with the right amount", async () => {
  const no = await ask({ orderId: ORDER, amountMinor: 1200, clientRequestId: REQUEST }, { closed: true, changed: 1200 });
  assertEquals([no.status, no.body.error], [409, "order_refund_card_closed"]);
});

Deno.test("#5022 with no request name, or no PIN on a Till device, nothing is sent", async () => {
  for (const [body, status] of [[{ orderId: "x", clientRequestId: REQUEST }, 404], [{ orderId: ORDER, amountMinor: 1200 }, 400], [{ orderId: ORDER, clientRequestId: REQUEST }, 400]] as const) {
    const no = await ask(body);
    assertEquals([no.status, no.sent.length], [status, 0]);
  }
  const device = await ask({ orderId: ORDER, amountMinor: 1200, clientRequestId: REQUEST }, { device: true });
  assertEquals([device.status, device.body.error, device.sent.length], [401, "pin_session_required", 0]);
});

Deno.test("#5022 a tap that lost a race for the same rows is tried again, and never answers a crash", async () => {
  const won = await ask({ orderId: ORDER, amountMinor: 1200, clientRequestId: REQUEST }, { busy: 1 });
  assertEquals([won.status, won.sent.length], [200, 2]);
  const lost = await ask({ orderId: ORDER, amountMinor: 1200, clientRequestId: REQUEST }, { busy: 99 });
  assertEquals([lost.status, lost.body.error, lost.sent.length], [503, "internal_error", 4]);
});

Deno.test("#5022 the provider is asked first: the database gets every refund it holds, and without an answer nothing is sent", async () => {
  const payment = { id: "ours", provider: "stripe", currency: "USD", provider_payment_reference: "pi_1", provider_account_reference: "acct_1", buyer_state: "failed_terminal", active_buyer_attempt_no: 1 };
  const real = globalThis.fetch;
  const restore = onlyEnv({ MINGLA_STRIPE_MODE: "test", STRIPE_RAK_TICKET_REFUND_TEST: "rk_test_stand_in" });
  let ours = "failed";
  let more = false;
  let status = 200;
  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(JSON.stringify(status === 200 ? { has_more: more, data: [
        { id: "re_dash", amount: 1000, status: "succeeded", created: 1790000000, metadata: {} },
        { id: "re_ours", amount: 6011, status: ours, created: 1790000001, metadata: { source_refund_id: "ours", attempt_no: "1" } },
      ] } : {}), { status, headers: { "content-type": "application/json" } }),
    )) as typeof fetch;
  const names = (sent: unknown[]) => sent.map((x) => (x as unknown[])[0]);
  try {
    const done = await ask({ orderId: ORDER, amountMinor: 1200, clientRequestId: REQUEST }, { payment });
    assertEquals(done.sent, [["issue_5022_order_refund_retry", { p_order_id: ORDER, p_actor: WHO, p_client_request_id: REQUEST, p_provider: [
      { id: "re_dash", amount: 1000, state: "processed", attemptNo: null, operationId: null, madeAt: "2026-09-21T14:13:20.000Z" },
      { id: "re_ours", amount: 6011, state: "failed_terminal", attemptNo: 1, operationId: "ours", madeAt: "2026-09-21T14:13:21.000Z" },
    ], ...AMOUNTS }]]);
    // It failed here and still pays there: that is recorded before the database decides.
    ours = "succeeded";
    assertEquals(names((await ask({ orderId: ORDER, amountMinor: 1200, clientRequestId: REQUEST }, { payment })).sent), ["record_source_refund_provider_event", "issue_5022_order_refund_retry"]);
    ours = "failed";
    // Not all of them, or no answer: nothing is written and nothing is sent.
    more = true;
    const part = await ask({ orderId: ORDER, amountMinor: 1200, clientRequestId: REQUEST }, { payment });
    more = false;
    status = 400;
    const blind = await ask({ orderId: ORDER, amountMinor: 1200, clientRequestId: REQUEST }, { payment });
    assertEquals([part.status, part.body.error, part.sent, blind.status, blind.body.error, blind.sent], [503, "internal_error", [], 503, "internal_error", []]);
  } finally {
    globalThis.fetch = real;
    restore();
  }
});

Deno.test("#5022 when something else is owed than staff saw, nothing is said to be sent", async () => {
  const body = { orderId: ORDER, amountMinor: 1200, clientRequestId: REQUEST };
  const less = await ask(body, { changed: 500 });
  assertEquals([less.status, less.body], [409, { error: "order_refund_amount_changed", message: "The amount to give back has changed. We've refreshed it." }]);
  const none = await ask(body, { changed: 0 });
  assertEquals([none.status, none.body.error], [409, "order_refund_not_failed"]);
});
