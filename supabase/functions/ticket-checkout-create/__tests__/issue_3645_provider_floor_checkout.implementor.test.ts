// Issue #3645 (bundle C) — the handler refuses a paid ticket basket whose
// charge, after its discounts, is under the provider minimum: in create mode
// before the capped-discount hold extend, any provider-attempt claim and any
// provider call (the session released at once); in quote mode the breakdown
// still answers and carries `providerMinimum`.
// Harness adapted from issue_3645_paystack_plan_checkout.test.ts (create) and
// issue_3872_quote_mode.implementor.test.ts (quote).
// Fails on revert: without the create check the Paystack case reaches
// initialize and the Stripe case reaches the claim RPC; without the quote field
// `providerMinimum` is absent.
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

const EVENT_ID = "10000000-0000-4000-8000-00000003645c";
const TIER_ID = "20000000-0000-4000-8000-00000003645c";
const SESSION_ID = "30000000-0000-4000-8000-00000003645c";

type Rail = "paystack" | "stripe";
type DbResult = {
  data?: unknown;
  error?: { message: string } | null;
  count?: number;
};
type Filter = [op: string, column: string, value: unknown];

const PAYSTACK_ROW = {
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

const STRIPE_ROW = {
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

/** What each arm charges for a base, from the same engine the handler uses. */
function chargeOf(rail: Rail, base: number): number {
  const row = rail === "paystack" ? PAYSTACK_ROW : STRIPE_ROW;
  const subtotal = computeBuyerSubtotal({
    baseCents: base,
    switches: {
      pass_tax: row.pass_tax,
      pass_mingla_fee: row.pass_mingla_fee,
      pass_service_fee: row.pass_service_fee,
    },
    region: rail === "paystack" ? "NG" : "GB",
    currency: row.pricing_currency,
    effectiveTakeRateBps: row.effective_take_rate_bps,
    takeRateSource: "platform_default",
    serviceFeeBps: MINGLA_SERVICE_FEE_BPS,
  }).buyerSubtotalCents;
  return rail === "paystack"
    ? computeConfigVat(subtotal, PAYSTACK_ROW.vat_rate_bps, true).buyerTotalCents
    : subtotal;
}

/** The smallest base whose charge reaches the floor. */
function floorBase(rail: Rail, floor: number): number {
  let base = 1;
  while (chargeOf(rail, base) < floor) base++;
  return base;
}

const NGN_BASE_AT_FLOOR = floorBase("paystack", 10_000);
const GBP_BASE_AT_FLOOR = floorBase("stripe", 30);

class FakeQuery implements PromiseLike<DbResult> {
  private action = "select";
  private columns = "";
  private payload: Record<string, unknown> | null = null;
  private readonly filters: Filter[] = [];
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
  eq(column: string, value: unknown): this {
    this.filters.push(["eq", column, value]);
    return this;
  }
  gt(column: string, value: unknown): this {
    this.filters.push(["gt", column, value]);
    return this;
  }
  in(column: string, value: unknown[]): this {
    this.filters.push(["in", column, value]);
    return this;
  }
  is(column: string, value: unknown): this {
    this.filters.push(["is", column, value]);
    return this;
  }
  maybeSingle(): Promise<DbResult> {
    return Promise.resolve(this.execute(true));
  }
  then<TResult1 = DbResult, TResult2 = never>(
    onfulfilled?:
      | ((value: DbResult) => TResult1 | PromiseLike<TResult1>)
      | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.execute(false)).then(onfulfilled, onrejected);
  }
  private execute(single: boolean): DbResult {
    return this.db.execute(
      this.table,
      this.action,
      this.payload,
      this.filters,
      single,
      this.columns,
    );
  }
}

class FakeServiceClient {
  readonly rpcs: string[] = [];
  readonly updates: Array<
    { table: string; payload: Record<string, unknown>; filters: Filter[] }
  > = [];
  quote: Record<string, unknown> | null = null;
  /**
   * What the floor's provider-link read (order_id, provider_attempt_id and
   * the two payment references) answers. Default: an unlinked session.
   */
  linkRow: Record<string, unknown> | null | "error" | "throw" = {
    order_id: null,
    provider_attempt_id: null,
    stripe_payment_intent_id: null,
    stripe_checkout_session_id: null,
  };
  linkReads = 0;

  constructor(
    readonly rail: Rail,
    readonly sessionTotalCents: number,
    readonly cappedDiscount: boolean,
  ) {}

  from(table: string): FakeQuery {
    return new FakeQuery(this, table);
  }

  async rpc(name: string, _args: Record<string, unknown>): Promise<DbResult> {
    this.rpcs.push(name);
    if (name === "issue_2101_ticket_checkout_access_decision") {
      return { data: "allowed_unrestricted", error: null };
    }
    if (name === "biz_ticket_checkout_create_session") {
      return {
        data: {
          checkoutSessionId: SESSION_ID,
          totalCents: this.sessionTotalCents,
          currency: this.rail === "paystack" ? "NGN" : "GBP",
          stripeAccountId: this.rail === "paystack"
            ? null
            : STRIPE_ROW.stripe_account_id,
          installmentSchedule: null,
          ...(this.cappedDiscount
            ? {
              discounts: [{
                discountId: "40000000-0000-4000-8000-00000003645c",
                kind: "code",
                name: "Big code",
                code: "BIG",
                amountMinor: 1_000,
                limited: true,
              }],
            }
            : {}),
        },
        error: null,
      };
    }
    if (name === "resolve_event_pricing_inputs") {
      return {
        data: [this.rail === "paystack" ? PAYSTACK_ROW : STRIPE_ROW],
        error: null,
      };
    }
    if (name === "issue_4624_extend_discount_hold") {
      return { data: 1, error: null };
    }
    // The Stripe at-floor case: the claim is reached and answers an error,
    // so the handler stops with a 409 before any Stripe object exists.
    if (name === "issue_1930_claim_ticket_provider_attempt") {
      return { data: null, error: { message: "fixture_stops_here" } };
    }
    if (name === "issue_3872_ticket_quote" && this.quote) {
      return { data: this.quote, error: null };
    }
    if (name === "issue_3872_code_attempt") return { data: true, error: null };
    if (name === "issue_2579_record_checkout_refusal") {
      return { data: null, error: null };
    }
    throw new Error(`unexpected RPC ${name}`);
  }

  execute(
    table: string,
    action: string,
    payload: Record<string, unknown> | null,
    filters: Filter[],
    single: boolean,
    columns = "",
  ): DbResult {
    if (table === "event_dates" && action === "head") {
      return { count: 1, error: null };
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
    if (
      table === "ticket_checkout_sessions" && action === "select" && single &&
      columns.includes("provider_attempt_id")
    ) {
      this.linkReads++;
      if (this.linkRow === "throw") throw new Error("link read failed");
      if (this.linkRow === "error") {
        return { data: null, error: { message: "down" } };
      }
      return { data: this.linkRow, error: null };
    }
    if (table === "ticket_checkout_sessions" && action === "select" && single) {
      return { data: null, error: null };
    }
    if (table === "ticket_checkout_sessions" && action === "update" && payload) {
      this.updates.push({ table, payload, filters: [...filters] });
      return { data: null, error: null };
    }
    throw new Error(`unexpected query ${table}/${action}/${single}`);
  }

  releaseUpdates() {
    return this.updates.filter((u) =>
      u.payload.status === "failed" &&
      u.payload.failure_reason === "checkout_below_provider_minimum"
    );
  }
}

type InitializeInput = Parameters<
  TicketCheckoutCreateDeps["paystackInitializeTransaction"]
>[0];

function harness(rail: Rail, sessionTotalCents: number, cappedDiscount = true) {
  const db = new FakeServiceClient(rail, sessionTotalCents, cappedDiscount);
  const initialized: InitializeInput[] = [];
  const deps: TicketCheckoutCreateDeps = {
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
  };
  return { db, initialized, handler: createTicketCheckoutCreateHandler(deps) };
}

function createRequest(rail: Rail): Request {
  return new Request("https://edge.test/ticket-checkout-create", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer fixture",
    },
    body: JSON.stringify({
      eventId: EVENT_ID,
      buyer: {
        name: "Floor Buyer",
        email: "buyer@example.com",
        phone: rail === "paystack" ? "+2348012345678" : "+447700900123",
        marketingOptIn: false,
      },
      lines: [{ ticketTypeId: TIER_ID, quantity: 1 }],
      idempotencyKey: `i3645-floor-${rail}`,
      surface: "web",
    }),
  });
}

