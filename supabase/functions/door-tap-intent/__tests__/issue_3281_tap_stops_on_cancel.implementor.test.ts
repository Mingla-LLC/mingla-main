// Issue #3281 bundle 7f: a Tap to Pay sale whose date or event was cancelled is
// stopped. `create` never hands out a client secret for it, and the sweep ends
// it whatever its age, asking Stripe first.
// FAILS-ON-REVERT: the closed check on replay removed -> 1, 2, 5; the check after
// the PaymentIntent is stored removed -> 6; "unknown" treated as open -> 7;
// the closed list dropped from the sweep -> 8, 9, 10, 11; the claim removed -> 12;
// a fixed Stripe key -> the two "saved failure" tests.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { createDoorTapIntentHandler, doorTapSaleClosedBody } from "../index.ts";
import {
  type DbOp,
  FakeDb,
  fakeStripe,
  post,
  PRICING_ROW,
} from "../../_shared/__tests__/doorPayFakes.ts";

const EVENT = "3281f7c0-0000-4000-8000-0000000000a1";
const TIER = "3281f7c0-0000-4000-8000-0000000000a2";
const BRAND = "3281f7c0-0000-4000-8000-0000000000a3";
const ACTOR = "3281f7c0-0000-4000-8000-0000000000a4";
const REQ = "3281f7c0-0000-4000-8000-0000000000a5";
const INTENT = "3281f7c0-0000-4000-8000-0000000000a6";
const NIGHT = "3281f7c0-0000-4000-8000-0000000000a7";
const OTHER_NIGHT = "3281f7c0-0000-4000-8000-0000000000a8";
const STOP_KEY = new RegExp(`^door_tap_sweep_cancel:${INTENT}:\\d+$`);
const CLOSED_BODY =
  "A Tap to Pay sale for Door night was stopped because it's no longer on sale. No money was taken.";

const EXISTING = {
  id: INTENT, event_date_id: NIGHT, stripe_payment_intent_id: "pi_door1", stripe_account_id: "acct_door1",
  stripe_location_id: "tml_1", total_cents: 2090, subtotal_cents: 2000, fee_cents: 90, currency: "USD",
};

type Closed = "date" | "event" | null | "error";

function assertStopOptions(options: unknown) {
  const { stripeAccount, idempotencyKey } = options as { stripeAccount: string; idempotencyKey: string };
  assertEquals(stripeAccount, "acct_door1");
  assert(STOP_KEY.test(idempotencyKey), idempotencyKey);
}

/** Runs `fn` with the clock `minutes` later. */
async function later<T>(minutes: number, fn: () => Promise<T>): Promise<T> {
  const real = Date.now;
  Date.now = () => real() + minutes * 60_000;
  try {
    return await fn();
  } finally {
    Date.now = real;
  }
}

/** Stripe saves the first answer to a key, a failure too, and repeats it. Only the first call fails here. */
function savedFailure() {
  const saved = new Map<string, boolean>();
  let calls = 0;
  return (key: string): boolean => {
    if (!saved.has(key)) saved.set(key, calls++ === 0);
    return saved.get(key)!;
  };
}

