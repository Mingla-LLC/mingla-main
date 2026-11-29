// Issue #3645 (bundle C) — the pure provider-floor helpers a paid ticket basket
// is checked with, after its discounts, in both the quote and the create path.
// Fails on revert: deleting providerFloor.ts fails the import; comparing the
// Paystack charge without VAT, or the Stripe charge with tax, fails the VAT and
// pre-tax cases; comparing the base instead of the all-in subtotal fails the
// passed-fee cases.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  CHECKOUT_BELOW_PROVIDER_MINIMUM,
  logTicketFloorRefusal,
  sessionHasNoProviderLink,
  ticketCreateProviderMinimum,
  type TicketFloorPricingRow,
  ticketFloorChargeCents,
  ticketProviderMinimum,
} from "../providerFloor.ts";
import {
  computeBuyerSubtotal,
  computeConfigVat,
  MINGLA_SERVICE_FEE_BPS,
} from "../../_shared/allInPricingEngine.ts";

const FLOORS = [
  ["NGN", 10_000],
  ["GBP", 30],
  ["USD", 50],
  ["EUR", 50],
] as const;

function pricing(
  overrides: Partial<TicketFloorPricingRow> = {},
): TicketFloorPricingRow {
  return {
    pass_tax: false,
    pass_mingla_fee: false,
    pass_service_fee: false,
    pricing_currency: "NGN",
    effective_take_rate_bps: 150,
    take_rate_source: "platform_default",
    vat_rate_bps: null,
    ...overrides,
  };
}

/** The buyer subtotal both arms compute from the same pricing row. */
function subtotalOf(base: number, row: TicketFloorPricingRow): number {
  return computeBuyerSubtotal({
    baseCents: base,
    switches: {
      pass_tax: row.pass_tax,
      pass_mingla_fee: row.pass_mingla_fee,
      pass_service_fee: row.pass_service_fee,
    },
    region: "GB",
    currency: "GBP",
    effectiveTakeRateBps: row.effective_take_rate_bps,
    takeRateSource: row.take_rate_source,
    serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
  }).buyerSubtotalCents;
}

/** The smallest base whose charge (per `charge`) reaches `floor`. */
function boundaryBase(floor: number, charge: (base: number) => number): number {
  let base = 1;
  while (charge(base) < floor) base++;
  return base;
}

Deno.test("#3645 C: the refusal code is the one the clients read", () => {
  assertEquals(CHECKOUT_BELOW_PROVIDER_MINIMUM, "checkout_below_provider_minimum");
});

for (const [currency, floor] of FLOORS) {
  Deno.test(`#3645 C: ${currency} floor-1 is refused, floor and floor+1 are not`, () => {
    assertEquals(ticketProviderMinimum(floor - 1, currency), {
      minCents: floor,
      currency,
    });
    assertEquals(ticketProviderMinimum(1, currency), { minCents: floor, currency });
    assertEquals(ticketProviderMinimum(floor, currency), null);
    assertEquals(ticketProviderMinimum(floor + 1, currency), null);
  });
}

Deno.test("#3645 C: a free, negative or non-numeric charge has no floor", () => {
  for (const [currency] of FLOORS) {
    assertEquals(ticketProviderMinimum(0, currency), null);
    assertEquals(ticketProviderMinimum(-1, currency), null);
    assertEquals(ticketProviderMinimum(-10_000, currency), null);
    assertEquals(ticketProviderMinimum(Number.NaN, currency), null);
  }
});

Deno.test("#3645 C: a lowercase or padded currency is read and answered upper-case", () => {
  assertEquals(ticketProviderMinimum(9_999, "ngn"), { minCents: 10_000, currency: "NGN" });
  assertEquals(ticketProviderMinimum(29, " gbp "), { minCents: 30, currency: "GBP" });
  assertEquals(ticketProviderMinimum(49, "usd"), { minCents: 50, currency: "USD" });
});

Deno.test("#3645 C: a currency with no known floor is left open, not guessed", () => {
  assertEquals(ticketProviderMinimum(1, "BGN"), null);
  assertEquals(ticketProviderMinimum(1, "bgn"), null);
  assertEquals(ticketProviderMinimum(1, ""), null);
  assertEquals(
    ticketCreateProviderMinimum({
      provider: "stripe",
      baseCents: 1,
      pricing: pricing({ pricing_currency: "BGN" }),
      chargeCurrency: "BGN",
      serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
    }),
    null,
  );
});

