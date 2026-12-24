// #4931 wave 3: host notices. The grouped copy (first names only), the ids-only
// push data, the listing-kind links (F-5), the Paystack sale and refund
// notices (F-3), and I-4931-EVERY-FINALIZE-NOTIFIES.
//
// MINGLA-INVARIANT: I-4931-EVERY-FINALIZE-NOTIFIES | issue #4931 | every edge caller of biz_ticket_checkout_finalize, handlePaystackChargeSuccess or record_paystack_refund_outcome also calls the host notifier (fireOrderFinalizeNotifications, fireOrderNoticesForOrder or the refund notice)
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import { renderCategoryMessage } from "../notifyTemplates.ts";
import { providerSafePayload } from "../notifyV2.ts";
import { hostSpellThreadId, joinNames } from "../hostSpellNotify.ts";
import {
  fireOrderNoticesForOrder,
  fireRefundProcessedNotification,
  hostListingDeepLink,
} from "../businessNotifyTriggers.ts";
import { handlePaystackRefundEvent } from "../paystackRefundRouter.ts";

const EVENT = "11111111-1111-4111-8111-111111111111";
const ORDER = "22222222-2222-4222-8222-222222222222";
const BRAND = "33333333-3333-4333-8333-333333333333";
const REFUND = "44444444-4444-4444-8444-444444444444";

const wordsOf = ({ push }: ReturnType<typeof renderCategoryMessage>) => [push.title, push.body];

// ── Copy ─────────────────────────────────────────────────────────────────────
Deno.test("#4931 guest chat: one message, then a spell with the latest", () => {
  const one = renderCategoryMessage("business.brand_guest_message", {
    brand_name: "Harmattan Club", count: 1, names: ["Ana"], latest: { name: "Ana", preview: "See you there" },
  });
  assertEquals(one.push, { title: "Harmattan Club Guests", body: "Ana: See you there" });
  const many = renderCategoryMessage("business.brand_guest_message", {
    brand_name: "Harmattan Club", count: 4, names: ["Ana", "Bo"], latest: { name: "Bo Smith", preview: "On my way" },
  });
  assertEquals(many.push.body, "4 new messages from guests. Latest, Bo: On my way");
});

Deno.test("#4931 RSVP, approval, cancel and free-ticket copy names first names only", () => {
  const base = { event_title: "Lantern Night" };
  assertEquals(
    wordsOf(renderCategoryMessage("business.rsvp_new", { ...base, count: 1, names: ["Dee"] })),
    ["New RSVP", "Dee is going to Lantern Night"],
  );
  assertEquals(
    wordsOf(renderCategoryMessage("business.rsvp_new", { ...base, count: 5, names: ["Dee", "Eve", "Fay"] })),
    ["5 new RSVPs", "Dee, Eve, Fay and others are going to Lantern Night"],
  );
  assertEquals(
    wordsOf(renderCategoryMessage("business.rsvp_approval_requested", { ...base, count: 2, names: ["Dee", "Eve"] })),
    ["2 RSVPs to approve", "Dee and Eve asked to join Lantern Night"],
  );
  assertEquals(
    wordsOf(renderCategoryMessage("business.rsvp_cancelled", { ...base, count: 1, names: ["Dee"] })),
    ["RSVP cancelled", "Dee can't make Lantern Night"],
  );
  assertEquals(
    wordsOf(renderCategoryMessage("business.free_ticket_claimed", { ...base, count: 3, names: ["Gil"] })),
    ["3 free tickets for Lantern Night", "Gil and others got free tickets"],
  );
  // A stored full name never reaches the copy past its first word.
  assertEquals(
    renderCategoryMessage("business.rsvp_new", { ...base, count: 1, names: ["Dee Smith"] }).push.body,
    "Dee is going to Lantern Night",
  );
  assertEquals(joinNames([], 1), "A guest");
});

Deno.test("#4931 push data to the provider carries ids only, never names or previews", () => {
  const safe = providerSafePayload("business.brand_guest_message", {
    count: 2, names: ["Ana"], latest: { name: "Ana", preview: "secret" }, conversation_id: EVENT, message_id: ORDER,
    deep_link: "mingla-business://messages/x",
  });
  assertEquals(safe, { count: 2, conversation_id: EVENT, message_id: ORDER });
  const rsvp = providerSafePayload("business.rsvp_new", { names: ["Dee"], event_title: "x", event_id: EVENT, rsvp_id: ORDER });
  assertEquals(rsvp, { event_id: EVENT, rsvp_id: ORDER });
});

Deno.test("#4931 a busy spell stacks as one thread per chat or listing", () => {
  assertEquals(hostSpellThreadId("business.brand_guest_message", { conversation_id: "c1" }), "brand_guests:c1");
  assertEquals(hostSpellThreadId("business.rsvp_new", { event_id: EVENT }), `business.rsvp_new:${EVENT}`);
  assertEquals(hostSpellThreadId("business.order_paid", { event_id: EVENT }), null);
});

