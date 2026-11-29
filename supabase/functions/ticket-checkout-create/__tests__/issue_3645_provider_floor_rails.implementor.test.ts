// Issue #3645 (bundle C) — the provider-floor check on every rail and shape the
// create handler takes: the two Paystack refusals that keep winning (no VAT
// country, old native binary), native Paystack and native Stripe, door pay,
// Stripe's pre-tax rule, the Stripe charge currency (pricing_currency, not the
// session currency), installment deposits, the contract-v2 bound total,
// a replayed create and a basket without a capped discount.
// Harness: the issue_3645_provider_floor_checkout fake, made configurable.
// Fails on revert: dropping `vatCountryMissing` from the skip turns the 409
// into a 422; dropping the native/host_v1 arm turns the 426 into a 422;
// reading the session currency instead of pricing_currency flips both
// currency cases; reading the session total instead of the bound total flips
// both v2 cases.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  createTicketCheckoutCreateHandler,
  type TicketCheckoutCreateDeps,
} from "../index.ts";
import {
  computeBuyerSubtotal,
  computeConfigVat,
  MINGLA_SERVICE_FEE_BPS,
} from "../../_shared/allInPricingEngine.ts";

const EVENT_ID = "10000000-0000-4000-8000-00000003645d";
const TIER_ID = "20000000-0000-4000-8000-00000003645d";
const SESSION_ID = "30000000-0000-4000-8000-00000003645d";
const DOOR_CODE_ID = "50000000-0000-4000-8000-00000003645d";
const ATTEMPT_ID = "60000000-0000-4000-8000-00000003645d";
const DOOR_CODE = "ABCD2345";
const FLOOR_REFUSAL = "checkout_below_provider_minimum";

type Rail = "paystack" | "stripe";
type Row = Record<string, unknown>;
type DbResult = {
  data?: unknown;
  error?: { message: string } | null;
  count?: number;
};

const PAYSTACK_ROW: Row = {
  payment_provider: "paystack",
  payment_country: "NG",
  pricing_currency: "NGN",
  pass_tax: true,
  pass_mingla_fee: true,
  pass_service_fee: true,
  pricing_region: "NG",
  effective_take_rate_bps: 150,
  take_rate_source: "platform_default",
  paystack_subaccount_code: "ACCT_fixture",
  vat_rate_bps: 750,
  venue_tax_address: null,
  stripe_account_id: null,
};

const STRIPE_ROW: Row = {
  payment_provider: "stripe",
  payment_country: "GB",
  pricing_currency: "GBP",
  pass_tax: false,
  pass_mingla_fee: true,
  pass_service_fee: true,
  pricing_region: "GB",
  effective_take_rate_bps: 150,
  take_rate_source: "platform_default",
  vat_rate_bps: null,
  venue_tax_address: null,
  stripe_account_id: "acct_floor_fixture",
  pricing_locked: false,
};

/** What each arm charges for a base and row, from the handler's own engine. */
function chargeOf(rail: Rail, base: number, rowOverrides: Row = {}): number {
  const row = { ...(rail === "paystack" ? PAYSTACK_ROW : STRIPE_ROW), ...rowOverrides };
  const subtotal = computeBuyerSubtotal({
    baseCents: base,
    switches: {
      pass_tax: row.pass_tax as boolean,
      pass_mingla_fee: row.pass_mingla_fee as boolean,
      pass_service_fee: row.pass_service_fee as boolean,
    },
    region: rail === "paystack" ? "NG" : "GB",
    currency: String(row.pricing_currency),
    effectiveTakeRateBps: row.effective_take_rate_bps as number,
    takeRateSource: "platform_default",
    serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
  }).buyerSubtotalCents;
  return rail === "paystack"
    ? computeConfigVat(subtotal, row.vat_rate_bps as number, row.pass_tax as boolean)
      .buyerTotalCents
    : subtotal;
}

function floorBase(rail: Rail, floor: number): number {
  let base = 1;
  while (chargeOf(rail, base) < floor) base++;
  return base;
}

const NGN_AT_FLOOR = floorBase("paystack", 10_000);
const GBP_AT_FLOOR = floorBase("stripe", 30);