Deno.test("#3645 C: ticketFloorChargeCents adds config VAT for Paystack only", () => {
  // Paystack, tax passed: subtotal + VAT (what Paystack is initialized with).
  assertEquals(
    ticketFloorChargeCents({
      provider: "paystack",
      buyerSubtotalCents: 9_400,
      vatRateBps: 750,
      passTax: true,
    }),
    computeConfigVat(9_400, 750, true).buyerTotalCents,
  );
  // Paystack, tax absorbed: the buyer is charged the subtotal.
  assertEquals(
    ticketFloorChargeCents({
      provider: "paystack",
      buyerSubtotalCents: 9_400,
      vatRateBps: 750,
      passTax: false,
    }),
    9_400,
  );
  // Paystack, no VAT rate: nothing added.
  assertEquals(
    ticketFloorChargeCents({
      provider: "paystack",
      buyerSubtotalCents: 9_400,
      vatRateBps: null,
      passTax: true,
    }),
    9_400,
  );
  // Stripe: the pre-tax subtotal, whatever the VAT row says.
  assertEquals(
    ticketFloorChargeCents({
      provider: "stripe",
      buyerSubtotalCents: 25,
      vatRateBps: 2_000,
      passTax: true,
    }),
    25,
  );
});

Deno.test("#3645 C: Paystack VAT that lifts a sub-floor subtotal to the floor is not refused", () => {
  const vatRow = pricing({ pass_tax: true, vat_rate_bps: 750 });
  const withVat = (base: number) =>
    computeConfigVat(subtotalOf(base, vatRow), 750, true).buyerTotalCents;
  const lifted = boundaryBase(10_000, withVat);
  // The base (= subtotal, fees absorbed) is below the floor; VAT lifts it.
  assert(lifted < 10_000, `boundary ${lifted} is not below the floor`);
  assert(withVat(lifted) >= 10_000);
  assert(withVat(lifted - 1) < 10_000);
  const check = (base: number, row: TicketFloorPricingRow) =>
    ticketCreateProviderMinimum({
      provider: "paystack",
      baseCents: base,
      pricing: row,
      chargeCurrency: "NGN",
      serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
    });
  assertEquals(check(lifted, vatRow), null);
  assertEquals(check(lifted - 1, vatRow), { minCents: 10_000, currency: "NGN" });
  // The same base with VAT absorbed stays below the floor: refused.
  assertEquals(check(lifted, pricing({ pass_tax: false, vat_rate_bps: 750 })), {
    minCents: 10_000,
    currency: "NGN",
  });
});

for (const [provider, currency, floor] of [
  ["paystack", "NGN", 10_000],
  ["stripe", "GBP", 30],
  ["stripe", "USD", 50],
  ["stripe", "EUR", 50],
] as const) {
  Deno.test(`#3645 C: ${provider} ${currency} passed fees cross the floor, absorbed fees do not`, () => {
    const passed = pricing({
      pass_mingla_fee: true,
      pass_service_fee: true,
      pricing_currency: currency,
    });
    const absorbed = pricing({ pricing_currency: currency });
    const base = boundaryBase(floor, (b) => subtotalOf(b, passed));
    assert(base < floor, `boundary ${base} is not below the ${currency} floor`);
    assert(subtotalOf(base, passed) >= floor);
    assert(subtotalOf(base - 1, passed) < floor);
    const check = (b: number, row: TicketFloorPricingRow) =>
      ticketCreateProviderMinimum({
        provider,
        baseCents: b,
        pricing: row,
        chargeCurrency: currency,
        serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
      });
    assertEquals(check(base, passed), null);
    assertEquals(check(base - 1, passed), { minCents: floor, currency });
    assertEquals(check(base, absorbed), { minCents: floor, currency });
    assertEquals(check(floor, absorbed), null);
    assertEquals(check(floor - 1, absorbed), { minCents: floor, currency });
  });
}

Deno.test("#3645 C: Stripe compares the pre-tax subtotal, never a VAT-lifted one", () => {
  // 25p + 20% VAT would be 30p; Stripe's floor is compared before tax.
  const row = pricing({
    pass_tax: true,
    vat_rate_bps: 2_000,
    pricing_currency: "GBP",
  });
  const check = (b: number) =>
    ticketCreateProviderMinimum({
      provider: "stripe",
      baseCents: b,
      pricing: row,
      chargeCurrency: "GBP",
      serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
    });
  assertEquals(check(25), { minCents: 30, currency: "GBP" });
  assertEquals(check(29), { minCents: 30, currency: "GBP" });
  assertEquals(check(30), null);
});

