// Issue #3645 — a tab whose bill never went out goes back to `open`, and a
// bill only goes out while the tab is still `settling`.
//
// Proved against a fake client that records every RPC and every PostgREST
// update, so "no provider call" below means the reprice answered a refusal
// before billToPhone could reach one (billToPhone returns on `!reprice.ok`).
import {
  assert,
  assertEquals,
  assertStrictEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  applyVenueOrderReprice,
  beginTabBillAttempt,
  isMissingRpcError,
  safeErrorLog,
  tabSendBillRefusalCode,
  type VenueOrderRepriceRefusal,
  REOPEN_UNSENT_TAB_BILL_RPC,
  reopenUnsentTabBill,
  TAB_BILL_SUPERSEDED_CODES,
  TAB_SEND_BILL_RPC,
  type TabBillAttempt,
  withUnsentTabBillReopen,
} from "../venueTabBill.ts";
import { jsonResponse } from "../ticketCheckout.ts";
import {
  type VenueOrderErrorCode,
  venueOrderErrorCopy,
  venueOrderErrorStatus,
} from "../venueOrderPricing.ts";

const SESSION = "11111111-1111-4111-8111-111111111111";
const ORDER = "22222222-2222-4222-8222-222222222222";

type RpcAnswer = { data?: unknown; error?: unknown } | (() => never);

interface Update {
  values: Record<string, unknown>;
  filters: Array<[string, unknown]>;
  selected: string | null;
}

function fakeClient(opts: {
  rpc?: Record<string, RpcAnswer>;
  updateRows?: unknown;
  updateError?: unknown;
  /** #4490: the row a 0-row reprice re-reads (money_path, payment_status). */
  current?: unknown;
  currentError?: unknown;
} = {}) {
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const updates: Update[] = [];
  const reads: string[] = [];
  const client = {
    rpc(name: string, args: Record<string, unknown>) {
      rpcCalls.push({ name, args });
      const answer = opts.rpc?.[name];
      if (typeof answer === "function") answer();
      const settled = answer as { data?: unknown; error?: unknown } | undefined;
      return Promise.resolve({
        data: settled?.data ?? null,
        error: settled?.error ?? null,
      });
    },
    from(table: string) {
      assertStrictEquals(table, "venue_orders");
      return {
        select(columns: string) {
          reads.push(columns);
          const chain = {
            eq() {
              return chain;
            },
            maybeSingle() {
              return Promise.resolve({
                data: opts.currentError ? null : (opts.current ?? null),
                error: opts.currentError ?? null,
              });
            },
          };
          return chain;
        },
        update(values: Record<string, unknown>) {
          const u: Update = { values, filters: [], selected: null };
          updates.push(u);
          const chain = {
            eq(column: string, value: unknown) {
              u.filters.push([column, value]);
              return chain;
            },
            select(columns: string) {
              u.selected = columns;
              return Promise.resolve({
                data: opts.updateError
                  ? null
                  : ("updateRows" in opts ? opts.updateRows : [{ id: ORDER }]),
                error: opts.updateError ?? null,
              });
            },
          };
          return chain;
        },
      };
    },
  };
  return { client, rpcCalls, updates, reads };
}

function staffFail(code: VenueOrderErrorCode): Response {
  return jsonResponse(
    { error: code, message: venueOrderErrorCopy(code, "staff") },
    venueOrderErrorStatus(code),
  );
}

const quiet = () => {};

/** A close whose biz_venue_tab_close answered generation `gen`, then `answer`. */
function closedAt(gen: number, answer: () => Promise<Response>) {
  return (attempt: TabBillAttempt) => {
    beginTabBillAttempt(attempt, { closeGeneration: gen });
    return answer();
  };
}

function reopenCalls(calls: Array<{ name: string; args: Record<string, unknown> }>) {
  return calls.filter((c) => c.name === REOPEN_UNSENT_TAB_BILL_RPC);
}

// ---------------------------------------------------------------------------
// withUnsentTabBillReopen
// ---------------------------------------------------------------------------

// Every refusal the bill_to_phone close can answer after biz_venue_tab_close.
const REFUSALS: Array<[string, () => Response]> = [
  ["order_total_invalid (sum <= 0, pricing, currency, reprice error)", () => staffFail("order_total_invalid")],
  ["not_found (session row gone)", () => jsonResponse({ error: "not_found" }, 404)],
  ["buyer_name_required", () => staffFail("buyer_name_required")],
  ["buyer_email_invalid", () => staffFail("buyer_email_invalid")],
  ["buyer_phone_required", () => staffFail("buyer_phone_required")],
  ["internal_error (insert, provider init)", () => staffFail("internal_error")],
  ["order_below_provider_minimum", () => staffFail("order_below_provider_minimum")],
  ["payout_settings_unavailable", () => staffFail("payout_settings_unavailable")],
  ["stripe_account_not_ready", () => staffFail("stripe_account_not_ready")],
  ["transition_not_allowed", () => staffFail("transition_not_allowed")],
];

