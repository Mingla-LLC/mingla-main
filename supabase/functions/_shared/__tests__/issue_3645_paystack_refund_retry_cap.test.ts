// Issue #3645 (18 Nov payments audit, item 5): a Paystack source refund that
// Paystack keeps refusing, or that stays ambiguous, stops for support review
// instead of retrying forever; a partial refund below the minimum stops at
// once; a retried attempt adopts a refund an earlier attempt already made.
import {
  assert,
  assertEquals,
  assertInstanceOf,
  assertRejects,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { PaystackApiError } from "../paystack.ts";
import {
  classifyPaystackSourceRefundError,
  PAYSTACK_REFUND_CAPPED_CODES,
  PAYSTACK_REFUND_STOP_AFTER_MS,
  PAYSTACK_REFUND_STOP_MIN_RETRIES,
  paystackSourceRefundShouldStop,
  sourceRefundRetryReasonCode,
} from "../paystackSourceRefundStop.ts";
import { createPaystackRefund } from "../paystackRefunds.ts";
import {
  runSourceRefundOperation,
  type SourceRefundOperation,
} from "../sourceRefundControlPlane.ts";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const REFERENCE = "issue-3645-paystack-ref";
const TRANSACTION_ID = 3645001;
const CHARGE = 20000;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function verify(state = "success"): Response {
  return json({
    status: true,
    data: {
      id: TRANSACTION_ID,
      reference: REFERENCE,
      status: state,
      currency: "NGN",
      amount: CHARGE,
    },
  });
}

function operation(
  overrides: Partial<SourceRefundOperation> = {},
): SourceRefundOperation {
  return {
    id: "36450000-0000-4000-8000-000000000001",
    source_type: "venue_reservation",
    source_id: "36450000-0000-4000-8000-000000000002",
    subject_id: "36450000-0000-4000-8000-000000000003",
    brand_id: "36450000-0000-4000-8000-000000000004",
    provider: "paystack",
    currency: "NGN",
    original_charge_cents: CHARGE,
    original_application_fee_cents: 1000,
    buyer_refund_requested_cents: 8000,
    fee_reversal_required_cents: 500,
    buyer_state: "queued",
    fee_state: "queued",
    active_buyer_attempt_no: 0,
    active_fee_attempt_no: 0,
    provider_payment_reference: REFERENCE,
    provider_account_reference: null,
    stripe_application_fee_id: null,
    provider_refund_id: null,
    ...overrides,
  };
}

function setEnvironment(): () => void {
  const keys = [
    "SOURCE_REFUNDS_POST_DISABLED",
    "MINGLA_PAYMENT_MODES_JSON",
    "PAYSTACK_MODE",
    "PAYSTACK_SECRET_KEY_TEST",
  ];
  const saved = new Map(keys.map((key) => [key, Deno.env.get(key)]));
  Deno.env.set("SOURCE_REFUNDS_POST_DISABLED", "false");
  Deno.env.set(
    "MINGLA_PAYMENT_MODES_JSON",
    JSON.stringify({ schema_version: 1, stripe_mode: "test", paystack_mode: "test" }),
  );
  Deno.env.set("PAYSTACK_MODE", "test");
  Deno.env.set("PAYSTACK_SECRET_KEY_TEST", "sk_test_issue3645fixture");
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  };
}

type FetchCall = { method: string; url: string; body: unknown };

interface PaystackScript {
  state?: string;
  /** Rows the refund list returns. */
  list?: unknown[];
  listStatus?: number;
  /** The refund POST's answer. */
  post?: () => Response;
}