function quoteRequest(rail: Rail): Request {
  return new Request("https://edge.test/ticket-checkout-create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      mode: "quote",
      eventId: EVENT_ID,
      buyer: {
        name: "Quote Buyer",
        email: "buyer@example.com",
        phone: rail === "paystack" ? "+2348012345678" : "+447700900123",
      },
      lines: [{ ticketTypeId: TIER_ID, quantity: 1 }],
      surface: "web",
    }),
  });
}

function quoteFixture(rail: Rail, dueTodayNetCents: number) {
  return {
    currency: rail === "paystack" ? "NGN" : "GBP",
    lines: [],
    listSubtotalCents: dueTodayNetCents + 1_000,
    discountCents: 1_000,
    netSubtotalCents: dueTodayNetCents,
    dueTodayNetCents,
    dueTodayListCents: dueTodayNetCents + 1_000,
    installmentSchedule: null,
    discounts: [],
    codeOutcome: null,
    notices: [],
    quoteDigest: "a".repeat(32),
    quoteListDigest: "b".repeat(32),
  };
}

/** Records every outbound fetch and fails it, so none can reach a provider. */
async function withRecordedFetch<T>(
  run: (fetched: string[]) => Promise<T>,
): Promise<T> {
  const realFetch = globalThis.fetch;
  const fetched: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL) => {
    fetched.push(
      typeof input === "string"
        ? input
        : input instanceof URL
        ? input.href
        : input.url,
    );
    return Promise.reject(new Error("fetch_blocked_by_test"));
  }) as typeof fetch;
  try {
    return await run(fetched);
  } finally {
    globalThis.fetch = realFetch;
  }
}