// ── F-5 links ────────────────────────────────────────────────────────────────
Deno.test("#4931 F-5: a sale opens the dashboard for the listing's kind", () => {
  assertEquals(hostListingDeepLink("experience", EVENT), `mingla-business://experience/${EVENT}`);
  assertEquals(hostListingDeepLink("trip", EVENT), `mingla-business://trip/${EVENT}`);
  assertEquals(hostListingDeepLink("rsvp", EVENT), `mingla-business://rsvp/${EVENT}`);
  assertEquals(hostListingDeepLink("event", EVENT), `mingla-business://event/${EVENT}`);
  assertEquals(hostListingDeepLink(null, EVENT), `mingla-business://event/${EVENT}`);
});

// ── A tiny fake client: from(table).select(...).eq(...).maybeSingle() ────────
type Row = Record<string, unknown>;
function fakeClient(tables: Record<string, Row | null>, counts: Record<string, number> = {}, rpc?: (fn: string, args: Row) => { data: unknown; error: unknown }) {
  const calls: Array<{ fn: string; args: Row }> = [];
  const client = {
    calls,
    from(table: string) {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: () => Promise.resolve({ data: tables[table] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ count: counts[table] ?? 0, data: null, error: null }),
      };
      return chain;
    },
    rpc(fn: string, args: Row) {
      calls.push({ fn, args });
      return Promise.resolve(rpc ? rpc(fn, args) : { data: null, error: null });
    },
  };
  return client;
}

Deno.test("#4931 F-3: order notices fire for a paid online order with its brand and stored host net", async () => {
  const fired: Row[] = [];
  const client = fakeClient({
    orders: {
      id: ORDER, event_id: EVENT, total_cents: 5000, currency: "NGN", pricing_breakdown: { connected_account_payout_cents: 4500 },
      stripe_application_fee_amount_cents: null, door_payment_method: null, is_door_sale: false, events: { brand_id: BRAND },
    },
  }, { tickets: 2 });
  const ok = await fireOrderNoticesForOrder(client as never, ORDER, { fire: async (_s, input) => { fired.push(input as Row); } });
  assert(ok);
  assertEquals(fired, [{ brandId: BRAND, eventId: EVENT, orderId: ORDER, totalCents: 5000, hostNetCents: 4500, currency: "NGN", qty: 2 }]);
});

Deno.test("#4931 O2 + free: a door sale or a free order never sends New sale", async () => {
  for (const order of [
    { door_payment_method: "tap_to_pay", total_cents: 5000, is_door_sale: false },
    { door_payment_method: null, total_cents: 5000, is_door_sale: true },
    { door_payment_method: null, total_cents: 0, is_door_sale: false },
  ]) {
    let fired = 0;
    const client = fakeClient({ orders: { id: ORDER, event_id: EVENT, currency: "USD", events: { brand_id: BRAND }, ...order } });
    const ok = await fireOrderNoticesForOrder(client as never, ORDER, { fire: async () => { fired++; } });
    assertEquals([ok, fired], [false, 0], JSON.stringify(order));
  }
});

Deno.test("#4931 F-3: refund notice keeps the Stripe copy, roles and key, opens the listing's kind", async () => {
  const sent: Row[] = [];
  const client = fakeClient({ orders: { event_id: EVENT, currency: "USD", events: { title: "Lantern Night", event_type: "trip", brand_id: BRAND } } });
  await fireRefundProcessedNotification(client as never, {
    brandId: null, brandFromOrder: true, orderId: ORDER, refundId: "paystack:r1", amountCents: 1500, currency: null,
  }, { notify: async (_s, input) => { sent.push(input as unknown as Row); } });
  assertEquals(sent.length, 1);
  assertEquals(sent[0].type, "business.refund_processed");
  assertEquals(sent[0].roles, ["brand_owner", "finance_manager"]);
  assertEquals(sent[0].brandId, BRAND);
  assertEquals(sent[0].idempotencyKey, "business.refund_processed:paystack:r1");
  assertEquals(sent[0].deepLink, `mingla-business://trip/${EVENT}`);
  // No brand and no lookup asked for: nothing is sent.
  await fireRefundProcessedNotification(client as never, {
    brandId: null, orderId: ORDER, refundId: "r2", amountCents: 1, currency: "USD",
  }, { notify: async (_s, input) => { sent.push(input as unknown as Row); } });
  assertEquals(sent.length, 1);
});

