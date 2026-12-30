// #5022 — venue-till: sort out a card refund that did not go through. The edge
// checks who asks and whether the card refund could still pay; the server
// decides (proved in issue_5022_till_refund_truth.implementor.pg17.test.sql).
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { PAYSTACK_MIN_REFUND_SUBUNITS } from "../_shared/paystackRefunds.ts";
import { RefundRetryUnavailable } from "../_shared/sourceRefundReads.ts";
import { createVenueTillHandler, type TillClient } from "./index.ts";

const VENUE = "00000000-4490-4000-8000-0000000009d1";
const SALE = "00000000-4490-4000-8000-0000000009c1";
const PAYMENT = "00000000-4490-4000-8000-0000000009e1";
const REQ = "00000000-4490-4000-8000-0000000009e2";
const STAFF = "00000000-4490-4000-8000-0000000009f1";
const MEMBER = "00000000-4490-4000-8000-0000000009f2";
const MANAGER = "00000000-4490-4000-8000-0000000009f3";
// Made at runtime so no fixed secret lives in the repo.
const TOKEN = Array.from(crypto.getRandomValues(new Uint8Array(32))).map((b) => b.toString(16).padStart(2, "0")).join("");
const PIN = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 800000));

type Row = Record<string, unknown>;
type World = { device?: boolean; rights?: boolean; venue?: string; card?: "stopped" | "alive" | "unknown"; refused?: string; down?: boolean; changed?: number; closed?: boolean; canGet?: Row | null };

