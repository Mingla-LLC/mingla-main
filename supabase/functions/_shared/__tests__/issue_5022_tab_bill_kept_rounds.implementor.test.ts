// #5022: a tab's phone bill asks for what the staff screen shows, and a tab
// with nothing to pay closes without a bill.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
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