interface Scenario {
  rail: Rail;
  /** The base the session (or the v2 bind) carries. */
  totalCents: number;
  row?: Row;
  session?: Row;
  cappedDiscount?: boolean;
  door?: { totalCents: number };
  /** Contract v2: the bind answers this total (the session keeps its own). */
  v2BoundTotalCents?: number;
  quote?: Row;
}

class FakeQuery implements PromiseLike<DbResult> {
  private action = "select";
  private columns = "";
  private payload: Record<string, unknown> | null = null;
  constructor(
    private readonly db: FakeServiceClient,
    private readonly table: string,
  ) {}
  select(columns: string, options?: { count?: string; head?: boolean }): this {
    this.action = options?.head ? "head" : "select";
    this.columns = columns;
    return this;
  }
  update(payload: Record<string, unknown>): this {
    this.action = "update";
    this.payload = payload;
    return this;
  }
  eq(_c: string, _v: unknown): this {
    return this;
  }
  gt(_c: string, _v: unknown): this {
    return this;
  }
  in(_c: string, _v: unknown[]): this {
    return this;
  }
  is(_c: string, _v: unknown): this {
    return this;
  }
  maybeSingle(): Promise<DbResult> {
    return Promise.resolve(
      this.db.execute(this.table, this.action, this.payload, true, this.columns),
    );
  }
  then<TResult1 = DbResult, TResult2 = never>(
    onfulfilled?:
      | ((value: DbResult) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(
      this.db.execute(this.table, this.action, this.payload, false),
    ).then(onfulfilled, onrejected);
  }
}

class FakeServiceClient {
  readonly rpcs: string[] = [];
  readonly updates: Array<Record<string, unknown>> = [];
  constructor(readonly s: Scenario) {}

  from(table: string): FakeQuery {
    return new FakeQuery(this, table);
  }

  private sessionData(): Row {
    const s = this.s;
    return {
      checkoutSessionId: SESSION_ID,
      totalCents: s.totalCents,
      currency: s.rail === "paystack" ? "NGN" : "GBP",
      stripeAccountId: s.rail === "paystack" ? null : STRIPE_ROW.stripe_account_id,
      installmentSchedule: null,
      ...(s.cappedDiscount === false ? {} : {
        discounts: [{
          discountId: "40000000-0000-4000-8000-00000003645d",
          kind: "code",
          name: "Big code",
          code: "BIG",
          amountMinor: 1_000,
          limited: true,
        }],
      }),
      ...(s.session ?? {}),
    };
  }

  async rpc(name: string, _args: Record<string, unknown>): Promise<DbResult> {
    this.rpcs.push(name);
    switch (name) {
      case "issue_2101_ticket_checkout_access_decision":
        return { data: "allowed_unrestricted", error: null };
      case "biz_ticket_checkout_create_session":
      case "issue_4271_door_checkout_create_session":
        return { data: this.sessionData(), error: null };
      case "issue_4271_door_pay_code_link_session":
        return { data: "linked", error: null };
      case "issue_3859_resolve_checkout_attempt":
        return { data: null, error: null };
      case "issue_3859_bind_checkout_contract":
        return {
          data: { totalCents: this.s.v2BoundTotalCents, installmentSchedule: null },
          error: null,
        };
      case "resolve_event_pricing_inputs":
        return {
          data: [{
            ...(this.s.rail === "paystack" ? PAYSTACK_ROW : STRIPE_ROW),
            ...(this.s.row ?? {}),
          }],
          error: null,
        };
      case "issue_4624_extend_discount_hold":
        return { data: 1, error: null };
      // A Stripe create that passes the floor stops here with a 409, before
      // any Stripe object exists.
      case "issue_1930_claim_ticket_provider_attempt":
        return { data: null, error: { message: "fixture_stops_here" } };
      case "issue_3872_ticket_quote":
        if (this.s.quote) return { data: this.s.quote, error: null };
        break;
      case "issue_3872_code_attempt":
        return { data: true, error: null };
      case "issue_2579_record_checkout_refusal":
        return { data: null, error: null };
    }
    throw new Error(`unexpected RPC ${name}`);
  }