function stubPaystack(script: PaystackScript): {
  calls: FetchCall[];
  restore: () => void;
} {
  const original = globalThis.fetch;
  const calls: FetchCall[] = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    let body: unknown = null;
    if (typeof init?.body === "string") body = JSON.parse(init.body);
    calls.push({ method, url, body });
    if (url.includes("/transaction/verify/")) {
      return Promise.resolve(verify(script.state));
    }
    if (method === "GET" && url.includes("/refund?")) {
      return Promise.resolve(
        script.listStatus && script.listStatus !== 200
          ? json({ status: false, message: "list down" }, script.listStatus)
          : json({ status: true, data: script.list ?? [] }),
      );
    }
    if (method === "POST" && url.endsWith("/refund")) {
      return Promise.resolve(
        script.post
          ? script.post()
          : json({
            status: true,
            data: {
              id: 9364501,
              amount: (body as { amount?: number })?.amount ?? CHARGE,
              status: "processed",
              currency: "NGN",
              transaction: TRANSACTION_ID,
            },
          }),
      );
    }
    return Promise.resolve(json({ status: false, message: "unexpected" }, 500));
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

type Query = {
  table: string;
  ops: Array<[string, unknown[]]>;
  terminal: string;
};

interface ClientScript {
  buyerAttemptNo?: number;
  /** Earlier buyer attempts (attempt_no < current). */
  priorAttempts?: Array<{ attempt_no: number; merchant_note: string | null }>;
  priorAttemptsError?: boolean;
  attemptCreatedAt?: string | null;
  attemptReadError?: boolean;
  retryCount?: number | null;
  firstRetryAt?: string | null;
  retryReadError?: boolean;
  recordError?: boolean;
  /** The #3645 migration is not applied (its flag function is missing). */
  flagMissing?: boolean;
  /** The buyer attempt's saved provider refund id (an earlier adoption). */
  boundRefundId?: string | null;
}

function fakeClient(script: ClientScript = {}) {
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const queries: Query[] = [];

  function resolve(q: Query): { data: unknown; error: unknown; count?: number | null } {
    const filters = Object.fromEntries(
      q.ops.filter(([op]) => op === "eq").map(([, a]) => [a[0], a[1]]),
    );
    if (q.table === "source_refund_attempts") {
      if (q.ops.some(([op]) => op === "lt")) {
        return script.priorAttemptsError
          ? { data: null, error: { message: "boom" } }
          : { data: script.priorAttempts ?? [], error: null };
      }
      if (filters.attempt_no !== undefined) {
        return script.attemptReadError
          ? { data: null, error: { message: "boom" } }
          : {
            data: script.attemptCreatedAt === null
              ? null
              : { created_at: script.attemptCreatedAt ?? "2028-12-01T00:00:00Z" },
            error: null,
          };
      }
    }
    if (q.table === "source_refund_events") {
      if (script.retryReadError) return { data: null, error: { message: "boom" }, count: null };
      const count = script.retryCount === undefined ? 0 : script.retryCount;
      return {
        data: script.firstRetryAt ? [{ created_at: script.firstRetryAt }] : [],
        error: null,
        count,
      };
    }
    return { data: null, error: null };
  }

  function from(table: string) {
    const q: Query = { table, ops: [], terminal: "await" };
    queries.push(q);
    const builder: Record<string, unknown> = {};
    const chain = (name: string) =>
    (...args: unknown[]) => {
      q.ops.push([name, args]);
      return builder;
    };
    for (
      const name of [
        "select",
        "eq",
        "lt",
        "in",
        "gte",
        "order",
        "limit",
        "is",
        "not",
        "insert",
        "upsert",
        "update",
      ]
    ) builder[name] = chain(name);
    builder.maybeSingle = () => {
      q.terminal = "maybeSingle";
      return Promise.resolve(resolve(q));
    };
    builder.single = builder.maybeSingle;
    builder.then = (
      onFulfilled: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => Promise.resolve(resolve(q)).then(onFulfilled, onRejected);
    return builder;
  }

  const client = {
    from,
    rpc(fn: string, args: Record<string, unknown>) {
      rpcs.push({ fn, args });
      if (fn === "ensure_source_refund_attempt") {
        const buyer = args.p_leg_type === "buyer_refund";
        const attemptNo = buyer ? script.buyerAttemptNo ?? 1 : 1;
        return Promise.resolve({
          data: {
            attempt_no: attemptNo,
            idempotency_key: `${args.p_leg_type}:${attemptNo}`,
            merchant_note: buyer
              ? `mingla_source_refund:36450000-0000-4000-8000-000000000001:${attemptNo}`
              : null,
            provider_operation_id: buyer ? script.boundRefundId ?? null : null,
            reconcile_only: false,
          },
          error: null,
        });
      }
      if (fn === "issue_3645_flag_source_refund_stopped") {
        return Promise.resolve(
          script.flagMissing
            ? { data: null, error: { message: "Could not find the function" } }
            : { data: true, error: null },
        );
      }
      if (fn === "record_source_refund_provider_event") {
        return Promise.resolve(
          script.recordError
            ? { data: null, error: { message: "stale_attempt" } }
            : { data: { source_refund_event_id: 1, attention_generation: 1 }, error: null },
        );
      }
      return Promise.resolve({ data: null, error: null });
    },
  };
  const records = () =>
    rpcs.filter((r) => r.fn === "record_source_refund_provider_event").map((r) => r.args);
  const historyQueries = () =>
    queries.filter((q) =>
      q.table === "source_refund_events" ||
      (q.table === "source_refund_attempts" && q.ops.some(([op, a]) => op === "eq" && a[0] === "attempt_no"))
    );
  return { client, rpcs, queries, records, historyQueries };
}

const LONG_AGO = new Date(Date.now() - PAYSTACK_REFUND_STOP_AFTER_MS - 60_000).toISOString();
const RECENTLY = new Date(Date.now() - 60 * 60 * 1000).toISOString();

function refusedPost(status = 400, message = "Refund could not be processed") {
  return () => json({ status: false, message, code: "refund_refused" }, status);
}

async function run(
  op: SourceRefundOperation,
  paystack: PaystackScript,
  clientScript: ClientScript = {},
) {
  const restoreEnv = setEnvironment();
  const stub = stubPaystack(paystack);
  const fake = fakeClient(clientScript);
  const warn = console.warn;
  const warnings: unknown[][] = [];
  console.warn = (...args: unknown[]) => warnings.push(args);
  let error: unknown = null;
  try {
    await runSourceRefundOperation(fake.client, op);
  } catch (caught) {
    error = caught;
  } finally {
    console.warn = warn;
    stub.restore();
    restoreEnv();
  }
  const posts = stub.calls.filter((c) => c.method === "POST");
  return { ...fake, error, calls: stub.calls, posts, warnings };
}

// ---------------------------------------------------------------------------
// Pure classifier
// ---------------------------------------------------------------------------

async function notSentError(): Promise<unknown> {
  // A real pre-send refusal from the adapter, so paystackRefundNotSent() is true.
  const restore = setEnvironment();
  try {
    return await createPaystackRefund({
      transaction: REFERENCE,
      merchantNote: "issue-3645-note",
      amountSubunits: 4000,
      currency: "NGN",
    }).then(() => null, (error) => error);
  } finally {
    restore();
  }
}

Deno.test("#3645 classifier: a refund below the minimum (the adapter's own pre-send refusal) stops at once", async () => {
  const belowMinimum = await notSentError();
  assertInstanceOf(belowMinimum, PaystackApiError);
  assertEquals(classifyPaystackSourceRefundError(belowMinimum), {
    kind: "below_minimum",
    code: "paystack_refund_below_minimum",
  });
  // Same message and status, but not a pre-send error of the adapter.
  const lookalike = new PaystackApiError("Paystack partial refunds must be at least NGN 50", 422);
  assertEquals(classifyPaystackSourceRefundError(lookalike), { kind: "other" });
});

Deno.test("#3645 classifier: refusals and both 409 ambiguities are capped; everything else keeps today's retry", () => {
  for (const status of [400, 404, 422]) {
    assertEquals(
      classifyPaystackSourceRefundError(new PaystackApiError("Paystack refund failed", status)),
      { kind: "capped", code: "paystack_refund_refused" },
    );
  }
  for (const code of ["paystack_refund_transaction_state_ambiguous", "paystack_refund_duplicate_ambiguous"] as const) {
    assertEquals(classifyPaystackSourceRefundError(new PaystackApiError(code, 409)), {
      kind: "capped",
      code,
    });
  }
  const unchanged: unknown[] = [
    new PaystackApiError("Paystack refund failed", 401),
    new PaystackApiError("Paystack refund failed", 403),
    new PaystackApiError("Paystack refund failed", 408),
    new PaystackApiError("Paystack refund failed", 429),
    new PaystackApiError("Paystack refund failed", 500),
    new PaystackApiError("Paystack refund failed", 200),
    new PaystackApiError("Paystack transaction identity verification failed", 422),
    new PaystackApiError("Paystack refund reconciliation failed", 404),
    new PaystackApiError("Paystack transaction identity mismatch", 502),
    new PaystackApiError("something_else", 409),
    new TypeError("network down"),
    new Error("Paystack refund failed"),
    "string",
  ];
  for (const error of unchanged) {
    assertEquals(classifyPaystackSourceRefundError(error), { kind: "other" }, String(error));
  }
  assertEquals([...PAYSTACK_REFUND_CAPPED_CODES].sort(), [
    "paystack_refund_duplicate_ambiguous",
    "paystack_refund_refused",
    "paystack_refund_transaction_state_ambiguous",
  ]);
});

Deno.test("#3645 cap: stops only after BOTH 10 earlier retries and 24 hours", () => {
  const now = new Date("2028-12-08T12:00:00Z");
  const at = (msAgo: number) => new Date(now.getTime() - msAgo).toISOString();
  const day = PAYSTACK_REFUND_STOP_AFTER_MS;
  assertEquals(PAYSTACK_REFUND_STOP_MIN_RETRIES, 10);
  assertEquals(day, 24 * 60 * 60 * 1000);
  assert(!paystackSourceRefundShouldStop({ priorRetries: 9, firstRetryAt: at(10 * day), now }));
  assert(!paystackSourceRefundShouldStop({ priorRetries: 10, firstRetryAt: at(day - 1), now }));
  assert(paystackSourceRefundShouldStop({ priorRetries: 10, firstRetryAt: at(day), now }));
  assert(paystackSourceRefundShouldStop({ priorRetries: 500, firstRetryAt: at(2 * day), now }));
  assert(!paystackSourceRefundShouldStop({ priorRetries: 50, firstRetryAt: null, now }));
  assert(!paystackSourceRefundShouldStop({ priorRetries: 50, firstRetryAt: "not a date", now }));
});

Deno.test("#3645 retry reason code: safe code prefix or runner_failed", () => {
  assertEquals(sourceRefundRetryReasonCode(new Error("paystack_refund_refused")), "paystack_refund_refused");
  assertEquals(
    sourceRefundRetryReasonCode(new Error("source_refund_state_commit_failed:stale_attempt")),
    "source_refund_state_commit_failed",
  );
  assertEquals(sourceRefundRetryReasonCode(new Error("Paystack refund failed")), "runner_failed");
  assertEquals(sourceRefundRetryReasonCode("not an error"), "runner_failed");
  assertEquals(sourceRefundRetryReasonCode(new Error("x".repeat(81))), "runner_failed");
});

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

Deno.test("#3645 runner: a partial refund below the minimum goes to support review with no Paystack call", async () => {
  const result = await run(operation({ buyer_refund_requested_cents: 4000 }), {});
  assertEquals(result.error, null);
  assertEquals(result.calls.length, 0, "nothing is sent to Paystack");
  assertEquals(result.historyQueries().length, 0, "no retry history is read");
  const records = result.records();
  assertEquals(records.length, 1);
  assertEquals(records[0].p_leg_type, "buyer_refund");
  assertEquals(records[0].p_next_state, "failed_terminal");
  assertEquals(records[0].p_amount_observed_cents, 0);
  assertEquals(records[0].p_provider_operation_id, null);
  assertEquals(records[0].p_safe_reason_code, "paystack_refund_below_minimum");
  assert(
    !result.rpcs.some((r) => r.fn === "ensure_source_refund_attempt" && r.args.p_leg_type === "application_fee_reversal"),
    "the fee leg is not posted",
  );
});

Deno.test("#3645 runner: a FULL refund below the minimum stops too (this runner always names the amount)", async () => {
  for (const [charge, requested] of [[4000, 4000], [4000, 3999]]) {
    const result = await run(
      operation({ original_charge_cents: charge, buyer_refund_requested_cents: requested }),
      {},
    );
    assertEquals(result.error, null, `${requested}/${charge}`);
    assertEquals(result.calls.length, 0);
    assertEquals(result.records()[0].p_next_state, "failed_terminal");
    assertEquals(result.records()[0].p_safe_reason_code, "paystack_refund_below_minimum");
  }
});

Deno.test("#3645 runner: a stop marks the refund for ops review BEFORE it is recorded", async () => {
  const result = await run(operation({ buyer_refund_requested_cents: 4000 }), {});
  const names = result.rpcs.map((r) => r.fn);
  const flag = names.indexOf("issue_3645_flag_source_refund_stopped");
  const record = names.indexOf("record_source_refund_provider_event");
  assert(flag >= 0 && record > flag, names.join(","));
  assertEquals(result.rpcs[flag].args, {
    p_refund_id: operation().id,
    p_safe_reason_code: "paystack_refund_below_minimum",
  });
});

Deno.test("#3645 runner: nothing is stopped until the migration is applied (no flag function)", async () => {
  const below = await run(operation({ buyer_refund_requested_cents: 4000 }), {}, { flagMissing: true });
  assertEquals((below.error as Error).message, "source_refund_stop_unavailable");
  assertEquals(below.records().length, 0);
  const capped = await run(operation(), { post: refusedPost() }, {
    flagMissing: true,
    retryCount: 50,
    firstRetryAt: LONG_AGO,
  });
  assertEquals((capped.error as Error).message, "source_refund_stop_unavailable");
  assertEquals(capped.records().length, 0);
});

Deno.test("#3645 runner: a refusal under the cap is rethrown as its code, with no terminal record", async () => {
  for (const status of [400, 404, 422]) {
    const result = await run(operation(), { post: refusedPost(status) }, {
      retryCount: 9,
      firstRetryAt: LONG_AGO,
    });
    assertInstanceOf(result.error, Error);
    assertEquals((result.error as Error).message, "paystack_refund_refused");
    assertInstanceOf((result.error as Error).cause, PaystackApiError);
    assertEquals(result.records().length, 0);
    assertEquals(result.posts.length, 1);
  }
});

Deno.test("#3645 runner: the retry history is read for THIS attempt and all capped codes together", async () => {
  const result = await run(operation(), { post: refusedPost() }, {
    buyerAttemptNo: 1,
    attemptCreatedAt: "2028-12-01T09:30:00Z",
    retryCount: 3,
    firstRetryAt: LONG_AGO,
  });
  assertEquals((result.error as Error).message, "paystack_refund_refused");
  const attemptQuery = result.queries.find((q) =>
    q.table === "source_refund_attempts" && q.ops.some(([op, a]) => op === "eq" && a[0] === "attempt_no")
  )!;
  assertEquals(attemptQuery.terminal, "maybeSingle");
  assertEquals(
    attemptQuery.ops.filter(([op]) => op === "eq").map(([, a]) => a),
    [["refund_id", operation().id], ["leg_type", "buyer_refund"], ["attempt_no", 1]],
  );
  const events = result.queries.find((q) => q.table === "source_refund_events")!;
  assertEquals(events.ops.find(([op]) => op === "select")![1], ["created_at", { count: "exact" }]);
  assertEquals(
    events.ops.filter(([op]) => op === "eq").map(([, a]) => a),
    [["refund_id", operation().id], ["event_type", "retry_scheduled"]],
  );
  assertEquals(events.ops.find(([op]) => op === "in")![1], [
    "safe_reason_code",
    [...PAYSTACK_REFUND_CAPPED_CODES],
  ]);
  assertEquals(events.ops.find(([op]) => op === "gte")![1], ["created_at", "2028-12-01T09:30:00Z"]);
  assertEquals(events.ops.find(([op]) => op === "order")![1], ["created_at", { ascending: true }]);
});

Deno.test("#3645 runner: after a retry the history is read for the NEW attempt (the budget starts over)", async () => {
  const result = await run(operation(), { post: refusedPost() }, {
    buyerAttemptNo: 2,
    priorAttempts: [],
    attemptCreatedAt: "2028-12-07T08:00:00Z",
    retryCount: 0,
  });
  assertEquals((result.error as Error).message, "paystack_refund_refused");
  const attemptQuery = result.queries.find((q) =>
    q.table === "source_refund_attempts" && q.ops.some(([op, a]) => op === "eq" && a[0] === "attempt_no")
  )!;
  assert(attemptQuery.ops.some(([op, a]) => op === "eq" && a[0] === "attempt_no" && a[1] === 2));
  const events = result.queries.find((q) => q.table === "source_refund_events")!;
  assertEquals(events.ops.find(([op]) => op === "gte")![1], ["created_at", "2028-12-07T08:00:00Z"]);
});

Deno.test("#3645 runner: at the cap (10 retries over 24 h) a refusal goes to support review and the fee leg waits", async () => {
  const result = await run(operation(), { post: refusedPost() }, {
    retryCount: 10,
    firstRetryAt: LONG_AGO,
  });
  assertEquals(result.error, null);
  const records = result.records();
  assertEquals(records.length, 1);
  assertEquals(records[0].p_next_state, "failed_terminal");
  assertEquals(records[0].p_safe_reason_code, "paystack_refund_refused");
  assertEquals(records[0].p_amount_observed_cents, 0);
  assert(!records.some((r) => r.p_leg_type === "application_fee_reversal"));
  assert(
    result.warnings.some((w) => String(w[0]).includes("stopped for support review")),
    "ops can find the stop in the logs",
  );
});

Deno.test("#3645 runner: 10 retries inside 24 h keep retrying", async () => {
  const result = await run(operation(), { post: refusedPost() }, {
    retryCount: 40,
    firstRetryAt: RECENTLY,
  });
  assertEquals((result.error as Error).message, "paystack_refund_refused");
  assertEquals(result.records().length, 0);
});

Deno.test("#3645 runner: state ambiguity (reversed, no refund listed) is capped like a refusal", async () => {
  const under = await run(operation(), { state: "reversed", list: [] }, {
    retryCount: 2,
    firstRetryAt: LONG_AGO,
  });
  assertEquals((under.error as Error).message, "paystack_refund_transaction_state_ambiguous");
  assertEquals(under.posts.length, 0, "nothing is sent on an ambiguous transaction");
  assertEquals(under.records().length, 0);

  const at = await run(operation(), { state: "reversed", list: [] }, {
    retryCount: 12,
    firstRetryAt: LONG_AGO,
  });
  assertEquals(at.error, null);
  assertEquals(at.posts.length, 0);
  assertEquals(at.records()[0].p_next_state, "failed_terminal");
  assertEquals(at.records()[0].p_safe_reason_code, "paystack_refund_transaction_state_ambiguous");
});

Deno.test("#3645 runner: duplicate ambiguity after a POST is capped too", async () => {
  const at = await run(operation(), {
    post: refusedPost(400, "Duplicate refund: a refund already exists"),
  }, { retryCount: 10, firstRetryAt: LONG_AGO });
  assertEquals(at.error, null);
  assertEquals(at.records()[0].p_safe_reason_code, "paystack_refund_duplicate_ambiguous");

  const under = await run(operation(), {
    post: refusedPost(400, "Duplicate refund: a refund already exists"),
  }, { retryCount: 1, firstRetryAt: LONG_AGO });
  assertEquals((under.error as Error).message, "paystack_refund_duplicate_ambiguous");
});

Deno.test("#3645 runner: errors outside the cap are rethrown unchanged and read no history", async () => {
  for (const status of [401, 403, 429, 500, 503]) {
    const result = await run(operation(), { post: refusedPost(status) }, {
      retryCount: 99,
      firstRetryAt: LONG_AGO,
    });
    assertInstanceOf(result.error, PaystackApiError);
    assertEquals((result.error as PaystackApiError).status, status);
    assertEquals((result.error as Error).message, "Paystack refund failed");
    assertEquals(result.historyQueries().length, 0);
    assertEquals(result.records().length, 0);
  }
  const listDown = await run(operation(), { listStatus: 404 }, { retryCount: 99, firstRetryAt: LONG_AGO });
  assertInstanceOf(listDown.error, PaystackApiError);
  assertEquals((listDown.error as Error).message, "Paystack refund reconciliation failed");
  assertEquals(listDown.posts.length, 0);
  assertEquals(listDown.records().length, 0);
});

Deno.test("#3645 runner: an unreadable retry history never stops a refund", async () => {
  for (
    const script of [
      { attemptReadError: true },
      { attemptCreatedAt: null },
      { retryReadError: true },
      { retryCount: null },
    ] as ClientScript[]
  ) {
    const result = await run(operation(), { post: refusedPost() }, {
      firstRetryAt: LONG_AGO,
      retryCount: 99,
      ...script,
    });
    assertEquals((result.error as Error).message, "paystack_refund_refused", JSON.stringify(script));
    assertEquals(result.records().length, 0);
  }
});

Deno.test("#3645 runner: a terminal record that cannot be written fails loudly", async () => {
  const result = await run(operation({ buyer_refund_requested_cents: 4000 }), {}, { recordError: true });
  assertInstanceOf(result.error, Error);
  assertStringIncludes((result.error as Error).message, "source_refund_state_commit_failed");
});

Deno.test("#3645 runner: a retried attempt adopts a live refund an earlier attempt made, with no second POST", async () => {
  const id = operation().id;
  const result = await run(operation(), {
    state: "reversal-pending",
    list: [{
      id: 7364501,
      amount: 8000,
      status: "pending",
      merchant_note: `mingla_source_refund:${id}:1`,
      currency: "NGN",
      transaction: TRANSACTION_ID,
    }],
  }, {
    buyerAttemptNo: 2,
    priorAttempts: [{ attempt_no: 1, merchant_note: `mingla_source_refund:${id}:1` }],
  });
  assertEquals(result.error, null);
  assertEquals(result.posts.length, 0, "no second refund is sent");
  const buyer = result.records().find((r) => r.p_leg_type === "buyer_refund")!;
  assertEquals(buyer.p_attempt_no, 2);
  assertEquals(buyer.p_provider_operation_id, "7364501");
  assertEquals(buyer.p_amount_observed_cents, 8000);
  assertEquals(buyer.p_next_state, "provider_pending");
  assertEquals(buyer.p_safe_reason_code, "paystack_prior_attempt_reconciled");
  const prior = result.queries.find((q) => q.table === "source_refund_attempts" && q.ops.some(([op]) => op === "lt"))!;
  assertEquals(prior.ops.find(([op]) => op === "lt")![1], ["attempt_no", 2]);
  assert(result.records().some((r) => r.p_leg_type === "application_fee_reversal"), "the fee leg still posts");
});

Deno.test("#3645 runner: an earlier attempt's FAILED refund is not adopted, so this attempt sends", async () => {
  const id = operation().id;
  const result = await run(operation(), {
    list: [{
      id: 7364502,
      amount: 8000,
      status: "failed",
      merchant_note: `mingla_source_refund:${id}:1`,
      transaction: TRANSACTION_ID,
    }],
  }, {
    buyerAttemptNo: 2,
    priorAttempts: [{ attempt_no: 1, merchant_note: `mingla_source_refund:${id}:1` }],
  });
  assertEquals(result.error, null);
  assertEquals(result.posts.length, 1);
  assertEquals((result.posts[0].body as { merchant_note: string }).merchant_note, `mingla_source_refund:${id}:2`);
  assertEquals(result.records().find((r) => r.p_leg_type === "buyer_refund")!.p_safe_reason_code, "paystack_verified_refund");
});

Deno.test("#3645 runner: an unreadable attempt history sends nothing", async () => {
  const result = await run(operation(), {}, { buyerAttemptNo: 3, priorAttemptsError: true });
  assertInstanceOf(result.error, Error);
  assertEquals((result.error as Error).message, "source_refund_prior_attempts_unreadable");
  assertEquals(result.calls.length, 0);
  assertEquals(result.records().length, 0);
});

function listed(note: string, status: string, id = 7364509) {
  return { id, amount: 8000, status, merchant_note: note, currency: "NGN", transaction: TRANSACTION_ID };
}

Deno.test("#3645 adoption: earlier attempts are read newest first, and an older live refund is still found", async () => {
  const id = operation().id;
  const result = await run(operation(), {
    state: "reversal-pending",
    list: [listed(`mingla_source_refund:${id}:1`, "processing")],
  }, {
    buyerAttemptNo: 4,
    priorAttempts: [
      { attempt_no: 3, merchant_note: `mingla_source_refund:${id}:3` },
      { attempt_no: 2, merchant_note: null },
      { attempt_no: 1, merchant_note: `mingla_source_refund:${id}:1` },
    ],
  });
  assertEquals(result.error, null);
  assertEquals(result.posts.length, 0);
  const prior = result.queries.find((q) => q.table === "source_refund_attempts" && q.ops.some(([op]) => op === "lt"))!;
  assertEquals(prior.ops.find(([op]) => op === "order")![1], ["attempt_no", { ascending: false }]);
  // attempt 3 was looked up (no match), attempt 2 (no note) was skipped, attempt 1 was adopted
  const verifies = result.calls.filter((c) => c.url.includes("/transaction/verify/")).length;
  assertEquals(verifies, 2);
  const buyer = result.records().find((r) => r.p_leg_type === "buyer_refund")!;
  assertEquals(buyer.p_attempt_no, 4);
  assertEquals(buyer.p_safe_reason_code, "paystack_prior_attempt_reconciled");
  assertEquals(buyer.p_provider_operation_id, "7364509");
});

Deno.test("#3645 adoption: a refund this attempt already adopted that then FAILS is recorded, not replaced", async () => {
  const id = operation().id;
  const result = await run(operation(), {
    list: [listed(`mingla_source_refund:${id}:1`, "failed", 7364510)],
  }, {
    buyerAttemptNo: 2,
    boundRefundId: "7364510",
    priorAttempts: [{ attempt_no: 1, merchant_note: `mingla_source_refund:${id}:1` }],
  });
  assertEquals(result.error, null);
  assertEquals(result.posts.length, 0, "no second refund under an identity the recorder would not take");
  const buyer = result.records().find((r) => r.p_leg_type === "buyer_refund")!;
  assertEquals(buyer.p_provider_operation_id, "7364510");
  assertEquals(buyer.p_next_state, "failed_terminal");
  assertEquals(buyer.p_safe_reason_code, "paystack_prior_attempt_reconciled");
});

Deno.test("#3645 adoption: a failed earlier refund this attempt did NOT adopt is skipped (the attempt sends)", async () => {
  const id = operation().id;
  const result = await run(operation(), {
    list: [listed(`mingla_source_refund:${id}:1`, "failed", 7364511)],
  }, {
    buyerAttemptNo: 2,
    boundRefundId: "someone-else",
    priorAttempts: [{ attempt_no: 1, merchant_note: `mingla_source_refund:${id}:1` }],
  });
  assertEquals(result.error, null);
  assertEquals(result.posts.length, 1);
});

Deno.test("#3645 adoption: a canceled earlier refund is not adopted, so this attempt sends", async () => {
  const id = operation().id;
  const result = await run(operation(), {
    list: [listed(`mingla_source_refund:${id}:1`, "canceled")],
  }, {
    buyerAttemptNo: 2,
    priorAttempts: [{ attempt_no: 1, merchant_note: `mingla_source_refund:${id}:1` }],
  });
  assertEquals(result.error, null);
  assertEquals(result.posts.length, 1);
});

Deno.test("#3645 adoption: a late ticket refund keeps its transaction identity check (#2079)", async () => {
  const id = operation().id;
  const result = await run(
    operation({ source_type: "ticket_checkout_session", paystack_transaction_id: 999 }),
    { list: [listed(`mingla_source_refund:${id}:1`, "processed")] },
    {
      buyerAttemptNo: 2,
      priorAttempts: [{ attempt_no: 1, merchant_note: `mingla_source_refund:${id}:1` }],
    },
  );
  assertInstanceOf(result.error, PaystackApiError);
  assertEquals((result.error as Error).message, "Paystack transaction identity mismatch");
  assertEquals(result.posts.length, 0);
  assertEquals(result.records().length, 0);
});

Deno.test("#3645 runner: a first attempt that succeeds is unchanged (no history reads, fee leg posted)", async () => {
  const result = await run(operation(), {});
  assertEquals(result.error, null);
  assertEquals(result.posts.length, 1);
  assert(!result.queries.some((q) => q.table === "source_refund_attempts" || q.table === "source_refund_events"));
  const records = result.records();
  assertEquals(records.map((r) => [r.p_leg_type, r.p_next_state, r.p_safe_reason_code]), [
    ["buyer_refund", "processed", "paystack_verified_refund"],
    ["application_fee_reversal", "processed", "paystack_exact_ledger_allocation"],
  ]);
});

Deno.test("#3645 adapter: a refused POST logs Paystack's answer, never the key, and throws the same error", async () => {
  const long = "Insufficient balance to process this refund. ".repeat(10);
  const result = await run(operation(), { post: refusedPost(400, long) }, { retryCount: 0 });
  const logged = result.warnings.find((w) => w[0] === "[paystack-refund] refused");
  assert(logged, "the refusal is logged");
  const detail = logged![1] as { status: number; code: string; message: string };
  assertEquals(detail.status, 400);
  assertEquals(detail.code, "refund_refused");
  assertEquals(detail.message.length, 200);
  assert(!JSON.stringify(logged).includes("sk_test"));
  assert(!JSON.stringify(logged).includes("Bearer"));
  const cause = (result.error as Error).cause as PaystackApiError;
  assertEquals(cause.message, "Paystack refund failed");
  assertEquals(cause.status, 400);
});

Deno.test("#3645 below-minimum error itself is unchanged for every other caller", async () => {
  await assertRejects(
    () =>
      createPaystackRefund({
        transaction: REFERENCE,
        merchantNote: "n",
        amountSubunits: 100,
        currency: "NGN",
      }),
    PaystackApiError,
    "Paystack partial refunds must be at least NGN 50",
  );
});