function till(w: World = {}) {
  const calls: Array<{ name: string; params: Row }> = [];
  const asked: string[] = [];
  const rows: Record<string, Row> = {
    venue_till_payments: { id: PAYMENT, venue_till_sales: { venue_id: w.venue ?? VENUE } },
    venue_till_sales: { id: SALE, venue_id: VENUE, brand_id: SALE, session_id: "s", qr_spot_id: null, currency: "USD", state: "paid", version: 3, check_label: null },
  };
  const client: TillClient = {
    auth: { getUser: () => Promise.resolve({ data: { user: { id: STAFF } }, error: null }) },
    from: (table: string) => {
      const b: Record<string, unknown> = {
        select: () => b,
        eq: () => b,
        maybeSingle: () => Promise.resolve({ data: rows[table] ?? null, error: null }),
      };
      return b;
    },
    rpc: (name: string, params: Row) => {
      const done = (data: unknown) => Promise.resolve({ data, error: null });
      if (name === "issue_4490_pin_gate") return done(w.device === true);
      if (name === "issue_4490_pin_session_resolve") return done({ sessionId: "s1", memberId: MEMBER, memberUserId: MEMBER, deviceUserId: STAFF });
      if (name === "issue_4490_can_sell") return done(true);
      calls.push({ name, params });
      if (name === "issue_4490_can_manage_money") return done(w.rights !== false);
      if (name === "issue_4490_pin_approve") return done({ ok: true, approverUserId: MANAGER, approvalId: "a1" });
      if (w.refused) return Promise.resolve({ data: null, error: { message: w.refused, code: "PT409" } });
      const sale = { id: SALE, version: 4, payments: [{ id: PAYMENT, refundStatus: "failed", refundCanSort: true, refundCard: w.canGet ?? null }] };
      return done(w.closed && name === "issue_5022_till_refund_retry" ? { cardClosed: true, sale } : name === "issue_4490_till_checks" ? sale : name.startsWith("issue_5022_") ? (w.changed === undefined ? { sale, replayed: false } : { sale, changed: true, amountMinor: w.changed }) : sale);
    },
  };
  const env: Record<string, string> = { SUPABASE_URL: "http://127.0.0.1:1", SUPABASE_SERVICE_ROLE_KEY: "service" };
  const handler = createVenueTillHandler({
    client: () => client,
    env: (n) => env[n],
    askProvider: (_client, id) => (asked.push(`every ${id}`), w.down ? Promise.reject(new RefundRetryUnavailable("away")) : Promise.resolve([])),
    stoppedRefund: (_client, id) => (asked.push(id), Promise.resolve(w.card ?? "stopped")),
  });
  const ask = async (body: Row) => {
    const res = await handler(
      new Request("http://x/venue-till", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer e30.${btoa(JSON.stringify({ sub: STAFF, session_id: SALE }))}.x` },
        body: JSON.stringify({ venueId: VENUE, ...(w.device ? { staffSession: TOKEN } : {}), ...body }),
      }),
    );
    return { status: res.status, body: await res.json() };
  };
  return { ask, asked, calls, writes: () => calls.filter((c) => c.name.startsWith("issue_5022_")) };
}
const RETRY = { action: "refund_retry", paymentId: PAYMENT, amountMinor: 800, clientRequestId: REQ };
const GIVE = { action: "refund_give_back", paymentId: PAYMENT, amountMinor: 800, method: "cash", clientRequestId: REQ };

Deno.test("#5022 try again and give back reach the server with the payment, the person and the request, and answer the check", async () => {
  const w = till();
  const retry = await w.ask(RETRY);
  const give = await w.ask({ ...GIVE, method: "own_machine" });
  assertEquals([retry.status, Object.keys(retry.body.data), give.status, Object.keys(give.body.data)], [200, ["sale"], 200, ["sale"]]);
  const who = { p_payment_id: PAYMENT, p_actor: STAFF, p_device_user: STAFF, p_client_request_id: REQ };
  assertEquals(w.writes(), [
    { name: "issue_5022_till_refund_retry", params: { ...who, p_provider: [], p_minor: 800, p_card_min: PAYSTACK_MIN_REFUND_SUBUNITS } },
    { name: "issue_5022_till_refund_give_back", params: { ...who, p_provider: [], p_minor: 800, p_method: "own_machine" } },
  ]);
  assertEquals(w.asked, [`every ${PAYMENT}`, PAYMENT, `every ${PAYMENT}`], "the provider is asked before money is sent again or given back");
});

Deno.test("#5022 a bad request, another venue's payment or no money rights gives nothing back", async () => {
  for (const [w, body, status, code] of [
    [{}, { ...GIVE, method: "card" }, 400, "till_invalid_payload"],
    [{}, { ...GIVE, clientRequestId: "x" }, 400, "till_invalid_payload"],
    [{}, { ...RETRY, paymentId: "x" }, 400, "till_invalid_payload"],
    [{}, { ...RETRY, amountMinor: undefined }, 400, "till_invalid_payload"],
    [{}, { ...GIVE, amountMinor: undefined }, 400, "till_invalid_payload"],
    [{}, { ...GIVE, amountMinor: 0 }, 400, "till_invalid_payload"],
    [{ venue: SALE }, GIVE, 404, "till_payment_not_found"],
    [{ venue: SALE }, RETRY, 404, "till_payment_not_found"],
    [{ rights: false }, GIVE, 403, "not_authorized"],
    [{ rights: false }, RETRY, 403, "not_authorized"],
  ] as Array<[World, Row, number, string]>) {
    const t = till(w);
    const res = await t.ask(body);
    assertEquals([res.status, res.body.code, t.writes().length, t.asked.length], [status, code, 0, 0], code);
  }
});

Deno.test("#5022 the money is not given back while the card refund may still pay the guest", async () => {
  const alive = till({ card: "alive" });
  assertEquals([await alive.ask(GIVE), alive.writes()], [{ status: 409, body: { code: "till_refund_already_sorted" } }, []]);
  const unknown = till({ card: "unknown" });
  assertEquals([await unknown.ask(GIVE), unknown.writes()], [{ status: 503, body: { code: "till_failed" } }, []]);
});

Deno.test("#5022 while the provider does not say what it holds, nothing is sent again", async () => {
  const w = till({ down: true });
  assertEquals([await w.ask(RETRY), w.writes()], [{ status: 503, body: { code: "till_failed" } }, []]);
  // Cash for a refund it had clearly refused does not wait for it.
  assertEquals([(await w.ask(GIVE)).status, w.writes().map((c) => c.params.p_provider)], [200, [null]]);
});

Deno.test("#5022 the server's refusals reach the Till as their own codes", async () => {
  for (const code of ["till_refund_already_sorted", "till_refund_not_failed", "till_refund_too_small_for_card"]) {
    for (const body of [RETRY, GIVE]) {
      const res = await till({ refused: code }).ask(body);
      assertEquals([res.status, res.body.code], [409, code]);
    }
  }
});

Deno.test("#5022 a card that takes no more money back is refused with a code of its own, and no check is sent as if it worked", async () => {
  const res = await till({ closed: true }).ask(RETRY);
  assertEquals([res.status, res.body], [409, { code: "till_refund_card_closed" }]);
});

Deno.test("#5022 on a Till device both need a fresh PIN for this payment and run as whoever approved", async () => {
  for (const body of [RETRY, GIVE]) {
    const t = till({ device: true });
    const without = await t.ask(body);
    assertEquals([without.status, without.body.code, t.writes().length], [403, "pin_step_up_required", 0]);
    assertEquals((await t.ask({ ...body, stepUp: { pin: PIN, memberId: MANAGER } })).status, 200);
    const step = t.calls.find((c) => c.name === "issue_4490_pin_approve")!.params;
    assertEquals([step.p_purpose, step.p_target], ["refund", PAYMENT]);
    assertEquals([t.writes()[0].params.p_actor, t.writes()[0].params.p_device_user], [MANAGER, STAFF]);
  }
});

Deno.test("#5022 only someone who may refund is offered the two buttons", async () => {
  const offered = async (w: World) => (await till(w).ask({ action: "sale", saleId: SALE })).body.data.sale.payments[0].refundCanSort;
  assertEquals([await offered({}), await offered({ rights: false }), await offered({ device: true, rights: false })], [true, false, true]);
});

Deno.test("#5022 when something else is owed than staff saw, the answer is the amount now, never done", async () => {
  for (const body of [RETRY, GIVE]) {
    assertEquals(await till({ changed: 700 }).ask(body), { status: 409, body: { code: "till_refund_amount_changed", amountMinor: 700 } });
    assertEquals(await till({ changed: 0 }).ask(body), { status: 409, body: { code: "till_refund_already_sorted", amountMinor: 0 } });
  }
});

Deno.test("#5022 Try the card again is offered only when the card can get the money", async () => {
  const least = PAYSTACK_MIN_REFUND_SUBUNITS;
  const offered = async (w: World) => {
    const payment = (await till(w).ask({ action: "sale", saleId: SALE })).body.data.sale.payments[0];
    return [payment.refundCanSort, payment.refundCanRetry];
  };
  assertEquals(await offered({ canGet: { minor: 1, provider: "stripe" } }), [true, true]);
  assertEquals(await offered({ canGet: { minor: least, provider: "paystack" } }), [true, true]);
  assertEquals(await offered({ canGet: { minor: least - 1, provider: "paystack" } }), [true, false], "too small: another way only");
  assertEquals(await offered({ canGet: null }), [true, false]);
  assertEquals(await offered({ canGet: { minor: 1, provider: "stripe" }, rights: false }), [false, false]);
});