function createHarness(options: {
  closed: Closed;
  existing?: Record<string, unknown> | null;
  status?: string;
  cancelFails?: boolean | ((key: string) => boolean);
  updateFails?: boolean;
}) {
  const updates: Array<Record<string, unknown>> = [];
  const updateOps: DbOp[] = [];
  const log: string[] = [];
  const db = new FakeDb(
    (op: DbOp) => {
      if (op.table === "events") {
        return {
          data: {
            brand_id: BRAND,
            brands: {
              id: BRAND, name: "Door Brand", address: "1 Main St", city: "Austin", country_code: "US",
              payment_country: "US", payment_provider: "stripe", stripe_connect_id: "acct_door1",
              stripe_charges_enabled: true, payout_hold_cutover_at: null,
            },
          },
          error: null,
        };
      }
      if (op.table === "door_tap_intents") {
        if (op.action === "select") return { data: options.existing ?? null, error: null };
        if (op.action === "insert") return { data: { id: INTENT }, error: null };
        if (op.action === "update") {
          const payload = op.payload as Record<string, unknown>;
          updates.push(payload);
          updateOps.push(op);
          if (payload.stripe_payment_intent_id) log.push("payment id stored");
          if (options.updateFails && payload.status === "cancelled") return { data: null, error: { message: "down" } };
        }
      }
      return { data: null, error: null };
    },
    (name, args) => {
      if (name === "biz_tap_to_pay_release") return { data: { iphone: true, android: true }, error: null };
      if (name === "issue_4271_can_take_door_payment") return { data: true, error: null };
      if (name === "issue_4271_door_quote_lines") {
        return {
          data: {
            brandId: BRAND, currency: "USD", subtotalCents: 2000,
            lines: [{ ticketTypeId: TIER, name: "Door entry", quantity: 1, unitCents: 2000 }],
          },
          error: null,
        };
      }
      if (name === "resolve_event_pricing_inputs") return { data: [PRICING_ROW], error: null };
      if (name === "issue_4830_door_tap_hold") return { data: { lines: [], held: false }, error: null };
      if (name === "issue_3281_door_sale_closed") {
        log.push(`closed? ${args.p_event_date_id}`);
        return options.closed === "error"
          ? { data: null, error: { message: "statement timeout" } }
          : { data: options.closed, error: null };
      }
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    },
  );
  const stripe = fakeStripe({
    retrievePi: (id) => ({ id, client_secret: `${id}_secret_x`, status: options.status ?? "requires_payment_method" }),
  });
  if (options.cancelFails) {
    const original = stripe.client.paymentIntents.cancel;
    stripe.client.paymentIntents.cancel = (...args: Parameters<typeof original>) => {
      const done = original(...args);
      const key = (args[2] as { idempotencyKey: string }).idempotencyKey;
      const fails = typeof options.cancelFails === "function" ? options.cancelFails(key) : true;
      return fails ? Promise.reject(new Error("stripe is down")) : done;
    };
  }
  const run = async (eventDateId = NIGHT) => {
    const res = await createDoorTapIntentHandler({
      serviceClient: () => db, userIdFromAuthHeader: () => Promise.resolve(ACTOR), stripe: () => stripe.client,
    })(post({
      action: "create", platform: "ios", eventId: EVENT, eventDateId, clientRequestId: REQ,
      lines: [{ ticketTypeId: TIER, quantity: 1 }], buyerPhone: null,
    }));
    return { status: res.status, body: await res.json() };
  };
  const cancels = () => stripe.calls.filter((c) => c.method === "paymentIntents.cancel");
  return { db, stripe, run, cancels, updates, updateOps, log };
}

Deno.test("host retries a tap after its night was cancelled: stopped at Stripe, refused, no client secret", async () => {
  const h = createHarness({ closed: "date", existing: EXISTING });
  const { status, body } = await h.run();
  assertEquals(status, 400);
  assertEquals(body, { error: "ticket_not_valid_on_chosen_days" });
  assertEquals(h.cancels().length, 1);
  assertStopOptions(h.cancels()[0].options);
  assertEquals(h.updates.map((u) => u.status), ["cancelled"]);
  assertEquals(h.db.rpcs.find((r) => r.name === "issue_3281_door_sale_closed")?.args, {
    p_event_id: EVENT, p_event_date_id: NIGHT,
  });
});

Deno.test("host retries a tap after the whole event was cancelled: refused as the event", async () => {
  const h = createHarness({ closed: "event", existing: EXISTING });
  assertEquals((await h.run()).body, { error: "door_event_unavailable" });
  assertEquals(h.cancels().length, 1);
});

Deno.test("host retries a tap on an open night: same payment, nothing cancelled", async () => {
  const h = createHarness({ closed: null, existing: EXISTING });
  const { status, body } = await h.run();
  assertEquals(status, 200);
  assertEquals(body.clientSecret, "pi_door1_secret_x");
  assertEquals(h.cancels().length, 0);
});

Deno.test("a retried tap whose money has moved or is moving goes on, so it gets recorded", async () => {
  for (const status of ["succeeded", "processing"]) {
    const h = createHarness({ closed: "date", existing: EXISTING, status });
    const res = await h.run();
    assertEquals(res.status, 200, status);
    assertEquals(res.body.paymentIntentId, "pi_door1");
    assertEquals(h.cancels().length, 0, status);
    assertEquals(h.updates.length, 0, status);
  }
});

Deno.test("Stripe refuses the stop: the host is still refused and the row is left for the sweep", async () => {
  const h = createHarness({ closed: "date", existing: EXISTING, cancelFails: true });
  const { status, body } = await h.run();
  assertEquals(status, 400);
  assertEquals(body, { error: "ticket_not_valid_on_chosen_days" });
  assertEquals(h.cancels().length, 1);
  assertEquals(h.updates.length, 0);
});