for (const [label, make] of REFUSALS) {
  Deno.test(`#3645 reopen: ${label} reopens once and keeps the original answer`, async () => {
    const { client, rpcCalls } = fakeClient({
      rpc: { [REOPEN_UNSENT_TAB_BILL_RPC]: { data: { reopened: true, retired: 1 } } },
    });
    const original = make();
    const expectedBody = await original.clone().text();
    const response = await withUnsentTabBillReopen(
      client,
      SESSION,
      closedAt(5, () => Promise.resolve(original)),
      quiet,
    );
    assertStrictEquals(response, original, "the original Response is returned");
    assertEquals(response.status, original.status);
    assertEquals(await response.text(), expectedBody);
    // The reopen is for this close's generation.
    assertEquals(reopenCalls(rpcCalls), [
      {
        name: REOPEN_UNSENT_TAB_BILL_RPC,
        args: { p_session_id: SESSION, p_close_generation: 5 },
      },
    ]);
    assertEquals(rpcCalls.length, 1);
  });
}

// The Copilot race on #4654: close A is slow, the tab is reopened and closed
// again by C, then A's send is refused because the tab moved on. The
// generation reopen (20281213004490) decides ownership itself, so it still
// runs, for A's generation; only the session reopen fallback is skipped,
// because it would cancel C's unsent bill.
for (const code of ["tab_bill_not_sendable", "tab_bill_failed"] as const) {
  Deno.test(`#4490 reopen: ${code} still runs the generation reopen for this close`, async () => {
    const { client, rpcCalls } = fakeClient({
      rpc: { [REOPEN_UNSENT_TAB_BILL_RPC]: { data: { reopened: false, reason: "superseded" } } },
    });
    const original = staffFail(code);
    const expectedBody = await original.clone().text();
    const response = await withUnsentTabBillReopen(
      client,
      SESSION,
      (attempt) => {
        attempt.closeGeneration = 3;
        return Promise.resolve(original);
      },
      quiet,
    );
    assertStrictEquals(response, original);
    assertEquals(response.status, 409);
    assertEquals(await response.text(), expectedBody, "the body is still readable");
    assertEquals(reopenCalls(rpcCalls), [{
      name: REOPEN_UNSENT_TAB_BILL_RPC,
      args: { p_session_id: SESSION, p_close_generation: 3 },
    }]);
  });

  Deno.test(`#4490 reopen: ${code} before the generation migration never falls back to the session reopen`, async () => {
    const { client, rpcCalls } = fakeClient({
      rpc: {
        [REOPEN_UNSENT_TAB_BILL_RPC]: {
          error: { code: "PGRST202", message: "Could not find the function public.issue_3645_reopen_unsent_tab_bill in the schema cache" },
        },
      },
    });
    const logged: string[] = [];
    await withUnsentTabBillReopen(
      client,
      SESSION,
      (attempt) => {
        attempt.closeGeneration = 3;
        return Promise.resolve(staffFail(code));
      },
      (message) => logged.push(message),
    );
    assertEquals(rpcCalls.length, 1, "only the scoped call; no session-wide reopen");
    assert(logged.some((m) => m.includes("the tab moved on, left as is")), logged.join("|"));
  });
}

Deno.test("#3645 reopen: the moved-on codes are exactly the send-bill refusals that mean another owner", () => {
  assertEquals([...TAB_BILL_SUPERSEDED_CODES].sort(), [
    "bill_already_sent",
    "tab_bill_failed",
    "tab_bill_not_sendable",
  ]);
  // Every send-bill reason maps into one of them, except a bad payload (this
  // attempt's own fault), which still reopens.
  for (const reason of ["tab_not_settling", "order_busy", "order_not_sendable", "totals_changed", "order_failed", "something_new"]) {
    assert(TAB_BILL_SUPERSEDED_CODES.has(tabSendBillRefusalCode(reason)), reason);
  }
  assertEquals(TAB_BILL_SUPERSEDED_CODES.has(tabSendBillRefusalCode("invalid_reprice")), false);
});

Deno.test("#4490 reopen: a refusal reopens for the close's own generation", async () => {
  const { client, rpcCalls } = fakeClient({
    rpc: { [REOPEN_UNSENT_TAB_BILL_RPC]: { data: { reopened: true, retired: 1 } } },
  });
  const response = await withUnsentTabBillReopen(
    client,
    SESSION,
    (attempt) => {
      attempt.closeGeneration = 3;
      return Promise.resolve(staffFail("order_below_provider_minimum"));
    },
    quiet,
  );
  assertEquals((await response.json()).error, "order_below_provider_minimum");
  assertEquals(reopenCalls(rpcCalls), [
    {
      name: REOPEN_UNSENT_TAB_BILL_RPC,
      args: { p_session_id: SESSION, p_close_generation: 3 },
    },
  ]);
});