  execute(
    table: string,
    action: string,
    payload: Record<string, unknown> | null,
    single: boolean,
    columns = "",
  ): DbResult {
    if (table === "event_dates" && action === "head") return { count: 1, error: null };
    if (table === "ticket_checkout_session_event_dates" && action === "head") {
      return { count: 0, error: null };
    }
    if (table === "door_pay_codes" && action === "select" && single) {
      if (!this.s.door) return { data: null, error: null };
      return {
        data: {
          id: DOOR_CODE_ID,
          code: DOOR_CODE,
          event_id: EVENT_ID,
          event_date_id: null,
          lines: [{ ticketTypeId: TIER_ID, quantity: 1 }],
          status: "opened",
          expires_at: new Date(Date.now() + 60 * 60_000).toISOString(),
          total_cents: this.s.door.totalCents,
        },
        error: null,
      };
    }
    if (table === "events" && action === "select") {
      return {
        data: {
          event_type: "event",
          bookings_closed: false,
          booking_deadline: null,
          is_multi_date: false,
          is_recurring: false,
          multi_date_pricing_mode: "per_day",
          brands: { payout_hold_cutover_at: null, default_currency: "gbp" },
        },
        error: null,
      };
    }
    // The floor's provider-link read: an unlinked session.
    if (
      table === "ticket_checkout_sessions" && action === "select" && single &&
      columns.includes("provider_attempt_id")
    ) {
      return {
        data: {
          order_id: null,
          provider_attempt_id: null,
          stripe_payment_intent_id: null,
          stripe_checkout_session_id: null,
        },
        error: null,
      };
    }
    if (table === "ticket_checkout_sessions" && action === "select" && single) {
      // The v2 contract read; the Paystack expiry read finds no expires_at.
      return {
        data: {
          created_at: new Date().toISOString(),
          multi_date_pricing_mode_snapshot: null,
        },
        error: null,
      };
    }
    if (table === "ticket_checkout_sessions" && action === "update" && payload) {
      this.updates.push(payload);
      return { data: null, error: null };
    }
    throw new Error(`unexpected query ${table}/${action}/${single}`);
  }

  released(): boolean {
    return this.updates.some((u) =>
      u.status === "failed" && u.failure_reason === FLOOR_REFUSAL
    );
  }
}

type InitializeInput = Parameters<
  TicketCheckoutCreateDeps["paystackInitializeTransaction"]
>[0];

function harness(s: Scenario) {
  const db = new FakeServiceClient(s);
  const initialized: InitializeInput[] = [];
  const handler = createTicketCheckoutCreateHandler({
    userIdFromAuthHeader: async () => null,
    serviceClient: () => db as never,
    paystackInitializeTransaction: async (input: InitializeInput) => {
      initialized.push(input);
      return {
        authorization_url: "https://synthetic.invalid/authorize",
        access_code: "a",
        reference: String(input.reference),
      };
    },
  });
  return { db, initialized, handler };
}

function createBody(
  rail: Rail,
  extra: Row = {},
): Row {
  return {
    eventId: EVENT_ID,
    buyer: {
      name: "Floor Buyer",
      email: "buyer@example.com",
      phone: rail === "paystack" ? "+2348012345678" : "+447700900123",
      marketingOptIn: false,
    },
    lines: [{ ticketTypeId: TIER_ID, quantity: 1 }],
    idempotencyKey: `i3645-floor-rails-${rail}`,
    surface: "web",
    ...extra,
  };
}

const post = (body: Row) =>
  new Request("https://edge.test/ticket-checkout-create", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer fixture" },
    body: JSON.stringify(body),
  });

function quoteFixture(rail: Rail, dueTodayNetCents: number, schedule: Row | null = null) {
  return {
    currency: rail === "paystack" ? "NGN" : "GBP",
    lines: [],
    listSubtotalCents: dueTodayNetCents,
    discountCents: 0,
    netSubtotalCents: Number(schedule?.fullPriceCents ?? dueTodayNetCents),
    dueTodayNetCents,
    dueTodayListCents: dueTodayNetCents,
    installmentSchedule: schedule,
    discounts: [],
    codeOutcome: null,
    notices: [],
    quoteDigest: "a".repeat(32),
    quoteListDigest: "b".repeat(32),
  };
}

const quoteBody = (rail: Rail) => ({ ...createBody(rail), mode: "quote" });

