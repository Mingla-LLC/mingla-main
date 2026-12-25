// #5022: a tab's phone bill asks for what the staff screen shows, and a tab
// with nothing to pay closes without a bill.
import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { DOMAIN_TOOLS } from "../agentDomainTools.ts";
import { invokeFn, normalizeAriToolError, ToolError } from "../agentToolHelpers.ts";
import { sourceRefundNoticeCopy } from "../sourceRefundNotifications.ts";
import {
  handleVenueOrderPaystackCharge,
  handleVenueOrderStripeEvent,
} from "../venueOrderWebhook.ts";
import {
  computeVenueOrderMoney,
  venueOrderErrorCopy,
  venueOrderErrorStatus,
} from "../venueOrderPricing.ts";

const source = await Deno.readTextFile(
  new URL("../../venue-order-staff/index.ts", import.meta.url),
);
const between = (start: string, end: string): string => {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + 1);
  assert(a >= 0 && b > a, start);
  return source.slice(a, b);
};

Deno.test("#5022 the phone bill carries the kept rounds' service charge", () => {
  // Two kept rounds: 2080 + 208 service, 1400 + 140 service + 200 tip.
  const money = computeVenueOrderMoney({
    subtotalCents: 3480,
    serviceChargeBps: 0,
    serviceChargeCentsOverride: 348,
    tipBps: null,
    tipFlatCents: 200,
    switches: { pass_tax: false, pass_mingla_fee: false, pass_service_fee: false },
    region: "US",
    currency: "USD",
    effectiveTakeRateBps: 0,
    takeRateSource: "platform_default",
    serviceFeeBps: 0,
    vatRateBps: 0,
  });
  assertEquals([money.serviceChargeCents, money.totalCents], [348, 4028]);
  // Both halves reach the pricing call, for a tab only.
  const price = between("const money = computeVenueOrderMoney({", "if (money.totalCents <= 0)");
  assert(
    /\.\.\.\(input\.tabSessionId !== null\s*\? \{ serviceChargeCentsOverride: input\.serviceChargeCents \}\s*: \{\}\),/
      .test(price),
    price,
  );
});

Deno.test("#5022 a phone close with nothing to pay answers closed, before any bill", () => {
  const close = between("async function handleTabClose(", "function mapTabRpcError(");
  const closed = close.indexOf(
    'if (method === "venue_collected" || result.tabState === "closed") {',
  );
  assert(closed > 0 && closed < close.indexOf("withUnsentTabBillReopen("));
  assert(
    /^[^}]*return jsonResponse\(\{ kind: "tab_closed", \.\.\.result \}\);/.test(
      close.slice(close.indexOf("{", closed) + 1),
    ),
  );
});

Deno.test("#5022 cancelling a round on a sent bill is refused in words", () => {
  assert(
    /message\.includes\("round_on_sent_bill"\)\) \{\s*return fail\("round_on_sent_bill"\);/
      .test(between("function mapQueueRpcError(", "async function handleTransition(")),
  );
  assertEquals(venueOrderErrorStatus("round_on_sent_bill"), 409);
  const words = venueOrderErrorCopy("round_on_sent_bill", "staff") ?? "";
  assert(words.includes("can't be cancelled now") && !words.includes("\u2014"), words);
});

const ID = "11111111-1111-4111-8111-111111111111";
/** A client whose edge call answers this status and body. */
const answers = (status: number, body: unknown) => ({
  functions: {
    invoke: () =>
      Promise.resolve({
        data: null,
        error: {
          message: "Edge Function returned a non-2xx status code",
          context: new Response(
            typeof body === "string" ? body : JSON.stringify(body),
            { status },
          ),
        },
      }),
  },
});
/** What Ari is told when a venue action is refused with this answer. */
const ariHears = async (status: number, body: unknown) => {
  const tool = DOMAIN_TOOLS.find((t) => t.name === "venue_ops_action");
  assert(tool);
  const error = await assertRejects(
    () =>
      tool.executor(
        { brand_id: ID, venue_id: ID, action: "transition", order_id: ID, to: "cancelled" },
        answers(status, body) as never,
        ID,
      ) as Promise<unknown>,
    ToolError,
  );
  return normalizeAriToolError(error);
};

Deno.test("#5022 Ari passes on the server's own sentence when a venue action is refused", async () => {
  for (
    const code of [
      "round_on_sent_bill",
      "tab_bill_already_sent",
      "transition_not_allowed",
    ] as const
  ) {
    const message = venueOrderErrorCopy(code, "staff");
    assert(message);
    const heard = await ariHears(venueOrderErrorStatus(code), { error: code, message });
    assertEquals(
      [heard.code, heard.message, heard.user_reason],
      ["DOMAIN_REFUSED", message, message],
    );
  }
});