Deno.test("the night is cancelled while a new tap is being made: stopped before the phone can charge", async () => {
  const h = createHarness({ closed: "date" });
  const { status, body } = await h.run();
  assertEquals(status, 400);
  assertEquals(body, { error: "ticket_not_valid_on_chosen_days" });
  const order = h.stripe.calls.map((c) => c.method).filter((m) => m.startsWith("paymentIntents."));
  assertEquals(order, ["paymentIntents.create", "paymentIntents.cancel"]);
  assertEquals(h.updates.at(-1)?.status, "cancelled");
});

Deno.test("the date check fails: no client secret and a live sale is never cancelled", async () => {
  for (const existing of [EXISTING, null]) {
    const h = createHarness({ closed: "error", existing });
    const { status, body } = await h.run();
    assertEquals(status, 500);
    assertEquals(body.error, "server_error");
    assert(!("clientSecret" in body));
    assertEquals(h.cancels().length, 0);
  }
});

Deno.test("a retried tap is judged by the night it was made for, not the one asked about now", async () => {
  const h = createHarness({ closed: null, existing: EXISTING });
  await h.run(OTHER_NIGHT);
  assertEquals(h.log, [`closed? ${NIGHT}`]);
});

Deno.test("a new tap asks about its night only once its payment is stored, so the sweep can find it", async () => {
  const h = createHarness({ closed: null });
  assertEquals((await h.run()).status, 200);
  assertEquals(h.log, ["payment id stored", `closed? ${NIGHT}`]);
});

Deno.test("a payment Stripe has already canceled is refused without canceling it again", async () => {
  const h = createHarness({ closed: "date", existing: EXISTING, status: "canceled" });
  const { status, body } = await h.run();
  assertEquals([status, body], [400, { error: "ticket_not_valid_on_chosen_days" }]);
  assertEquals(h.cancels().length, 0);
  assertEquals(h.updates.map((u) => u.status), ["cancelled"]);
});

Deno.test("saving the stop fails: still refused, and only a tap with no order can be stopped", async () => {
  const h = createHarness({ closed: "date", existing: EXISTING, updateFails: true });
  const { status, body } = await h.run();
  assertEquals([status, body], [400, { error: "ticket_not_valid_on_chosen_days" }]);
  assert(h.updateOps[0].filters.some(([kind, column, value]) => kind === "is" && column === "order_id" && value === null));
});

Deno.test("Stripe saved a failure for the host's first try: a retry a minute later stops the payment", async () => {
  const h = createHarness({ closed: "date", existing: EXISTING, cancelFails: savedFailure() });
  await h.run();
  assertEquals(h.updates.length, 0);
  await later(1, () => h.run());
  assertEquals(h.updates.map((u) => u.status), ["cancelled"]);
});

// ---- the sweep -------------------------------------------------------------
const tapRow = (over: Record<string, unknown> = {}) => ({
  id: INTENT, brand_id: BRAND, event_id: EVENT, stripe_payment_intent_id: "pi_door1", stripe_account_id: "acct_door1",
  created_by: ACTOR, event_title: "Door night", events: { title: "Door night" }, status: "created", order_id: null,
  outcome_seen_at: null, unfinished_notified_at: null, ...over,
});

