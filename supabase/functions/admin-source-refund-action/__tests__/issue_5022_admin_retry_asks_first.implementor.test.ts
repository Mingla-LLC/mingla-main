// #5022: Admin's Retry on a venue order's failed card refund asks the provider first.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { PAYSTACK_MIN_REFUND_SUBUNITS } from "../../_shared/paystackRefunds.ts";
import { createAdminSourceRefundActionHandler } from "../index.ts";

const REFUND = "50220000-0000-4000-8000-0000000000d2";
const ORDER = "50220000-0000-4000-8000-0000000000d1";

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

async function retry(sourceType: string, providerStatus = 200, refused = "", action = "retry_terminal") {
  const sent: [string, Record<string, unknown>][] = [];
  const row = { id: REFUND, source_type: sourceType, source_id: ORDER, buyer_state: "failed_terminal", active_buyer_attempt_no: 1, provider: "stripe", currency: "USD", provider_payment_reference: "pi_1", provider_account_reference: "acct_1" };
  const read = { select: () => read, eq: () => read, maybeSingle: () => Promise.resolve({ data: row, error: null }), order: () => Promise.resolve({ data: [row], error: null }) } as Record<string, unknown>;
  const handler = createAdminSourceRefundActionHandler(() =>
    Promise.resolve({
      userId: "50220000-0000-4000-8000-0000000000e1",
      userEmail: "helper@example.test",
      isActiveAdmin: true,
      service: { from: () => read, rpc: () => Promise.resolve({ data: null, error: null }) },
      rpc: (name: string, args: Record<string, unknown>) => (sent.push([name, args]), Promise.resolve(refused ? { data: null, error: { message: refused } } : { data: { id: REFUND, buyer_state: "queued" }, error: null })),
    })
  );
  const real = globalThis.fetch;
  const restore = onlyEnv({ MINGLA_STRIPE_MODE: "test", STRIPE_RAK_TICKET_REFUND_TEST: "rk_test_stand_in" });
  globalThis.fetch = (() => Promise.resolve(new Response(JSON.stringify(providerStatus === 200 ? { has_more: false, data: [{ id: "re_dash", amount: 700, status: "succeeded", metadata: {} }] } : { error: { type: "invalid_request_error", message: "no" } }), { status: providerStatus, headers: { "content-type": "application/json" } }))) as typeof fetch;
  try {
    const res = await handler(new Request("http://x", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer x" }, body: JSON.stringify({ refundId: REFUND, action, reason: "Guest wrote in" }) }));
    const said = await res.json();
    return { ok: res.ok, sent, error: said.error };
  } finally {
    globalThis.fetch = real;
    restore();
  }
}

Deno.test("#5022 a venue order's refund is sent again with the provider's answer, never without it", async () => {
  const done = await retry("venue_menu_order");
  assertEquals([done.ok, done.sent.map(([name]) => name)], [true, ["issue_5022_admin_refund_retry"]]);
  assertEquals((done.sent[0][1].p_provider as { id: string }[]).map((x) => x.id), ["re_dash"]);
  assertEquals(done.sent[0][1].p_card_min, PAYSTACK_MIN_REFUND_SUBUNITS);
  const blind = await retry("venue_menu_order", 400);
  assertEquals([blind.ok, blind.sent], [false, []]);
  // Refusals that asking again cannot help keep their reason.
  for (const [why, error] of [["paystack_refund_below_minimum", "paystack_refund_below_minimum"], ["card_refunds_closed", "card_refunds_closed"], ["retry_not_allowed", "action_failed"]]) {
    assertEquals((await retry("venue_menu_order", 200, why)).error, error);
  }
});

Deno.test("#5022 other refunds are retried as before", async () => {
  const done = await retry("ticket_checkout_session", 400);
  assertEquals([done.ok, done.sent.map(([name]) => name)], [true, ["admin_request_source_refund_action"]]);
});

Deno.test("#5022 (I-5022-FEE-REVIEW-IS-NOT-THE-GUESTS) Mingla's fee is settled by an action of its own, and one that is still open says so", async () => {
  const done = await retry("venue_menu_order", 400, "", "settle_fee");
  assertEquals([done.ok, done.sent.map(([name, args]) => [name, args.p_action])], [true, [["admin_request_source_refund_action", "settle_fee"]]]);
  const first = await retry("venue_menu_order", 200, "fee_question_open", "resolve_ops");
  assertEquals([first.ok, first.error, first.sent.length], [false, "fee_question_open", 1]);
});