/** Records every outbound fetch and fails it. */
async function withRecordedFetch<T>(run: (fetched: string[]) => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const fetched: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL) => {
    fetched.push(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    return Promise.reject(new Error("fetch_blocked_by_test"));
  }) as typeof fetch;
  try {
    return await run(fetched);
  } finally {
    globalThis.fetch = realFetch;
  }
}

/** Stripe's web arm needs a valid web origin before the claim. */
async function withWebOrigin<T>(run: () => Promise<T>): Promise<T> {
  const previous = Deno.env.get("BUSINESS_WEB_ORIGIN");
  Deno.env.set("BUSINESS_WEB_ORIGIN", "https://business.example.test");
  try {
    return await run();
  } finally {
    if (previous === undefined) Deno.env.delete("BUSINESS_WEB_ORIGIN");
    else Deno.env.set("BUSINESS_WEB_ORIGIN", previous);
  }
}

async function call(h: ReturnType<typeof harness>, body: Row) {
  const response = await h.handler(post(body));
  const json = await response.json();
  return { status: response.status, json };
}

function assertFloorRefusal(
  result: { status: number; json: Row },
  minCents: number,
  currency: string,
) {
  assertEquals(result.status, 422, JSON.stringify(result.json));
  assertEquals(result.json, { error: FLOOR_REFUSAL, minCents, currency });
}

/** Passed the floor: a Stripe create reaches the claim and stops at its 409. */
function assertStripePassedFloor(
  h: ReturnType<typeof harness>,
  result: { status: number; json: Row },
) {
  assertEquals(result.status, 409, JSON.stringify(result.json));
  assert(result.json.error !== FLOOR_REFUSAL);
  assert(h.db.rpcs.includes("issue_1930_claim_ticket_provider_attempt"));
  assertEquals(h.db.released(), false);
}

// ---------------------------------------------------------------- 1. no VAT

for (
  const [label, row] of [
    ["vat_country_missing flag", { vat_country_missing: true }],
    ["no payment country (older RPC shape)", { payment_country: null }],
  ] as const
) {
  Deno.test(`#3645 C 1: Paystack with ${label}, below floor: 409 brand_setup_incomplete, not 422`, async () => {
    const h = harness({ rail: "paystack", totalCents: 5_000, row });
    const result = await call(h, createBody("paystack"));
    assertEquals(result.status, 409, JSON.stringify(result.json));
    assertEquals(result.json, { error: "brand_setup_incomplete" });
    assertEquals(h.initialized.length, 0);
    assertEquals(h.db.released(), false);
    assertEquals(h.db.updates.some((u) => u.status === "failed"), false);
  });

  Deno.test(`#3645 C 1: Paystack with ${label}: the quote still fails as today`, async () => {
    const h = harness({
      rail: "paystack",
      totalCents: 0,
      row,
      cappedDiscount: false,
      quote: quoteFixture("paystack", 5_000),
    });
    const result = await call(h, quoteBody("paystack"));
    assertEquals(result.status, 409, JSON.stringify(result.json));
    assertEquals(result.json, {
      error: "checkout_quote_failed",
      detail: "brand_setup_incomplete",
    });
  });
}

// ------------------------------------------------------ 2. old native binary

Deno.test("#3645 C 2: native Paystack without host_v1, below floor: 426 upgrade_required, not 422", async () => {
  const h = harness({ rail: "paystack", totalCents: 5_000 });
  const result = await call(h, createBody("paystack", { surface: "native" }));
  assertEquals(result.status, 426, JSON.stringify(result.json));
  assertEquals(result.json, {
    error: "upgrade_required",
    requiredReturnContract: "host_v1",
  });
  assertEquals(h.initialized.length, 0);
  assertEquals(h.db.released(), false);
});

// ------------------------------------------------- 3. native, current binary

Deno.test("#3645 C 3: native Paystack with host_v1, below floor: 422", async () => {
  const h = harness({ rail: "paystack", totalCents: 5_000 });
  const result = await call(
    h,
    createBody("paystack", { surface: "native", returnContract: "host_v1" }),
  );
  assertFloorRefusal(result, 10_000, "NGN");
  assertEquals(h.initialized.length, 0);
  assert(h.db.released());
});