Deno.test("#3645 C fixture: the at-floor bases sit just above a refused base", () => {
  assert(chargeOf("paystack", NGN_BASE_AT_FLOOR) >= 10_000);
  assert(chargeOf("paystack", NGN_BASE_AT_FLOOR - 1) < 10_000);
  assert(NGN_BASE_AT_FLOOR < 10_000);
  assert(chargeOf("stripe", GBP_BASE_AT_FLOOR) >= 30);
  assert(chargeOf("stripe", GBP_BASE_AT_FLOOR - 1) < 30);
  assert(GBP_BASE_AT_FLOOR < 30);
});

for (const base of [5_000, NGN_BASE_AT_FLOOR - 1]) {
  Deno.test(`#3645 C Paystack create below the floor (base ${base}): 422, released, nothing provider-side`, async () => {
    const { db, initialized, handler } = harness("paystack", base);
    const response = await handler(createRequest("paystack"));
    const json = await response.json();
    assertEquals(response.status, 422, JSON.stringify(json));
    assertEquals(json, {
      error: "checkout_below_provider_minimum",
      minCents: 10_000,
      currency: "NGN",
    });
    assertEquals(initialized.length, 0);
    assertEquals(db.rpcs.includes("issue_4624_extend_discount_hold"), false);
    assertEquals(
      db.rpcs.includes("issue_1930_claim_ticket_provider_attempt"),
      false,
    );
    // No Paystack reference was persisted.
    assertEquals(
      db.updates.some((u) => u.payload.status === "awaiting_web_redirect"),
      false,
    );
    const released = db.releaseUpdates();
    assertEquals(released.length, 1);
    const release = released[0];
    assert(typeof release.payload.expires_at === "string");
    assert(
      Math.abs(Date.parse(String(release.payload.expires_at)) - Date.now()) <
        60_000,
      "the session expires now",
    );
    // The release is guarded: it never touches a session that may be paid.
    for (
      const filter of [
        ["eq", "id", SESSION_ID],
        ["is", "order_id", null],
        ["is", "stripe_payment_intent_id", null],
        ["is", "stripe_checkout_session_id", null],
        ["is", "provider_attempt_id", null],
      ] as Filter[]
    ) {
      assert(
        release.filters.some((f) =>
          f[0] === filter[0] && f[1] === filter[1] && f[2] === filter[2]
        ),
        `release is missing ${filter.join(" ")}`,
      );
    }
    // The refusal reaches the #2579 log like every other exit.
    assert(db.rpcs.includes("issue_2579_record_checkout_refusal"));
  });
}