Deno.test("#4490 reopen: a throw after the close reopens for its generation", async () => {
  const { client, rpcCalls } = fakeClient({
    rpc: { [REOPEN_UNSENT_TAB_BILL_RPC]: { data: { reopened: true, retired: 1 } } },
  });
  const response = await withUnsentTabBillReopen(
    client,
    SESSION,
    (attempt) => {
      attempt.closeGeneration = 3;
      return Promise.reject(new Error("provider client exploded"));
    },
    quiet,
  );
  assertEquals(response.status, 500);
  assertEquals(reopenCalls(rpcCalls)[0].args, { p_session_id: SESSION, p_close_generation: 3 });
});

Deno.test("#4490 reopen: the generation run() records is the one the reopen sends", async () => {
  const { client, rpcCalls } = fakeClient();
  await withUnsentTabBillReopen(
    client,
    SESSION,
    (attempt) => {
      beginTabBillAttempt(attempt, { closeGeneration: 12, outstandingSubtotalCents: 500 });
      return Promise.resolve(staffFail("buyer_name_required"));
    },
    quiet,
  );
  assertEquals(reopenCalls(rpcCalls).map((c) => c.args), [{ p_session_id: SESSION, p_close_generation: 12 }]);
});

Deno.test("#4490 beginTabBillAttempt: records the close's generation, returns all three sums", () => {
  const attempt: TabBillAttempt = { closeGeneration: null };
  const totals = beginTabBillAttempt(attempt, {
    closeGeneration: 7,
    outstandingSubtotalCents: 1000,
    outstandingServiceChargeCents: 120,
    outstandingTipCents: 75,
  });
  assertEquals(totals, { subtotal: 1000, serviceCharge: 120, tip: 75 });
  assertEquals(attempt, { closeGeneration: 7 });
  // A close from before 20281213004490 (or a malformed one) has no
  // generation: null, so the reopen falls back or answers invalid_attempt.
  for (
    const bad of [
      undefined, null, 0, -1, 1.5, Number.NaN, 2 ** 60,
      "", "0", "07", " 7", "7 ", "7.0", "-7", "1e3", "0x7", "9007199254740993", {}, [7], true,
    ]
  ) {
    const a: TabBillAttempt = { closeGeneration: 99 };
    beginTabBillAttempt(a, { closeGeneration: bad });
    assertEquals(a.closeGeneration, null, JSON.stringify(bad));
  }
  // A bigint sent as a canonical decimal string is the same generation, never
  // dropped into the session-reopen fallback.
  for (const [value, expected] of [["7", 7], ["123456789", 123456789], ["9007199254740991", 9007199254740991]] as const) {
    const a: TabBillAttempt = { closeGeneration: null };
    beginTabBillAttempt(a, { closeGeneration: value });
    assertEquals(a.closeGeneration, expected, value);
  }
  assertEquals(beginTabBillAttempt({ closeGeneration: null }, {}), { subtotal: 0, serviceCharge: 0, tip: 0 });
});

Deno.test("#4490 reopen: before the generation migration, PGRST202 falls back to the session reopen once", async () => {
  const answers: RpcAnswer[] = [
    { error: { code: "PGRST202", message: "Could not find the function public.issue_3645_reopen_unsent_tab_bill(p_close_generation, p_session_id) in the schema cache" } },
    { data: { reopened: true, retired: 1 } },
  ];
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const client = {
    rpc(name: string, args: Record<string, unknown>) {
      rpcCalls.push({ name, args });
      const answer = answers.shift() as { data?: unknown; error?: unknown };
      return Promise.resolve({ data: answer.data ?? null, error: answer.error ?? null });
    },
  };
  const logged: string[] = [];
  const original = staffFail("buyer_email_invalid");
  const response = await withUnsentTabBillReopen(
    client,
    SESSION,
    (attempt) => {
      attempt.closeGeneration = 3;
      return Promise.resolve(original);
    },
    (message) => logged.push(message),
  );
  assertStrictEquals(response, original);
  assertEquals(rpcCalls.map((c) => c.args), [
    { p_session_id: SESSION, p_close_generation: 3 },
    { p_session_id: SESSION },
  ]);
  assert(logged.some((m) => m.includes("generation tab reopen not applied yet")), logged.join("|"));
  assertEquals(logged.some((m) => m.includes("tab left settling")), false, "the fallback reopened");
});

Deno.test("#4490 reopen: a scoped reopen that fails for a real reason never falls back", async () => {
  const { client, rpcCalls } = fakeClient({
    rpc: { [REOPEN_UNSENT_TAB_BILL_RPC]: { error: { code: "40001", message: "could not serialize access" } } },
  });
  await withUnsentTabBillReopen(client, SESSION, () => Promise.resolve(staffFail("buyer_name_required")), quiet);
  assertEquals(reopenCalls(rpcCalls).length, 1, "no session-wide fallback on a real error");
});