/** `closed`: rows the database lists as cancelled sales. `stale`: rows the 15-minute read finds. */
function sweepHarness(options: {
  closed?: Array<ReturnType<typeof tapRow>>;
  stale?: Array<ReturnType<typeof tapRow>>;
  status?: string;
  closedError?: boolean;
  cancelFails?: boolean | ((key: string, paymentIntentId: string) => boolean);
  finalWriteFails?: boolean;
  onCancel?: () => void;
}) {
  const closed = options.closed ?? [];
  const stale = options.stale ?? [];
  const all = [...new Set([...closed, ...stale])] as Array<Record<string, unknown>>;
  const db = new FakeDb(
    (op) => {
      if (op.table !== "door_tap_intents") return { data: null, error: null };
      const matches = (row: Record<string, unknown>) =>
        op.filters.every(([kind, column, value]) => (kind === "eq" || kind === "is") ? row[column] === value : true);
      if (op.action === "update") {
        // The write for a tap nobody needs to be told about, not the one that claims the push.
        if (options.finalWriteFails && !("unfinished_notified_at" in (op.payload as Record<string, unknown>))) {
          return { data: null, error: { message: "down" } };
        }
        const hit = all.filter(matches);
        for (const row of hit) Object.assign(row, op.payload as Record<string, unknown>);
        return { data: hit.map((row) => ({ id: row.id })), error: null };
      }
      // The Till's own read and the recorded read find nothing here.
      const event = op.filters.some(([kind, column]) => kind === "not.is" && column === "event_id");
      return { data: event ? (stale as Array<Record<string, unknown>>).filter(matches) : [], error: null };
    },
    (name, args) => {
      if (name === "biz_door_tap_record") {
        const row = all.find((r) => r.stripe_payment_intent_id === args.p_payment_intent_id);
        if (row) Object.assign(row, { status: "recorded", order_id: "o1" });
        return { data: { orderId: "o1", ticketIds: [] }, error: null };
      }
      if (name === "issue_3281_door_taps_to_stop") {
        return options.closedError
          ? { data: null, error: { message: "statement timeout" } }
          : { data: closed.filter((r) => r.status === "created").map((r) => ({ ...r })), error: null };
      }
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    },
  );
  const stripe = fakeStripe({
    retrievePi: (id) => ({ id, status: options.status ?? "requires_payment_method", amount: 2090, amount_received: 2090 }),
  });
  const original = stripe.client.paymentIntents.cancel;
  stripe.client.paymentIntents.cancel = (...args: Parameters<typeof original>) => {
    const done = original(...args);
    options.onCancel?.();
    const key = (args[2] as { idempotencyKey: string }).idempotencyKey;
    const fails = typeof options.cancelFails === "function" ? options.cancelFails(key, args[0] as string) : options.cancelFails;
    return fails ? Promise.reject(new Error("stripe is down")) : done;
  };
  const pushes: Array<Record<string, unknown>> = [];
  const run = async () => {
    const res = await createDoorTapIntentHandler({
      serviceClient: () => db,
      userIdFromAuthHeader: () => Promise.resolve(null),
      stripe: () => stripe.client,
      serviceRoleKey: () => "service-key",
      notify: ((input: Record<string, unknown>) => {
        pushes.push(input);
        return Promise.resolve();
      }) as never,
    })(new Request("http://x/door-tap-intent", {
      method: "POST",
      headers: { authorization: "Bearer service-key", "content-type": "application/json" },
      body: JSON.stringify({ action: "sweep_unfinished" }),
    }));
    return { status: res.status, body: await res.json() };
  };
  const cancels = () => stripe.calls.filter((c) => c.method === "paymentIntents.cancel");
  return { db, stripe, run, pushes, cancels };
}

Deno.test("a tap minutes old on a cancelled night is stopped now and the host is told why, once", async () => {
  const row = tapRow();
  const h = sweepHarness({ closed: [row] });
  const first = await h.run();
  assertEquals(first.body.swept, { recorded: 0, notified: 1, skipped: 0, failed: 0 });
  assertStopOptions(h.cancels()[0].options);
  assertEquals(row.status, "cancelled");
  assertEquals(h.pushes.length, 1);
  assertEquals(h.pushes[0].type, "business.door_tap_not_completed");
  assertEquals(h.pushes[0].body, CLOSED_BODY);
  assertEquals(doorTapSaleClosedBody("Door night"), CLOSED_BODY);
  assertEquals(h.pushes[0].deepLink, `mingla-business://event/${EVENT}/door`);
  await h.run();
  assertEquals(h.pushes.length, 1);
  assertEquals(h.cancels().length, 1);
});

Deno.test("a tap in both reads is handled once, with the cancelled sale's words", async () => {
  const row = tapRow();
  const h = sweepHarness({ closed: [row], stale: [row] });
  await h.run();
  assertEquals(h.cancels().length, 1);
  assertEquals(h.pushes.map((p) => p.body), [CLOSED_BODY]);
});

Deno.test("a tap the host already saw end is stopped without a push and not read again", async () => {
  const row = tapRow({ outcome_seen_at: "2026-12-26T00:00:00Z" });
  const h = sweepHarness({ closed: [row] });
  await h.run();
  assertEquals(h.cancels().length, 1);
  assertEquals(row.status, "cancelled");
  assertEquals(row.unfinished_notified_at, null);
  assertEquals(h.pushes.length, 0);
});