Deno.test("#3645 C Paystack create at the floor proceeds to initialize with the all-in amount", async () => {
  const { db, initialized, handler } = harness("paystack", NGN_BASE_AT_FLOOR);
  const response = await handler(createRequest("paystack"));
  const json = await response.json();
  assertEquals(response.status, 200, JSON.stringify(json));
  assertEquals(json.kind, "requires_paystack_redirect");
  assertEquals(initialized.length, 1);
  assertEquals(
    initialized[0].amountSubunits,
    chargeOf("paystack", NGN_BASE_AT_FLOOR),
  );
  assert(initialized[0].amountSubunits >= 10_000);
  // The capped discount's hold was extended, as before this change.
  assert(db.rpcs.includes("issue_4624_extend_discount_hold"));
  assertEquals(db.releaseUpdates().length, 0);
});

Deno.test("#3645 C Paystack create well above the floor is unchanged", async () => {
  const { initialized, handler } = harness("paystack", 1_000_000, false);
  const response = await handler(createRequest("paystack"));
  assertEquals(response.status, 200);
  assertEquals(initialized.length, 1);
  assertEquals(initialized[0].amountSubunits, chargeOf("paystack", 1_000_000));
});

for (const base of [20, GBP_BASE_AT_FLOOR - 1]) {
  Deno.test(`#3645 C Stripe GBP create below the floor (base ${base}): 422, no claim, no fetch, no extend`, async () => {
    await withRecordedFetch(async (fetched) => {
      const { db, initialized, handler } = harness("stripe", base);
      const response = await handler(createRequest("stripe"));
      const json = await response.json();
      assertEquals(response.status, 422, JSON.stringify(json));
      assertEquals(json, {
        error: "checkout_below_provider_minimum",
        minCents: 30,
        currency: "GBP",
      });
      assertEquals(
        db.rpcs.includes("issue_1930_claim_ticket_provider_attempt"),
        false,
      );
      assertEquals(db.rpcs.includes("issue_4624_extend_discount_hold"), false);
      assertEquals(fetched, []);
      assertEquals(initialized.length, 0);
      // No application fee was persisted: the Stripe arm never started.
      assertEquals(
        db.updates.some((u) =>
          "stripe_application_fee_amount_cents" in u.payload
        ),
        false,
      );
      assertEquals(db.releaseUpdates().length, 1);
    });
  });
}