Deno.test("#3645 C: the create check never refuses a free, negative or NaN base", () => {
  for (const baseCents of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    for (const provider of ["paystack", "stripe"] as const) {
      assertEquals(
        ticketCreateProviderMinimum({
          provider,
          baseCents,
          pricing: pricing({ pass_mingla_fee: true, pass_service_fee: true }),
          chargeCurrency: provider === "paystack" ? "NGN" : "GBP",
          serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
        }),
        null,
        `${provider} ${baseCents}`,
      );
    }
  }
});

Deno.test("#3645 C: the create check reads a lowercase charge currency", () => {
  assertEquals(
    ticketCreateProviderMinimum({
      provider: "stripe",
      baseCents: 10,
      pricing: pricing({ pricing_currency: "gbp" }),
      chargeCurrency: "gbp",
      serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
    }),
    { minCents: 30, currency: "GBP" },
  );
});

Deno.test("#3645 C: the refusal log carries no buyer identity", () => {
  const original = console.warn;
  const seen: unknown[][] = [];
  console.warn = (...args: unknown[]) => {
    seen.push(args);
  };
  try {
    logTicketFloorRefusal({
      eventId: "event-1",
      provider: "paystack",
      baseCents: 5_000,
      minimum: { minCents: 10_000, currency: "NGN" },
      hasDiscount: true,
    });
  } finally {
    console.warn = original;
  }
  assertEquals(seen.length, 1);
  assertEquals(seen[0][0], "[ticket-checkout-create] checkout_below_provider_minimum");
  assertEquals(seen[0][1], {
    eventId: "event-1",
    provider: "paystack",
    currency: "NGN",
    baseCents: 5_000,
    minCents: 10_000,
    hasDiscount: true,
  });
});

// Issue #3645 (PR #4652 review) — the floor refuses only a session read and
// found with no provider link; every failure to read answers false.
type LinkAnswer = { data: unknown; error: unknown } | "throw" | "reject";

function linkClient(answer: LinkAnswer) {
  const seen: { table?: string; columns?: string; eq?: [string, unknown] } = {};
  const client = {
    from(table: string) {
      if (answer === "throw") throw new Error("from failed");
      seen.table = table;
      const query = {
        select(columns: string) {
          seen.columns = columns;
          return query;
        },
        eq(column: string, value: unknown) {
          seen.eq = [column, value];
          return query;
        },
        maybeSingle() {
          return answer === "reject"
            ? Promise.reject(new Error("read failed"))
            : Promise.resolve(answer);
        },
      };
      return query;
    },
  };
  return { client, seen };
}

const UNLINKED_ROW = {
  order_id: null,
  provider_attempt_id: null,
  stripe_payment_intent_id: null,
  stripe_checkout_session_id: null,
};

Deno.test("#3645 C guard: an unlinked session row answers true, read by id with the four columns", async () => {
  const { client, seen } = linkClient({ data: UNLINKED_ROW, error: null });
  assertEquals(await sessionHasNoProviderLink(client, "session-1"), true);
  assertEquals(seen.table, "ticket_checkout_sessions");
  assertEquals(
    seen.columns?.split(",").map((c) => c.trim()).sort(),
    ["order_id", "provider_attempt_id", "stripe_checkout_session_id", "stripe_payment_intent_id"],
  );
  assertEquals(seen.eq, ["id", "session-1"]);
});

for (const field of Object.keys(UNLINKED_ROW)) {
  Deno.test(`#3645 C guard: ${field} set answers false`, async () => {
    const { client } = linkClient({
      data: { ...UNLINKED_ROW, [field]: "linked-value" },
      error: null,
    });
    assertEquals(await sessionHasNoProviderLink(client, "session-1"), false);
  });
}

for (
  const [label, answer] of [
    ["a read error", { data: UNLINKED_ROW, error: { message: "down" } }],
    ["no row", { data: null, error: null }],
    ["a non-object row", { data: "row", error: null }],
    ["a client that throws", "throw"],
    ["a read that rejects", "reject"],
  ] as Array<[string, LinkAnswer]>
) {
  Deno.test(`#3645 C guard: ${label} answers false (never refuse on a guess)`, async () => {
    const { client } = linkClient(answer);
    assertEquals(await sessionHasNoProviderLink(client, "session-1"), false);
  });
}