Deno.test("#4931 F-3: a processed Paystack order refund notifies once its outcome is recorded; a failed one never", async () => {
  const notified: Row[] = [];
  const deps = { notifyRefund: async (_s: unknown, input: Row) => { notified.push(input); } };
  const client = fakeClient({ refunds: { order_id: ORDER, amount_cents: 1500 } });
  const data = { id: 987, merchant_note: `mingla_refund:${REFUND}`, transaction: { reference: "ref-1" }, amount: 1500, currency: "NGN" };
  await handlePaystackRefundEvent(client as never, "refund.processed", data, deps as never);
  assert(client.calls.map((c) => c.fn).includes("record_paystack_refund_outcome"), JSON.stringify(client.calls));
  assertEquals(notified.length, 1);
  assertEquals(notified[0].orderId, ORDER);
  assertEquals(notified[0].refundId, "paystack:987");
  assertEquals(notified[0].brandFromOrder, true);
  // A replay of the same event carries the same key (one row per recipient).
  await handlePaystackRefundEvent(client as never, "refund.processed", data, deps as never);
  assertEquals(notified[1].refundId, notified[0].refundId);
  await handlePaystackRefundEvent(client as never, "refund.failed", data, deps as never);
  assertEquals(notified.length, 2);
});

Deno.test("#4931 F-3: a refund whose outcome is not recorded sends nothing", async () => {
  const notified: Row[] = [];
  const client = fakeClient({ refunds: { order_id: ORDER, amount_cents: 1500 } }, {}, () => ({ data: null, error: { message: "boom" } }));
  let threw = false;
  try {
    await handlePaystackRefundEvent(client as never, "refund.processed", {
      id: 1, merchant_note: `mingla_refund:${REFUND}`, transaction: { reference: "ref-1" }, amount: 1500,
    }, { notifyRefund: async (_s: unknown, input: Row) => { notified.push(input); } } as never);
  } catch {
    threw = true;
  }
  assert(threw);
  assertEquals(notified.length, 0);
});

// ── I-4931-EVERY-FINALIZE-NOTIFIES ───────────────────────────────────────────
Deno.test("#4931 I-4931-EVERY-FINALIZE-NOTIFIES: every edge finalizer also notifies the host", async () => {
  const root = new URL("../../", import.meta.url);
  const finalizers = /biz_ticket_checkout_finalize|handlePaystackChargeSuccess\(|record_paystack_refund_outcome/;
  const notifiers =
    /fireOrderFinalizeNotifications\(|fireOrderNoticesForOrder\(|notifyOrder\(|fireRefundProcessedNotification|notifyRefund\(|issue_4931_enqueue_free_ticket_notice/;
  // Callers that START a Paystack step but are not where it completes: the
  // host hears from the completing webhook (paystack-webhook, which notifies on
  // a finalized OR replayed charge and on refund.processed) and from the
  // 10-minute backstop in reconcile-stuck-checkouts. Name a new one here only
  // with that reason.
  const startsOnly: Record<string, string> = {
    "_shared/paystackTicketReturnVerify.ts": "buyer's return page; the charge.success webhook replays and notifies",
    "refund-order/index.ts": "starts a refund; refund.processed webhook notifies",
    "admin-refund-order/index.ts": "starts a refund; refund.processed webhook notifies",
    "event-cancel-refund-fanout/index.ts": "starts refunds; refund.processed webhook notifies",
    "cancel-trip-booking/index.ts": "starts a refund; refund.processed webhook notifies",
  };
  const offenders: string[] = [];
  const scanned: string[] = [];
  for await (const dir of Deno.readDir(root)) {
    if (!dir.isDirectory) continue;
    const names = dir.name === "_shared" ? [] : ["index.ts"];
    if (dir.name === "_shared") {
      for await (const f of Deno.readDir(new URL(`${dir.name}/`, root))) {
        if (f.isFile && f.name.endsWith(".ts")) names.push(f.name);
      }
    }
    for (const name of names) {
      let src: string;
      try {
        src = await Deno.readTextFile(new URL(`${dir.name}/${name}`, root));
      } catch {
        continue;
      }
      // Only CALLERS count: the router that defines the Paystack finalize, and
      // files that only name the RPC in a comment, are not edge entry points.
      const code = src.split("\n").filter((line) => !/^\s*(\/\/|\*)/.test(line)).join("\n");
      if (!finalizers.test(code)) continue;
      if (/export async function handlePaystackChargeSuccess/.test(code)) continue;
      scanned.push(`${dir.name}/${name}`);
      if (!notifiers.test(code) && !startsOnly[`${dir.name}/${name}`]) offenders.push(`${dir.name}/${name}`);
    }
  }
  for (const expected of [
    "paystack-webhook/index.ts",
    "reconcile-stuck-checkouts/index.ts",
    "ticket-checkout-confirm/index.ts",
    "_shared/paystackRefundRouter.ts",
  ]) {
    assert(scanned.includes(expected), `${expected} was not scanned: ${scanned.join(", ")}`);
  }
  assertEquals(offenders, [], `finalizers without a host notice: ${offenders.join(", ")}`);
});