Deno.test("#4490 reopen: a superseded answer is logged as such, with its reason only", async () => {
  const { client } = fakeClient({
    rpc: { [REOPEN_UNSENT_TAB_BILL_RPC]: { data: { reopened: false, reason: "superseded" } } },
  });
  const logged: Array<[string, unknown]> = [];
  await withUnsentTabBillReopen(
    client,
    SESSION,
    closedAt(2, () => Promise.resolve(staffFail("order_below_provider_minimum"))),
    (message, detail) => logged.push([message, detail]),
  );
  assertEquals(logged, [["[venue-order-staff] tab reopen superseded by a newer close", { reason: "superseded" }]]);
});

// A close from before 20281213004490 (or one that straddled its apply) has no
// generation: the generation reopen cannot judge it, so the one-argument
// reopen runs directly, as before the migration...
Deno.test("#4490 reopen: a close with no generation goes straight to the session reopen", async () => {
  const { client, rpcCalls } = fakeClient({
    rpc: { [REOPEN_UNSENT_TAB_BILL_RPC]: { data: { reopened: true, retired: 1 } } },
  });
  const logged: string[] = [];
  await withUnsentTabBillReopen(
    client,
    SESSION,
    (attempt) => {
      beginTabBillAttempt(attempt, { outstandingSubtotalCents: 900 });
      return Promise.resolve(staffFail("buyer_name_required"));
    },
    (message) => logged.push(message),
  );
  assertEquals(reopenCalls(rpcCalls).map((c) => c.args), [{ p_session_id: SESSION }]);
  assert(logged.some((m) => m.includes("the close returned no generation; session reopen")), logged.join("|"));
});

// ...except after a refusal that means the tab moved on.
Deno.test("#4490 reopen: a close with no generation and a moved-on refusal reopens nothing", async () => {
  const { client, rpcCalls } = fakeClient();
  const logged: string[] = [];
  await withUnsentTabBillReopen(
    client,
    SESSION,
    () => Promise.resolve(staffFail("tab_bill_not_sendable")),
    (message) => logged.push(message),
  );
  assertEquals(rpcCalls.length, 0);
  assert(logged.some((m) => m.includes("the close returned no generation; the tab moved on")), logged.join("|"));
});


Deno.test("#3645 reopen: a 4xx whose body is not JSON still reopens", async () => {
  const { client, rpcCalls } = fakeClient();
  await withUnsentTabBillReopen(
    client,
    SESSION,
    () => Promise.resolve(new Response("tab_bill_not_sendable", { status: 409 })),
    quiet,
  );
  assertEquals(reopenCalls(rpcCalls).length, 1, "only a JSON error code is read as superseded");
});

Deno.test("#3645 reopen: a throw answers 500 internal_error and reopens once", async () => {
  const { client, rpcCalls } = fakeClient({
    rpc: { [REOPEN_UNSENT_TAB_BILL_RPC]: { data: { reopened: true, retired: 0 } } },
  });
  const response = await withUnsentTabBillReopen(
    client,
    SESSION,
    () => Promise.reject(new Error("findReplayableVenueOrder exploded")),
    quiet,
  );
  assertEquals(response.status, 500);
  assertEquals(await response.json(), {
    error: "internal_error",
    message: "Something went wrong. Nothing has been charged.",
  });
  assertEquals(reopenCalls(rpcCalls).length, 1);
});

for (const status of [200, 201, 204]) {
  Deno.test(`#3645 reopen: a ${status} (the bill is out) never reopens`, async () => {
    const { client, rpcCalls } = fakeClient();
    const original = status === 204
      ? new Response(null, { status })
      : jsonResponse({ kind: "requires_payment", orderId: ORDER }, status);
    const response = await withUnsentTabBillReopen(
      client,
      SESSION,
      () => Promise.resolve(original),
      quiet,
    );
    assertStrictEquals(response, original);
    assertEquals(rpcCalls.length, 0);
  });
}

Deno.test("#3645 reopen: 399 does not reopen, 400 does (the boundary)", async () => {
  const a = fakeClient();
  await withUnsentTabBillReopen(a.client, SESSION, () => Promise.resolve(new Response("x", { status: 399 })), quiet);
  assertEquals(a.rpcCalls.length, 0);
  const b = fakeClient();
  await withUnsentTabBillReopen(b.client, SESSION, () => Promise.resolve(new Response("x", { status: 400 })), quiet);
  assertEquals(reopenCalls(b.rpcCalls).length, 1);
});

const REOPEN_FAILURES: Array<[string, RpcAnswer]> = [
  ["PGRST202 (migration not applied)", {
    error: { code: "PGRST202", message: "Could not find the function public.issue_3645_reopen_unsent_tab_bill(p_session_id) in the schema cache" },
  }],
  ["a database error", { error: { code: "40001", message: "could not serialize access" } }],
  ["an RPC that throws", () => {
    throw new Error("network down");
  }],
  ["reopened:false bill_out", { data: { reopened: false, reason: "bill_out" } }],
  ["reopened:false superseded", { data: { reopened: false, reason: "superseded" } }],
];