Deno.test("#3645 C Stripe GBP create at the floor passes the check and reaches the claim", async () => {
  const previous = Deno.env.get("BUSINESS_WEB_ORIGIN");
  Deno.env.set("BUSINESS_WEB_ORIGIN", "https://business.example.test");
  try {
    await withRecordedFetch(async (fetched) => {
      const { db, handler } = harness("stripe", GBP_BASE_AT_FLOOR);
      const response = await handler(createRequest("stripe"));
      const json = await response.json();
      // The fixture's claim answers an error, so the arm stops with 409.
      assertEquals(response.status, 409, JSON.stringify(json));
      assert(json.error !== "checkout_below_provider_minimum");
      assert(db.rpcs.includes("issue_4624_extend_discount_hold"));
      assert(db.rpcs.includes("issue_1930_claim_ticket_provider_attempt"));
      assertEquals(db.releaseUpdates().length, 0);
      assertEquals(fetched.filter((u) => u.includes("stripe.com")), []);
    });
  } finally {
    if (previous === undefined) Deno.env.delete("BUSINESS_WEB_ORIGIN");
    else Deno.env.set("BUSINESS_WEB_ORIGIN", previous);
  }
});

for (
  const [rail, below, atFloor, floor, currency] of [
    ["paystack", 5_000, NGN_BASE_AT_FLOOR, 10_000, "NGN"],
    ["stripe", 20, GBP_BASE_AT_FLOOR, 30, "GBP"],
  ] as const
) {
  Deno.test(`#3645 C ${rail} quote below the floor answers 200 with providerMinimum`, async () => {
    const { db, initialized, handler } = harness(rail, 0, false);
    db.quote = quoteFixture(rail, below);
    const response = await handler(quoteRequest(rail));
    const json = await response.json();
    assertEquals(response.status, 200, JSON.stringify(json));
    assertEquals(json.kind, "quote");
    assertEquals(json.providerMinimum, { minCents: floor, currency });
    // The breakdown is still there for the cart to show.
    assertEquals(json.subtotalCents, below);
    assertEquals(json.buyerTotalCents, chargeOf(rail, below));
    assertEquals(initialized.length, 0);
    assertEquals(db.rpcs.includes("biz_ticket_checkout_create_session"), false);
  });

  Deno.test(`#3645 C ${rail} quote at the floor has no providerMinimum`, async () => {
    const { db, handler } = harness(rail, 0, false);
    db.quote = quoteFixture(rail, atFloor);
    const response = await handler(quoteRequest(rail));
    const json = await response.json();
    assertEquals(response.status, 200, JSON.stringify(json));
    assertEquals("providerMinimum" in json, false);
  });

  Deno.test(`#3645 C ${rail} quote one below the floor base carries providerMinimum`, async () => {
    const { db, handler } = harness(rail, 0, false);
    db.quote = quoteFixture(rail, atFloor - 1);
    const json = await (await handler(quoteRequest(rail))).json();
    assertEquals(json.providerMinimum, { minCents: floor, currency });
  });

  Deno.test(`#3645 C ${rail} free quote (100% code) has no providerMinimum`, async () => {
    const { db, handler } = harness(rail, 0, false);
    db.quote = quoteFixture(rail, 0);
    const response = await handler(quoteRequest(rail));
    const json = await response.json();
    assertEquals(response.status, 200, JSON.stringify(json));
    assertEquals(json.buyerTotalCents, 0);
    assertEquals("providerMinimum" in json, false);
  });
}

// Issue #3645 (PR #4652 review) — the floor refuses only a session it read and
// found with no provider link. A provider-linked session (a replay of a
// checkout created before the floor existed) or an unreadable row continues
// on the existing path, unreleased, so a payment that may still settle is never
// orphaned by the refusal.
async function withWebOriginEnv<T>(run: () => Promise<T>): Promise<T> {
  const previous = Deno.env.get("BUSINESS_WEB_ORIGIN");
  Deno.env.set("BUSINESS_WEB_ORIGIN", "https://business.example.test");
  try {
    return await run();
  } finally {
    if (previous === undefined) Deno.env.delete("BUSINESS_WEB_ORIGIN");
    else Deno.env.set("BUSINESS_WEB_ORIGIN", previous);
  }
}

