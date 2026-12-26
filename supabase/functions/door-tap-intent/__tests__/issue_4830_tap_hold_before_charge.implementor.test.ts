// Issue #4830 pass 1c (gap 2): Tap to Pay checks and holds the offer's free
// tickets when the intent is made, before any charge.
//   1. create calls issue_4830_door_tap_hold after the intent row is written
//      and before Stripe creates the PaymentIntent.
//   2. "block" with no room: offer_free_no_room, no PaymentIntent, the
//      uncharged intent is closed (cancelled).
//   3. a retry re-opens the uncharged intent (status created) for a new hold.
// FAILS-ON-REVERT: remove the holdDoorTapFree call from handleCreate -> 1 and
// 2 fail (no hold rpc; Stripe is called under block).
import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { createDoorTapIntentHandler } from "../index.ts";
import { type DbOp, FakeDb, fakeStripe, post, PRICING_ROW } from "../../_shared/__tests__/doorPayFakes.ts";

const EVENT = "48300000-0000-4000-8000-0000000000a1";
const TIER = "48300000-0000-4000-8000-0000000000a2";
const BRAND = "48300000-0000-4000-8000-0000000000a3";
const ACTOR = "48300000-0000-4000-8000-0000000000a4";
const REQ = "48300000-0000-4000-8000-0000000000a5";
const INTENT = "48300000-0000-4000-8000-0000000000a6";

function makeDb(hold: "ok" | "block", existing: Record<string, unknown> | null = null) {
  return new FakeDb(
    (op: DbOp) => {
      if (op.table === "events") {
        return {
          data: {
            brand_id: BRAND,
            brands: {
              id: BRAND, name: "Harmattan Club", address: "1 Main St", city: "Austin",
              country_code: "US", payment_country: "US", payment_provider: "stripe",
              stripe_connect_id: "acct_door1", stripe_charges_enabled: true,
              payout_hold_cutover_at: null,
            },
          },
          error: null,
        };
      }
      if (op.table === "brand_terminal_locations" && op.action === "select") {
        return { data: { stripe_location_id: "tml_door1" }, error: null };
      }
      if (op.table === "door_tap_intents" && op.action === "select") return { data: existing, error: null };
      if (op.table === "door_tap_intents" && (op.action === "insert" || op.action === "update")) {
        return { data: { id: INTENT }, error: null };
      }
      return { data: null, error: null };
    },
    (name) => {
      if (name === "biz_tap_to_pay_release") return { data: { iphone: true, android: true }, error: null };
      if (name === "issue_4271_can_take_door_payment") return { data: true, error: null };
      if (name === "issue_4271_door_quote_lines") {
        return {
          data: {
            brandId: BRAND, currency: "USD", listSubtotalCents: 2000, discountCents: 1000, subtotalCents: 1000,
            lines: [{
              ticketTypeId: TIER, name: "Standard", quantity: 2, unitCents: 500, listUnitCents: 1000,
              lineNetCents: 1000, discountCents: 1000, discounts: [], freeQuantity: 1,
            }],
          },
          error: null,
        };
      }
      if (name === "resolve_event_pricing_inputs") return { data: [PRICING_ROW], error: null };
      if (name === "issue_4830_door_tap_hold") {
        return hold === "ok"
          ? { data: { lines: [], held: true }, error: null }
          : { data: null, error: { message: "offer_free_no_room" } };
      }
      // #3281: the sale is still open (nothing was cancelled).
      if (name === "issue_3281_door_sale_closed") return { data: null, error: null };
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    },
  );
}

const body = {
  action: "create", platform: "ios", eventId: EVENT, eventDateId: null, clientRequestId: REQ,
  lines: [{ ticketTypeId: TIER, quantity: 2 }], buyerPhone: null,
};

Deno.test("#4830 tap create holds the free tickets before the PaymentIntent, priced on the net", async () => {
  const db = makeDb("ok");
  const stripe = fakeStripe();
  const order: string[] = [];
  const origRpc = db.rpc.bind(db);
  db.rpc = (name: string, args: Record<string, unknown>) => {
    order.push(`rpc:${name}`);
    return origRpc(name, args);
  };
  const origCreate = stripe.client.paymentIntents.create;
  stripe.client.paymentIntents.create = (...a: unknown[]) => {
    order.push("stripe:create");
    // deno-lint-ignore no-explicit-any
    return (origCreate as any)(...a);
  };
  const res = await createDoorTapIntentHandler({
    serviceClient: () => db, userIdFromAuthHeader: () => Promise.resolve(ACTOR), stripe: () => stripe.client,
  })(post(body));
  assertEquals(res.status, 200);
  const hold = order.indexOf("rpc:issue_4830_door_tap_hold");
  assert(hold >= 0, `no hold: ${order.join(",")}`);
  assert(hold < order.indexOf("stripe:create"), `hold after charge: ${order.join(",")}`);
  assertEquals(db.rpcs.find((r) => r.name === "issue_4830_door_tap_hold")?.args, { p_intent_id: INTENT });
  const json = await res.json();
  assertEquals(json.subtotalCents, 1000);
});

Deno.test("#4830 tap create under block refuses offer_free_no_room before any charge and closes the intent", async () => {
  const db = makeDb("block");
  const stripe = fakeStripe();
  const res = await createDoorTapIntentHandler({
    serviceClient: () => db, userIdFromAuthHeader: () => Promise.resolve(ACTOR), stripe: () => stripe.client,
  })(post(body));
  assertEquals(res.status, 400);
  assertEquals((await res.json()).error, "offer_free_no_room");
  assertEquals(stripe.calls.filter((c) => c.method === "paymentIntents.create").length, 0);
  const closed = db.opsOn("door_tap_intents", "update").find((o) =>
    (o.payload as Record<string, unknown>).status === "cancelled"
  );
  assert(closed, "the refused intent was not closed");
  assert(closed.filters.some(([op, col]) => op === "is" && col === "stripe_payment_intent_id"));
});

Deno.test("#4830 a retry re-opens the uncharged intent for a fresh hold", async () => {
  const db = makeDb("ok", {
    id: INTENT, stripe_payment_intent_id: null, stripe_account_id: "acct_door1",
    stripe_location_id: "tml_door1", total_cents: 2090, currency: "USD", fee_cents: 90, subtotal_cents: 2000,
  });
  const stripe = fakeStripe();
  const res = await createDoorTapIntentHandler({
    serviceClient: () => db, userIdFromAuthHeader: () => Promise.resolve(ACTOR), stripe: () => stripe.client,
  })(post(body));
  assertEquals(res.status, 200);
  const reopened = db.opsOn("door_tap_intents", "update").find((o) =>
    (o.payload as Record<string, unknown>).status === "created"
  );
  assert(reopened, "the retry did not re-open the intent");
});