Deno.test("a cancelled night's tap that went through is recorded; one being processed is left", async () => {
  const paid = tapRow();
  const h = sweepHarness({ closed: [paid], status: "succeeded" });
  assertEquals((await h.run()).body.swept.recorded, 1);
  assertEquals(paid.status, "recorded");
  assertEquals(h.cancels().length, 0);
  assertEquals(h.pushes.map((p) => p.type), ["business.door_tap_paid_unseen"]);

  const moving = tapRow();
  const m = sweepHarness({ closed: [moving], status: "processing" });
  assertEquals((await m.run()).body.swept.skipped, 1);
  assertEquals(moving.status, "created");
  assertEquals(m.pushes.length, 0);
});

Deno.test("two runs overlap, or the host sees it end meanwhile: nobody is told twice", async () => {
  const row: Record<string, unknown> = tapRow();
  const h = sweepHarness({
    closed: [row as ReturnType<typeof tapRow>],
    // The other run claims the row while this one waits for Stripe.
    onCancel: () => Object.assign(row, { status: "cancelled", unfinished_notified_at: "2026-12-26T00:00:00Z" }),
  });
  const { body } = await h.run();
  assertEquals(body.swept.notified, 0);
  assertEquals(h.pushes.length, 0);
});

Deno.test("Stripe can't stop it: nobody is told no money was taken, and the next run tries again", async () => {
  const row = tapRow();
  const h = sweepHarness({ closed: [row], cancelFails: true });
  assertEquals((await h.run()).body.swept.failed, 1);
  assertEquals(row.status, "created");
  assertEquals(h.pushes.length, 0);
  await h.run();
  assertEquals(h.cancels().length, 2);
});

Deno.test("the cancelled-sales read fails: the ordinary sweep still runs and the failure is reported", async () => {
  const row = tapRow();
  const h = sweepHarness({ stale: [row], closedError: true });
  const { status, body } = await h.run();
  assertEquals(status, 500);
  assertEquals(body, { swept: { recorded: 0, notified: 1, skipped: 0, failed: 0 }, error: "server_error" });
  assertEquals(
    h.pushes[0].body,
    "A Tap to Pay sale for Door night wasn't approved. No money was taken. Open door sales to take it again.",
  );
});

Deno.test("Stripe saved a failure for the first stop: a later run still stops the payment", async () => {
  const row = tapRow();
  const h = sweepHarness({ closed: [row], cancelFails: savedFailure() });
  assertEquals((await h.run()).body.swept.failed, 1);
  assertEquals(row.status, "created");
  assertEquals((await later(1, () => h.run())).body.swept, { recorded: 0, notified: 1, skipped: 0, failed: 0 });
  assertEquals(row.status, "cancelled");
  assertEquals(h.pushes.length, 1);
});

Deno.test("a tap recorded while the sweep waits for Stripe is never turned into a cancelled one", async () => {
  for (const seen of [null, "2026-12-26T00:00:00Z"]) {
    const row: Record<string, unknown> = tapRow({ outcome_seen_at: seen });
    const h = sweepHarness({
      closed: [row as ReturnType<typeof tapRow>],
      onCancel: () => Object.assign(row, { status: "recorded", order_id: "o1" }),
    });
    await h.run();
    assertEquals([row.status, row.order_id], ["recorded", "o1"], `seen ${seen}`);
    assertEquals(h.pushes.length, 0, `seen ${seen}`);
  }
});

Deno.test("saving the stop fails: counted as failed", async () => {
  const h = sweepHarness({ closed: [tapRow({ outcome_seen_at: "2026-12-26T00:00:00Z" })], finalWriteFails: true });
  assertEquals((await h.run()).body.swept.failed, 1);
  assertEquals(h.pushes.length, 0);
});

Deno.test("one tap Stripe can't stop doesn't hold up the next", async () => {
  const stuck = tapRow();
  const next = tapRow({ id: OTHER_NIGHT, stripe_payment_intent_id: "pi_door2" });
  const h = sweepHarness({ closed: [stuck, next], cancelFails: (_key, pi) => pi === "pi_door1" });
  assertEquals((await h.run()).body.swept, { recorded: 0, notified: 1, skipped: 0, failed: 1 });
  assertEquals([stuck.status, next.status], ["created", "cancelled"]);
  assertEquals(h.db.rpcs.find((r) => r.name === "issue_3281_door_taps_to_stop")?.args, { p_limit: 100 });
});