const UNLINKED = {
  order_id: null,
  provider_attempt_id: null,
  stripe_payment_intent_id: null,
  stripe_checkout_session_id: null,
};

for (
  const [field, value] of [
    ["provider_attempt_id", "70000000-0000-4000-8000-00000003645c"],
    ["stripe_payment_intent_id", "mingla_30000000-0000-4000-8000-00000003645c"],
    ["order_id", "80000000-0000-4000-8000-00000003645c"],
    ["stripe_checkout_session_id", "cs_test_prefloor"],
  ] as const
) {
  Deno.test(`#3645 C guard: Paystack below floor, session has ${field}: no 422, no release, the flow continues`, async () => {
    const { db, initialized, handler } = harness("paystack", 5_000);
    db.linkRow = { ...UNLINKED, [field]: value };
    const response = await handler(createRequest("paystack"));
    const json = await response.json();
    assert(json.error !== "checkout_below_provider_minimum", JSON.stringify(json));
    assertEquals(response.status, 200, JSON.stringify(json));
    assertEquals(json.kind, "requires_paystack_redirect");
    assertEquals(db.linkReads, 1);
    assertEquals(db.releaseUpdates().length, 0);
    assertEquals(db.updates.some((u) => u.payload.status === "failed"), false);
    assertEquals(initialized.length, 1);
  });

  Deno.test(`#3645 C guard: Stripe below floor, session has ${field}: no 422, no release, reaches the claim`, async () => {
    await withWebOriginEnv(async () => {
      const { db, handler } = harness("stripe", 20);
      db.linkRow = { ...UNLINKED, [field]: value };
      const response = await handler(createRequest("stripe"));
      const json = await response.json();
      assert(json.error !== "checkout_below_provider_minimum", JSON.stringify(json));
      // The fixture's claim answers an error: the arm's own 409.
      assertEquals(response.status, 409, JSON.stringify(json));
      assert(db.rpcs.includes("issue_1930_claim_ticket_provider_attempt"));
      assertEquals(db.linkReads, 1);
      assertEquals(db.releaseUpdates().length, 0);
    });
  });
}

for (
  const [label, linkRow] of [
    ["the read returns an error", "error"],
    ["the read throws", "throw"],
    ["no row is found", null],
  ] as const
) {
  Deno.test(`#3645 C guard: below floor and ${label}: no 422, no release, the flow continues`, async () => {
    const { db, initialized, handler } = harness("paystack", 5_000);
    db.linkRow = linkRow;
    const response = await handler(createRequest("paystack"));
    const json = await response.json();
    assert(json.error !== "checkout_below_provider_minimum", JSON.stringify(json));
    assertEquals(response.status, 200, JSON.stringify(json));
    assertEquals(db.linkReads, 1);
    assertEquals(db.releaseUpdates().length, 0);
    assertEquals(initialized.length, 1);
  });
}

Deno.test("#3645 C guard: an unlinked session below floor is read once, then refused", async () => {
  const { db, handler } = harness("paystack", 5_000);
  const response = await handler(createRequest("paystack"));
  assertEquals(response.status, 422);
  assertEquals(db.linkReads, 1);
  assertEquals(db.releaseUpdates().length, 1);
});

Deno.test("#3645 C guard: at or above the floor the session is not read for the floor", async () => {
  const { db, initialized, handler } = harness("paystack", NGN_BASE_AT_FLOOR);
  const response = await handler(createRequest("paystack"));
  assertEquals(response.status, 200);
  assertEquals(db.linkReads, 0);
  assertEquals(initialized.length, 1);
});

// Structural: the free path and every later provider-side step stay on the
// right side of the one create-path check.
const SRC = await Deno.readTextFile(new URL("../index.ts", import.meta.url));