Deno.test("#5022 only a worded refusal is passed on: no sentence, a server fault or another function stays as it was", async () => {
  const said = "Something went wrong. Nothing has been charged.";
  for (
    const [status, body] of [
      [500, { error: "internal_error", message: said }],
      [502, { error: "payment_intent_create_failed", message: said }],
      [403, { error: "not_authorized" }],
      [409, { error: "refund_window_closed", message: null }],
      [409, { message: said }],
      [409, { error: "x", message: "  " }],
      [409, "not json"],
    ] as const
  ) {
    const heard = await ariHears(status, body);
    assertEquals(heard.code, "EDGE_FAILED", JSON.stringify(body));
    assert(heard.user_reason !== said);
  }
  const other = await assertRejects(
    () => invokeFn(answers(409, { error: "x", message: said }) as never, "some-function", {}),
    ToolError,
  );
  assertEquals(other.code, "EDGE_FAILED");
});

Deno.test("#5022 the staff screen's phone amount is what the bill charges", () => {
  // G2 and G8 to G10 of issue_5022_tab_bill_kept_rounds.implementor.pg17.test.sql.
  const charged = (
    amounts: [number, number, number],
    region: "US" | "NG",
    fees: boolean,
    tax: boolean,
  ) => {
    const money = computeVenueOrderMoney({
      subtotalCents: amounts[0],
      serviceChargeBps: 0,
      serviceChargeCentsOverride: amounts[1],
      tipBps: null,
      tipFlatCents: amounts[2] > 0 ? amounts[2] : null,
      switches: { pass_tax: tax, pass_mingla_fee: fees, pass_service_fee: fees },
      region,
      currency: region === "NG" ? "NGN" : "USD",
      effectiveTakeRateBps: 150,
      takeRateSource: "brand_override",
      serviceFeeBps: 300,
      vatRateBps: region === "NG" ? 750 : 0,
    });
    return [money.feesAndTaxCents, money.totalCents];
  };
  assertEquals(charged([3480, 348, 200], "US", true, true), [172, 4200]);
  assertEquals(charged([500000, 50000, 1000], "NG", true, true), [67856, 618856]);
  assertEquals(charged([20, 0, 0], "NG", false, true), [2, 22]);
  assertEquals(charged([500000, 50000, 1000], "NG", false, false), [0, 551000]);
});

/** A webhook client: what finalize answers, and every table that is read. */
const webhookClient = (answer: Record<string, unknown>) => {
  const reads: string[] = [];
  const row = { id: ID, brand_id: ID, venue_id: ID, metadata: {}, till_payment_id: null };
  const query = (table: string) => {
    reads.push(table);
    const q = {
      select: () => q,
      eq: () => q,
      maybeSingle: () => Promise.resolve({ data: row, error: null }),
      count: 1,
    };
    return q;
  };
  return {
    reads,
    client: { rpc: () => Promise.resolve({ data: answer, error: null }), from: query },
  };
};

Deno.test("#5022 a payment for a cancelled order never alerts the venue to a new order, on either provider", async () => {
  const said: string[] = [];
  const log = console.error;
  console.error = (m: unknown) => said.push(String(m));
  try {
    for (const cancelled of [true, false]) {
      const answer = {
        matched: true,
        status: "finalized",
        orderId: ID,
        brandId: ID,
        ...(cancelled ? { orderCancelled: true, lateRefund: { refundId: ID, reason: "queued" } } : {}),
      };
      const stripe = webhookClient(answer);
      assertEquals(
        await handleVenueOrderStripeEvent(stripe.client, {
          id: "evt_1",
          type: "payment_intent.succeeded",
          data: { object: { id: "pi_1", amount_received: 2620, currency: "usd", metadata: { mingla_venue_order_id: ID } } },
        }),
        ID,
      );
      const paystack = webhookClient(answer);
      const outcome = await handleVenueOrderPaystackCharge(paystack.client, "mingla_vo_x", {
        id: 1,
        amount: 2620,
        currency: "NGN",
        fees: 0,
      });
      assertEquals(outcome.status, "finalized");
      // The alert reads the order's lines first; nothing else here does.
      assertEquals(stripe.reads.includes("venue_order_items"), !cancelled);
      assertEquals(paystack.reads.includes("venue_order_items"), !cancelled);
    }
  } finally {
    console.error = log;
  }
  assertEquals(
    said.filter((m) => m === "[venue-order-webhook] payment after the order was cancelled; refunded in full").length,
    2,
  );
});

Deno.test("#5022 a late refund says what was cancelled, not that a tab was settled", () => {
  const copy = (noticeCode: string | null, state: string) =>
    sourceRefundNoticeCopy({
      state,
      amountLabel: "$26.20",
      sourceLabel: "Lantern Room",
      sourceType: "venue_menu_order",
      refundKind: "late_payment_no_value",
      fullRefund: true,
      noticeCode,
    });
  assertEquals(copy("order_cancelled", "queued"), {
    buyer: "Your order was cancelled before your payment arrived, so we're refunding your $26.20 in full.",
    brand: "Lantern Room: An order was cancelled before the guest's payment arrived, so their $26.20 is being refunded in full.",
  });
  assertEquals(
    copy("bill_changed", "processed").buyer,
    "A round on your bill was cancelled before your payment arrived, so your $26.20 has been refunded in full.",
  );
  assert(copy(null, "processed").buyer.startsWith("Your tab was already settled"));
});