for (const [label, answer] of REOPEN_FAILURES) {
  Deno.test(`#3645 reopen: ${label} still returns the original refusal`, async () => {
    const { client, rpcCalls } = fakeClient({
      rpc: { [REOPEN_UNSENT_TAB_BILL_RPC]: answer },
    });
    const logged: string[] = [];
    const original = staffFail("buyer_name_required");
    const response = await withUnsentTabBillReopen(
      client,
      SESSION,
      closedAt(4, () => Promise.resolve(original)),
      (message) => logged.push(message),
    );
    assertStrictEquals(response, original);
    assertEquals(response.status, 400);
    assertEquals((await response.json()).error, "buyer_name_required");
    // PGRST202 on both calls (neither migration applied): generation, then
    // the session fallback; anything else: one call.
    assertEquals(
      reopenCalls(rpcCalls).length,
      label.startsWith("PGRST202") ? 2 : 1,
    );
    assert(logged.length >= 1, "the failed or refused reopen is logged");
  });
}

Deno.test("#3645 reopen: reopenUnsentTabBill never throws", async () => {
  const { client } = fakeClient({
    rpc: {
      [REOPEN_UNSENT_TAB_BILL_RPC]: () => {
        throw new Error("boom");
      },
    },
  });
  await reopenUnsentTabBill(
    client,
    SESSION,
    { closeGeneration: 4 },
    quiet,
  );
});

Deno.test("#3645 isMissingRpcError: PGRST202, or a missing-function error naming the CALLED rpc", () => {
  const rpc = TAB_SEND_BILL_RPC;
  assert(isMissingRpcError({ code: "PGRST202", message: "" }, rpc));
  assert(isMissingRpcError(
    { code: "42883", message: `function public.${rpc}(uuid, uuid, jsonb) does not exist` },
    rpc,
  ));
  assert(isMissingRpcError(
    { message: `Could not find the function public.${rpc}(p_order_id, p_reprice, p_session_id) in the schema cache` },
    rpc,
  ));
  assert(isMissingRpcError(
    { message: `function public.${REOPEN_UNSENT_TAB_BILL_RPC}(uuid) does not exist` },
    REOPEN_UNSENT_TAB_BILL_RPC,
  ));
  // An inner 42883: the RPC exists and calls something that does not. Real
  // failure, never a fallback.
  assert(!isMissingRpcError(
    { code: "42883", message: "function public.pg_venue_order_helper(uuid) does not exist" },
    rpc,
  ));
  assert(!isMissingRpcError({ code: "42883", message: "" }, rpc));
  assert(!isMissingRpcError(
    { message: "function public.something_else(uuid) does not exist" },
    rpc,
  ));
  // The OTHER rpc's name does not count for this one.
  assert(!isMissingRpcError(
    { code: "42883", message: `function public.${REOPEN_UNSENT_TAB_BILL_RPC}(uuid) does not exist` },
    rpc,
  ));
  // Naming the rpc is not enough without a missing-function signal.
  assert(!isMissingRpcError({ code: "P0001", message: `${rpc}: tab_not_open` }, rpc));
  assert(!isMissingRpcError({ code: "40001", message: "could not serialize access" }, rpc));
  assert(!isMissingRpcError(null, rpc));
  assert(!isMissingRpcError("PGRST202", rpc));
});

Deno.test("#3645 send bill: an inner 42883 refuses order_total_invalid and never falls back", async () => {
  const { client, updates } = fakeClient({
    rpc: {
      [TAB_SEND_BILL_RPC]: {
        error: { code: "42883", message: "function public.pg_venue_order_helper(uuid) does not exist" },
      },
    },
  });
  const result = await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: SESSION, reprice: REPRICE },
    quiet,
  );
  assertEquals(result, { ok: false, code: "order_total_invalid" });
  assertEquals(updates.length, 0, "no PostgREST fallback write");
});

Deno.test("#3645 send bill: a 42883 naming the send-bill rpc falls back", async () => {
  const { client, updates } = fakeClient({
    rpc: {
      [TAB_SEND_BILL_RPC]: {
        error: { code: "42883", message: `function public.${TAB_SEND_BILL_RPC}(uuid, uuid, jsonb) does not exist` },
      },
    },
  });
  const result = await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: SESSION, reprice: REPRICE },
    quiet,
  );
  assertEquals(result, { ok: true, resume: false });
  assertEquals(updates.length, 1);
});

// ---------------------------------------------------------------------------
// applyVenueOrderReprice — the send-bill gate before any provider call.
// ---------------------------------------------------------------------------
const REPRICE = {
  money_path: "mingla",
  provider: "stripe",
  total_cents: 4200,
  subtotal_cents: 3600,
  metadata: { tab_settlement: true, settlement_method: "bill_to_phone" },
};