Deno.test("#3645 C 3: native Stripe below floor: 422, no claim, no fetch", async () => {
  await withRecordedFetch(async (fetched) => {
    const h = harness({ rail: "stripe", totalCents: 20 });
    const result = await call(h, createBody("stripe", { surface: "native" }));
    assertFloorRefusal(result, 30, "GBP");
    assertEquals(h.db.rpcs.includes("issue_1930_claim_ticket_provider_attempt"), false);
    assertEquals(h.db.rpcs.includes("issue_4624_extend_discount_hold"), false);
    assertEquals(fetched, []);
    assert(h.db.released());
  });
});

// --------------------------------------------------------------- 4. door pay

const doorBody = (rail: Rail) => ({
  doorCode: DOOR_CODE,
  eventId: EVENT_ID,
  purchaseTermsAccepted: true,
  buyer: createBody(rail).buyer,
});

Deno.test("#3645 C 4: Paystack door pay below floor: 422, no initialize", async () => {
  const base = 5_000;
  const h = harness({
    rail: "paystack",
    totalCents: base,
    door: { totalCents: chargeOf("paystack", base) },
  });
  const result = await call(h, doorBody("paystack"));
  assertFloorRefusal(result, 10_000, "NGN");
  assert(h.db.rpcs.includes("issue_4271_door_checkout_create_session"));
  assertEquals(h.initialized.length, 0);
  assertEquals(h.db.rpcs.includes("issue_4624_extend_discount_hold"), false);
  assert(h.db.released());
});

Deno.test("#3645 C 4: Paystack door pay at the floor is unchanged: initialize, with the code's return", async () => {
  const h = harness({
    rail: "paystack",
    totalCents: NGN_AT_FLOOR,
    door: { totalCents: chargeOf("paystack", NGN_AT_FLOOR) },
  });
  const result = await call(h, doorBody("paystack"));
  assertEquals(result.status, 200, JSON.stringify(result.json));
  assertEquals(result.json.kind, "requires_paystack_redirect");
  assertEquals(h.initialized.length, 1);
  assertEquals(h.initialized[0].amountSubunits, chargeOf("paystack", NGN_AT_FLOOR));
  assert(String(h.initialized[0].callbackUrl).includes(`/pay/door/${DOOR_CODE}`));
  assertEquals(h.db.released(), false);
});

Deno.test("#3645 C 4: Stripe door pay below floor: 422, no claim", async () => {
  await withRecordedFetch(async (fetched) => {
    const h = harness({
      rail: "stripe",
      totalCents: 20,
      door: { totalCents: chargeOf("stripe", 20) },
    });
    const result = await call(h, doorBody("stripe"));
    assertFloorRefusal(result, 30, "GBP");
    assertEquals(h.db.rpcs.includes("issue_1930_claim_ticket_provider_attempt"), false);
    assertEquals(fetched, []);
  });
});

Deno.test("#3645 C 4: Stripe door pay at the floor is unchanged: reaches the claim", async () => {
  await withWebOrigin(() =>
    withRecordedFetch(async () => {
      const h = harness({
        rail: "stripe",
        totalCents: GBP_AT_FLOOR,
        door: { totalCents: chargeOf("stripe", GBP_AT_FLOOR) },
      });
      assertStripePassedFloor(h, await call(h, doorBody("stripe")));
    })
  );
});

// ------------------------------------------------- 5. Stripe pre-tax rule

const TAXED_STRIPE: Row = {
  pass_tax: true,
  pass_mingla_fee: false,
  pass_service_fee: false,
  vat_rate_bps: 2_000,
};

Deno.test("#3645 C 5: Stripe passing tax, 25p pre-tax (30p with 20% VAT): 422", async () => {
  await withRecordedFetch(async (fetched) => {
    const h = harness({ rail: "stripe", totalCents: 25, row: TAXED_STRIPE });
    assertFloorRefusal(await call(h, createBody("stripe")), 30, "GBP");
    assertEquals(fetched, []);
  });
});