Deno.test("#3645 C index.ts: the refusal sits after the free branch and before every provider step", () => {
  const checkAt = SRC.indexOf("const belowFloor = paystackRefusesFirst");
  const refuseAt = SRC.indexOf("error: CHECKOUT_BELOW_PROVIDER_MINIMUM,");
  const releaseAt = SRC.indexOf("CHECKOUT_BELOW_PROVIDER_MINIMUM,\n        );");
  assert(checkAt > 0, "create-path check missing");
  assert(refuseAt > checkAt, "422 refusal missing after the check");
  assert(releaseAt > checkAt && releaseAt < refuseAt, "release must precede the refusal");
  assertEquals(
    SRC.split("ticketCreateProviderMinimum({").length - 1,
    1,
    "exactly one create-path check",
  );
  const freeAt = SRC.indexOf("if (totalCents === 0) {");
  assert(freeAt > 0 && freeAt < checkAt, "the free branch must come first");
  for (
    const later of [
      "await extendCappedDiscountHold(",
      "claimTicketProviderAttempt(supabase, {",
      "deps.paystackInitializeTransaction({",
      "stripeWeb = stripeTicketCheckout();",
      "stripeWeb.checkout.sessions.create(",
      "stripe.paymentIntents.create(",
    ]
  ) {
    const at = SRC.indexOf(later, checkAt);
    assert(at > refuseAt, `${later} must run after the floor refusal`);
    // ...and no earlier copy of it in the create path runs before the check.
    const first = SRC.indexOf(later, freeAt);
    assertEquals(first, at, `${later} appears between the free branch and the check`);
  }
  // Every stripeTicketCheckout() create-path call is after the check (the
  // ones before it belong to quote tax and the stale-session sweep).
  let from = checkAt;
  let stripeCalls = 0;
  while ((from = SRC.indexOf("stripeTicketCheckout()", from + 1)) > 0) {
    stripeCalls++;
  }
  assert(stripeCalls >= 4, `expected the create-path Stripe calls, saw ${stripeCalls}`);
  assertEquals(
    SRC.slice(freeAt, checkAt).includes("stripeTicketCheckout()"),
    false,
    "a Stripe client is built between the free branch and the check",
  );
});

Deno.test("#3645 C index.ts: the provider-link guard decides the refusal, before the release", () => {
  const checkAt = SRC.indexOf("const belowFloor = paystackRefusesFirst");
  const guard = /const floorRefusable = belowFloor !== null &&\s*await sessionHasNoProviderLink\(supabase, checkoutSessionId\);/
    .exec(SRC);
  assert(guard !== null, "the guard is missing");
  const guardAt = guard.index;
  const decideAt = SRC.indexOf("if (belowFloor !== null && floorRefusable) {");
  const releaseAt = SRC.indexOf("CHECKOUT_BELOW_PROVIDER_MINIMUM,\n        );");
  const refuseAt = SRC.indexOf("error: CHECKOUT_BELOW_PROVIDER_MINIMUM,");
  assert(checkAt > 0 && guardAt > checkAt, "the guard must follow the floor check");
  assert(decideAt > guardAt, "the refusal must be decided by the guard");
  assert(releaseAt > decideAt && refuseAt > releaseAt, "release and 422 sit inside the guarded decision");
  // Nothing else releases or refuses between the check and the guarded `if`.
  const between = SRC.slice(checkAt, decideAt);
  assertEquals(between.includes("releaseUnpaidSession("), false);
  assertEquals(between.includes("refuse("), false);
  assertEquals(SRC.split("sessionHasNoProviderLink(").length - 1, 1);
});

Deno.test("#3645 C index.ts: the quote field reads the same helper and the same subtotal", () => {
  assert(SRC.includes("...(providerMinimum === null ? {} : { providerMinimum }),"));
  assert(
    /const providerMinimum = ticketProviderMinimum\(\s*ticketFloorChargeCents\(\{[\s\S]{0,200}buyerSubtotalCents: subtotal\.buyerSubtotalCents,/
      .test(SRC),
  );
});