Deno.test("#3645 send bill: tab path, RPC ok:true proceeds with the full reprice and no PostgREST write", async () => {
  const { client, rpcCalls, updates } = fakeClient({
    rpc: { [TAB_SEND_BILL_RPC]: { data: { ok: true } } },
  });
  const result = await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: SESSION, reprice: REPRICE },
    quiet,
  );
  assertEquals(result, { ok: true, resume: false });
  assertEquals(rpcCalls, [{
    name: TAB_SEND_BILL_RPC,
    args: { p_session_id: SESSION, p_order_id: ORDER, p_reprice: REPRICE },
  }]);
  assertEquals(updates.length, 0);
});

// #4490: a bill already on the Mingla rail is resumed, never sent again.
Deno.test("#4490 send bill: tab path, resume:true answers resume and writes nothing", async () => {
  const { client, updates } = fakeClient({
    rpc: { [TAB_SEND_BILL_RPC]: { data: { ok: true, resume: true } } },
  });
  const result = await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: SESSION, reprice: REPRICE },
    quiet,
  );
  assertEquals(result, { ok: true, resume: true });
  assertEquals(updates.length, 0);
});

for (const resume of [false, "true", 1, null, {}]) {
  Deno.test(`#4490 send bill: tab path, resume ${JSON.stringify(resume)} is a first send`, async () => {
    const { client } = fakeClient({
      rpc: { [TAB_SEND_BILL_RPC]: { data: { ok: true, resume } } },
    });
    const result = await applyVenueOrderReprice(
      client,
      { orderId: ORDER, sessionId: SESSION, reprice: REPRICE },
      quiet,
    );
    assertEquals(result, { ok: true, resume: false });
  });
}

for (const sessionId of [null, SESSION]) {
  const label = sessionId === null ? "single order" : "tab fallback (PGRST202)";
  Deno.test(`#4490 send bill: ${label}, 0 rows on an order pending on the rail resumes`, async () => {
    const { client, updates, reads } = fakeClient({
      rpc: { [TAB_SEND_BILL_RPC]: { error: { code: "PGRST202", message: "" } } },
      updateRows: [],
      current: { money_path: "mingla", payment_status: "pending" },
    });
    const result = await applyVenueOrderReprice(
      client,
      { orderId: ORDER, sessionId, reprice: REPRICE },
      quiet,
    );
    assertEquals(result, { ok: true, resume: true });
    assertEquals(updates.length, 1, "only the guarded reprice, which matched nothing");
    assertEquals(reads, ["money_path, payment_status"]);
  });
  for (
    const [what, current, currentError] of [
      ["paid", { money_path: "mingla", payment_status: "paid" }, null],
      ["failed", { money_path: "mingla", payment_status: "failed" }, null],
      ["still venue_collected", { money_path: "venue_collected", payment_status: "pending" }, null],
      ["gone", null, null],
      ["unreadable", null, { message: "boom" }],
    ] as const
  ) {
    Deno.test(`#4490 send bill: ${label}, 0 rows on an order ${what} keeps today's refusal`, async () => {
      const { client } = fakeClient({
        rpc: { [TAB_SEND_BILL_RPC]: { error: { code: "PGRST202", message: "" } } },
        updateRows: [],
        current,
        currentError,
      });
      const result = await applyVenueOrderReprice(
        client,
        { orderId: ORDER, sessionId, reprice: REPRICE },
        quiet,
      );
      assertEquals(result, {
        ok: false,
        code: sessionId === null ? "transition_not_allowed" : "tab_bill_not_sendable",
      });
    });
  }
}

const REASON_CODES: Array<[string, VenueOrderRepriceRefusal]> = [
  ["tab_not_settling", "tab_bill_not_sendable"],
  ["order_busy", "tab_bill_not_sendable"],
  ["totals_changed", "tab_bill_not_sendable"],
  ["order_not_sendable", "tab_bill_not_sendable"],
  ["order_failed", "tab_bill_failed"],
  ["invalid_reprice", "order_total_invalid"],
  ["a_reason_added_later", "tab_bill_not_sendable"],
];
for (const [reason, code] of REASON_CODES) {
  Deno.test(`#3645 send bill: tab path, ok:false ${reason} refuses ${code} without a write`, async () => {
    const { client, updates } = fakeClient({
      rpc: { [TAB_SEND_BILL_RPC]: { data: { ok: false, reason } } },
    });
    const result = await applyVenueOrderReprice(
      client,
      { orderId: ORDER, sessionId: SESSION, reprice: REPRICE },
      quiet,
    );
    assertEquals(result, { ok: false, code });
    assertEquals(tabSendBillRefusalCode(reason), code);
    assertEquals(updates.length, 0, "no fallback write after a refusal");
  });
}