Deno.test("#3645 C 5: Stripe passing tax: the quote agrees (providerMinimum at 25p, none at 30p)", async () => {
  const below = harness({
    rail: "stripe",
    totalCents: 0,
    row: TAXED_STRIPE,
    cappedDiscount: false,
    quote: quoteFixture("stripe", 25),
  });
  const belowQuote = await call(below, quoteBody("stripe"));
  assertEquals(belowQuote.status, 200, JSON.stringify(belowQuote.json));
  assertEquals(belowQuote.json.providerMinimum, { minCents: 30, currency: "GBP" });
  const at = harness({
    rail: "stripe",
    totalCents: 0,
    row: TAXED_STRIPE,
    cappedDiscount: false,
    quote: quoteFixture("stripe", 30),
  });
  const atQuote = await call(at, quoteBody("stripe"));
  assertEquals(atQuote.status, 200, JSON.stringify(atQuote.json));
  assertEquals("providerMinimum" in atQuote.json, false);
});

// ----------------------------------------- 6. Stripe charge currency source

const ABSORBED: Row = { pass_mingla_fee: false, pass_service_fee: false };

Deno.test("#3645 C 6: session EUR, pricing GBP, 40 minor: the GBP floor (30) applies, so no refusal", async () => {
  await withWebOrigin(() =>
    withRecordedFetch(async () => {
      const h = harness({
        rail: "stripe",
        totalCents: 40,
        row: ABSORBED,
        session: { currency: "EUR" },
      });
      assertStripePassedFloor(h, await call(h, createBody("stripe")));
    })
  );
});

Deno.test("#3645 C 6: session GBP, pricing USD, 40 minor: the USD floor (50) refuses", async () => {
  const h = harness({
    rail: "stripe",
    totalCents: 40,
    row: { ...ABSORBED, pricing_currency: "USD", pricing_region: "US" },
    session: { currency: "GBP" },
  });
  assertFloorRefusal(await call(h, createBody("stripe")), 50, "USD");
});

// ------------------------------------------------------ 7. installment plan

function paystackPlan(deposit: number) {
  return {
    fullPriceCents: 1_000_000,
    depositCents: deposit,
    currency: "NGN",
    installments: [{
      ordinal: 1,
      pct: 100,
      amountCents: 1_000_000 - deposit,
      dueAt: "2027-03-01T12:00:00.000Z",
    }],
  };
}

Deno.test("#3645 C 7: Paystack plan, deposit below floor: 422 although the full price is far above", async () => {
  const h = harness({
    rail: "paystack",
    totalCents: 5_000,
    session: { installmentSchedule: paystackPlan(5_000) },
  });
  assertFloorRefusal(await call(h, createBody("paystack")), 10_000, "NGN");
  assertEquals(h.initialized.length, 0);
});

Deno.test("#3645 C 7: Paystack plan, deposit at floor: no refusal, the deposit is charged", async () => {
  const h = harness({
    rail: "paystack",
    totalCents: NGN_AT_FLOOR,
    session: { installmentSchedule: paystackPlan(NGN_AT_FLOOR) },
  });
  const result = await call(h, createBody("paystack"));
  assertEquals(result.status, 200, JSON.stringify(result.json));
  assertEquals(h.initialized.length, 1);
  assertEquals(h.initialized[0].amountSubunits, chargeOf("paystack", NGN_AT_FLOOR));
  assertEquals(
    (h.initialized[0].metadata as Record<string, unknown>).mingla_installment_plan_root,
    "true",
  );
});

Deno.test("#3645 C 7: Stripe plan, deposit below floor: 422 before any Stripe call", async () => {
  await withRecordedFetch(async (fetched) => {
    const h = harness({
      rail: "stripe",
      totalCents: 20,
      session: {
        installmentSchedule: {
          fullPriceCents: 10_000,
          depositCents: 20,
          currency: "GBP",
          installments: [{ ordinal: 1, pct: 100, amountCents: 9_980, dueAt: "2027-03-01T12:00:00.000Z" }],
        },
      },
    });
    assertFloorRefusal(await call(h, createBody("stripe")), 30, "GBP");
    assertEquals(fetched, []);
  });
});