Deno.test("#3645 send bill: tab path, a malformed RPC answer refuses (never treated as ok)", async () => {
  const { client, updates } = fakeClient({
    rpc: { [TAB_SEND_BILL_RPC]: { data: null } },
  });
  const result = await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: SESSION, reprice: REPRICE },
    quiet,
  );
  assertEquals(result, { ok: false, code: "tab_bill_not_sendable" });
  assertEquals(updates.length, 0);
});

Deno.test("#3645 send bill: tab path, an RPC database error refuses order_total_invalid without a write", async () => {
  const { client, updates } = fakeClient({
    rpc: { [TAB_SEND_BILL_RPC]: { error: { code: "40001", message: "could not serialize access" } } },
  });
  const result = await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: SESSION, reprice: REPRICE },
    quiet,
  );
  assertEquals(result, { ok: false, code: "order_total_invalid" });
  assertEquals(updates.length, 0);
});

Deno.test("#3645 send bill: tab path, PGRST202 falls back to the one-row PostgREST reprice incl. subtotal_cents", async () => {
  const { client, updates } = fakeClient({
    rpc: {
      [TAB_SEND_BILL_RPC]: {
        error: { code: "PGRST202", message: "Could not find the function public.issue_3645_tab_send_bill" },
      },
    },
    updateRows: [{ id: ORDER }],
  });
  const result = await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: SESSION, reprice: REPRICE },
    quiet,
  );
  assertEquals(result, { ok: true, resume: false });
  assertEquals(updates.length, 1);
  assertEquals(updates[0].values, REPRICE);
  assertEquals(updates[0].values.subtotal_cents, 3600);
  assertEquals(updates[0].filters, [
    ["id", ORDER],
    ["payment_status", "pending"],
    ["money_path", "venue_collected"],
  ]);
  assertEquals(updates[0].selected, "id");
});

Deno.test("#3645 send bill: tab fallback, 0 rows refuses tab_bill_not_sendable", async () => {
  const { client, updates } = fakeClient({
    rpc: { [TAB_SEND_BILL_RPC]: { error: { code: "PGRST202", message: "" } } },
    updateRows: [],
  });
  const result = await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: SESSION, reprice: REPRICE },
    quiet,
  );
  assertEquals(result, { ok: false, code: "tab_bill_not_sendable" });
  assertEquals(updates.length, 1);
});

Deno.test("#3645 send bill: single order never calls the tab RPC; one row proceeds", async () => {
  const { client, rpcCalls, updates } = fakeClient({ updateRows: [{ id: ORDER }] });
  const result = await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: null, reprice: REPRICE },
    quiet,
  );
  assertEquals(result, { ok: true, resume: false });
  assertEquals(rpcCalls.length, 0);
  assertEquals(updates[0].filters, [
    ["id", ORDER],
    ["payment_status", "pending"],
    ["money_path", "venue_collected"],
  ]);
  assertEquals(updates[0].selected, "id");
});

for (const [label, rows] of [["0 rows", []], ["2 rows", [{ id: "a" }, { id: "b" }]], ["null rows", null]] as const) {
  Deno.test(`#3645 send bill: single order, ${label} refuses transition_not_allowed`, async () => {
    const { client } = fakeClient({ updateRows: rows });
    const result = await applyVenueOrderReprice(
      client,
      { orderId: ORDER, sessionId: null, reprice: REPRICE },
      quiet,
    );
    assertEquals(result, { ok: false, code: "transition_not_allowed" });
  });
}

Deno.test("#3645 send bill: a PostgREST error refuses order_total_invalid (today's answer)", async () => {
  const { client } = fakeClient({ updateError: { message: "check constraint" } });
  const result = await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: null, reprice: REPRICE },
    quiet,
  );
  assertEquals(result, { ok: false, code: "order_total_invalid" });
});

Deno.test("#3645 tab_bill_not_sendable: 409, staff-only, says refresh and nothing new charged", () => {
  assertStrictEquals(venueOrderErrorStatus("tab_bill_not_sendable"), 409);
  assertStrictEquals(
    venueOrderErrorCopy("tab_bill_not_sendable", "staff"),
    "This tab has changed since you opened it. Pull to refresh and try again. Nothing new has been charged.",
  );
  assertStrictEquals(venueOrderErrorCopy("tab_bill_not_sendable", "guest"), null);
});

Deno.test("#3645 tab_bill_failed: 409, staff-only, take payment at the venue (an open card bill is cancelled first), nothing new charged", () => {
  assertStrictEquals(venueOrderErrorStatus("tab_bill_failed"), 409);
  assertStrictEquals(
    venueOrderErrorCopy("tab_bill_failed", "staff"),
    "The last bill sent to the guest's phone didn't go through, so this tab can't be billed to a phone again. Take payment at the venue: an open card bill is cancelled first, so the guest can't be charged twice. Nothing new has been charged.",
  );
  assertStrictEquals(venueOrderErrorCopy("tab_bill_failed", "guest"), null);
});

// ---------------------------------------------------------------------------
// PII: a database error's `details` (a CHECK violation prints the failing row,
// buyer name, email and phone included) and `hint` never reach the log.
// ---------------------------------------------------------------------------
const PII_EMAIL = "guest.person@example.com";
const PII_PHONE = "+447700900123";
const PII_NAME = "Ada Guestperson";
const PII_ERROR = {
  code: "23514",
  message: 'new row for relation "venue_orders" violates check constraint "venue_orders_paid_needs_contact"',
  details: `Failing row contains (${PII_NAME}, ${PII_EMAIL}, ${PII_PHONE}).`,
  hint: `buyer_email=${PII_EMAIL}`,
};

function capture() {
  const lines: unknown[][] = [];
  return {
    lines,
    log: (...args: unknown[]) => {
      lines.push(args);
    },
    text: () => JSON.stringify(lines),
  };
}

function assertNoPii(text: string) {
  for (const secret of [PII_EMAIL, PII_PHONE, PII_NAME, "Failing row", "hint", "details"]) {
    assertEquals(text.includes(secret), false, `log leaked ${secret}: ${text}`);
  }
}

Deno.test("#3645 PII: safeErrorLog keeps only code and message", () => {
  assertEquals(safeErrorLog(PII_ERROR), { code: "23514", message: PII_ERROR.message });
  assertEquals(safeErrorLog(new Error("boom")), { code: null, message: "boom" });
  assertEquals(safeErrorLog(null), { code: null, message: "null" });
});

Deno.test("#3645 PII: the PostgREST fallback error never logs details or hint", async () => {
  const c = capture();
  const { client } = fakeClient({ updateError: PII_ERROR });
  const result = await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: null, reprice: REPRICE },
    c.log,
  );
  assertEquals(result, { ok: false, code: "order_total_invalid" });
  assert(c.lines.length >= 1);
  assert(c.text().includes("23514"), "the code is still logged");
  assertNoPii(c.text());
});

Deno.test("#3645 PII: the tab fallback (PGRST202 then a CHECK error) never logs details", async () => {
  const c = capture();
  const { client } = fakeClient({
    rpc: { [TAB_SEND_BILL_RPC]: { error: { code: "PGRST202", message: "", details: PII_EMAIL } } },
    updateError: PII_ERROR,
  });
  await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: SESSION, reprice: REPRICE },
    c.log,
  );
  assertNoPii(c.text());
});

Deno.test("#3645 PII: a send-bill RPC error never logs details or hint", async () => {
  const c = capture();
  const { client } = fakeClient({ rpc: { [TAB_SEND_BILL_RPC]: { error: PII_ERROR } } });
  const result = await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: SESSION, reprice: REPRICE },
    c.log,
  );
  assertEquals(result, { ok: false, code: "order_total_invalid" });
  assert(c.text().includes("23514"));
  assertNoPii(c.text());
});

Deno.test("#3645 PII: a send-bill refusal logs only its reason", async () => {
  const c = capture();
  const { client } = fakeClient({
    rpc: { [TAB_SEND_BILL_RPC]: { data: { ok: false, reason: "order_busy", row: { buyer_email: PII_EMAIL } } } },
  });
  await applyVenueOrderReprice(
    client,
    { orderId: ORDER, sessionId: SESSION, reprice: REPRICE },
    c.log,
  );
  assert(c.text().includes("order_busy"));
  assertNoPii(c.text());
});

Deno.test("#3645 PII: reopen errors, throws and refusals never log details", async () => {
  const answers: RpcAnswer[] = [
    { error: PII_ERROR },
    { error: { ...PII_ERROR, code: "PGRST202" } },
    () => {
      throw Object.assign(new Error("rpc threw"), { details: PII_EMAIL, hint: PII_PHONE });
    },
    { data: { reopened: false, reason: "bill_out", buyer_email: PII_EMAIL } },
  ];
  for (const answer of answers) {
    const c = capture();
    const { client } = fakeClient({ rpc: { [REOPEN_UNSENT_TAB_BILL_RPC]: answer } });
    await withUnsentTabBillReopen(
      client,
      SESSION,
      () => Promise.resolve(staffFail("buyer_name_required")),
      c.log,
    );
    assert(c.lines.length >= 1);
    assertNoPii(c.text());
  }
});

Deno.test("#3645 PII: a throw from the tab bill logs only code and message", async () => {
  const c = capture();
  const { client } = fakeClient();
  const response = await withUnsentTabBillReopen(
    client,
    SESSION,
    () => Promise.reject(Object.assign(new Error("insert failed"), { details: PII_EMAIL })),
    c.log,
  );
  assertEquals(response.status, 500);
  assert(c.text().includes("insert failed"));
  assertNoPii(c.text());
});