Deno.test("#3645 C 7: Paystack plan quote: deposit below floor carries providerMinimum, at floor does not", async () => {
  const below = harness({
    rail: "paystack",
    totalCents: 0,
    cappedDiscount: false,
    quote: quoteFixture("paystack", 5_000, paystackPlan(5_000)),
  });
  const belowQuote = await call(below, quoteBody("paystack"));
  assertEquals(belowQuote.status, 200, JSON.stringify(belowQuote.json));
  assertEquals(belowQuote.json.providerMinimum, { minCents: 10_000, currency: "NGN" });
  assert(belowQuote.json.installmentChargeSchedule !== undefined);
  const at = harness({
    rail: "paystack",
    totalCents: 0,
    cappedDiscount: false,
    quote: quoteFixture("paystack", NGN_AT_FLOOR, paystackPlan(NGN_AT_FLOOR)),
  });
  const atQuote = await call(at, quoteBody("paystack"));
  assertEquals(atQuote.status, 200, JSON.stringify(atQuote.json));
  assertEquals("providerMinimum" in atQuote.json, false);
});

// ------------------------------------------------- 8. contract v2 bound total

function v2Body(rail: Rail): Row {
  return {
    ...createBody(rail),
    idempotencyKey: undefined,
    checkoutContractVersion: 2,
    checkoutAttemptId: ATTEMPT_ID,
    purchaseTermsAccepted: true,
    lines: [{ ticketTypeId: TIER_ID, quantity: 1, paymentPlanChoice: "full" }],
  };
}

function v2Session(totalCents: number): Row {
  return {
    totalCents,
    lineItems: [{
      ticketTypeId: TIER_ID,
      quantity: 1,
      unitPriceCents: totalCents,
      // The list price sits above any total the bind answers (a bound total
      // is the list after discounts), so the money truth stays valid.
      listUnitPriceCents: 1_000_000,
      totalCents,
    }],
  };
}

Deno.test("#3645 C 8: v2 bind answers a total below floor (session above): 422 on the bound total", async () => {
  const h = harness({
    rail: "paystack",
    totalCents: 1_000_000,
    session: v2Session(1_000_000),
    v2BoundTotalCents: 5_000,
  });
  const result = await call(h, v2Body("paystack"));
  assert(h.db.rpcs.includes("issue_3859_bind_checkout_contract"), JSON.stringify(result.json));
  assertFloorRefusal(result, 10_000, "NGN");
  assertEquals(h.initialized.length, 0);
  assert(h.db.released());
});

Deno.test("#3645 C 8: v2 bind answers a total at floor (session below): no refusal", async () => {
  const h = harness({
    rail: "paystack",
    totalCents: 5_000,
    session: v2Session(5_000),
    v2BoundTotalCents: NGN_AT_FLOOR,
  });
  const result = await call(h, v2Body("paystack"));
  assert(h.db.rpcs.includes("issue_3859_bind_checkout_contract"), JSON.stringify(result.json));
  assertEquals(result.status, 200, JSON.stringify(result.json));
  assertEquals(h.initialized.length, 1);
  assertEquals(h.initialized[0].amountSubunits, chargeOf("paystack", NGN_AT_FLOOR));
});

// ----------------------------------------------------------------- 9. replay

Deno.test("#3645 C 9: the same create sent again after a 422 is refused again, no provider call", async () => {
  await withRecordedFetch(async (fetched) => {
    for (const rail of ["paystack", "stripe"] as const) {
      const h = harness({ rail, totalCents: rail === "paystack" ? 5_000 : 20 });
      const body = createBody(rail);
      const first = await call(h, body);
      const second = await call(h, body);
      assertEquals(second, first);
      assertEquals(second.status, 422);
      assertEquals(h.initialized.length, 0);
      assertEquals(h.db.rpcs.includes("issue_1930_claim_ticket_provider_attempt"), false);
      assertEquals(
        h.db.rpcs.filter((n) => n === "biz_ticket_checkout_create_session").length,
        2,
      );
    }
    assertEquals(fetched, []);
  });
});

// ---------------------------------------------------- 10. no capped discount

for (const rail of ["paystack", "stripe"] as const) {
  Deno.test(`#3645 C 10: ${rail} basket with no capped discount, below floor: 422 and released`, async () => {
    const h = harness({
      rail,
      totalCents: rail === "paystack" ? 5_000 : 20,
      cappedDiscount: false,
    });
    const result = await call(h, createBody(rail));
    assertFloorRefusal(
      result,
      rail === "paystack" ? 10_000 : 30,
      rail === "paystack" ? "NGN" : "GBP",
    );
    assert(h.db.released());
    assertEquals(h.db.rpcs.includes("issue_4624_extend_discount_hold"), false);
    assertEquals(h.initialized.length, 0);
  });
}
