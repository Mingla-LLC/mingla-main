/**
 * #4711 tester adversarial: the always-on bank-add stamp must be idempotent and
 * must never break bank creation or fake success.
 * - already-stamped brand -> exactly one RPC, outcome skipped_already_stamped,
 *   no "flipped" log, bank still created (200)
 * - stamp RPC returns a definite error -> bank still created (200), a
 *   stamp_failed ledger row is written, outcome logged as stamp_failed via
 *   console.error, and no "flipped"/"skipped" success log
 * - stamp RPC error AND the failure-ledger write fails -> 200, outcome
 *   stamp_outcome_unknown (never a success outcome)
 * - flag explicitly TRUE in the bundle still stamps exactly once
 * Fails on revert of #4711 (index.ts at origin/main): the default-off flag
 * dark_skips, so no stamp RPC is ever called.
 */
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";

interface StampMode {
  respond: () => Response;
  ledgerRows: () => unknown[];
  ledgerInsert: () => Response;
}
const STAMP_MODE: StampMode = {
  respond: () => jsonRes("flipped"),
  ledgerRows: () => [],
  ledgerInsert: () => new Response(null, { status: 201 }),
};

const BRAND_ID = "47110000-0000-4000-8000-0000000000a1";
const USER_ID = "47110000-0000-4000-8000-000000000002";

Deno.env.set("SUPABASE_URL", "https://stub-4711.supabase.test");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "stub-service-role-4711");
Deno.env.set("PAYSTACK_SECRET_KEY_TEST", "sk_test_issue4711stub");

const { brandPaystackOnboardHandler } = await import("./index.ts");

interface Recorded {
  stampBodies: Array<Record<string, unknown>>;
  brandUpdates: Array<Record<string, unknown>>;
  ledgerInserts: Array<unknown>;
  logs: string[];
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function routedFetch(
  recorded: Recorded,
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  const req = input instanceof Request ? input : new Request(input, init);
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method;
  const text = method === "GET" || method === "HEAD" ? "" : await req.text();
  const body = text.length > 0 ? JSON.parse(text) : null;

  if (path === "/auth/v1/user") {
    return jsonRes({
      id: USER_ID,
      aud: "authenticated",
      role: "authenticated",
    });
  }
  if (path === "/rest/v1/rpc/biz_can_mutate_payouts_for_brand") {
    return jsonRes(true);
  }
  if (path === "/rest/v1/brand_team_members") {
    return jsonRes({
      mingla_tos_accepted_at: "2026-12-01T00:00:00Z",
      mingla_tos_version_accepted: "1.0",
    });
  }
  if (path === "/rest/v1/brands" && method === "GET") {
    return jsonRes({
      id: BRAND_ID,
      name: "Harmattan Club",
      payment_provider: "paystack",
      payment_country: "NG",
      paystack_subaccount_code: null,
      default_currency: "NGN",
    });
  }
  if (path === "/rest/v1/brands" && method === "PATCH") {
    recorded.brandUpdates.push(body);
    return new Response(null, { status: 204 });
  }
  if (path === "/rest/v1/rpc/resolve_effective_take_rate_bps") {
    return jsonRes([{ effective_take_rate_bps: 150 }]);
  }
  if (path === "/rest/v1/rpc/stamp_payout_hold_cutover") {
    recorded.stampBodies.push(body);
    return STAMP_MODE.respond();
  }
  if (path === "/rest/v1/payout_hold_cutover_migrations") {
    if (method === "GET") return jsonRes(STAMP_MODE.ledgerRows());
    recorded.ledgerInserts.push(body);
    return STAMP_MODE.ledgerInsert();
  }
  if (url.hostname === "api.paystack.co" && path === "/bank/resolve") {
    return jsonRes({
      status: true,
      data: {
        account_name: "HARMATTAN CLUB LTD",
        account_number: "0123456789",
      },
    });
  }
  if (url.hostname === "api.paystack.co" && path === "/subaccount") {
    return jsonRes({
      status: true,
      data: { subaccount_code: "ACCT_issue4711", id: 4711 },
    });
  }
  // Audit, milestone and every other best-effort write: accept and move on.
  return method === "GET" ? jsonRes([]) : new Response(null, { status: 201 });
}

async function runBankAdd(
  deliveryBundle: string | undefined,
): Promise<{ status: number; recorded: Recorded }> {
  if (deliveryBundle === undefined) {
    Deno.env.delete("MINGLA_DELIVERY_FLAGS_JSON");
  } else {
    Deno.env.set("MINGLA_DELIVERY_FLAGS_JSON", deliveryBundle);
  }
  Deno.env.delete("PAYSTACK_PAYOUT_HOLD_ONBOARD_FLIP");

  const recorded: Recorded = {
    stampBodies: [],
    brandUpdates: [],
    ledgerInserts: [],
    logs: [],
  };
  const originalFetch = globalThis.fetch;
  const originalInfo = console.info;
  const originalError = console.error;
  globalThis.fetch = (input, init) => routedFetch(recorded, input, init);
  console.info = (...args: unknown[]) => {
    recorded.logs.push(args.map(String).join(" "));
  };
  console.error = (...args: unknown[]) => {
    recorded.logs.push(args.map(String).join(" "));
  };
  try {
    const res = await brandPaystackOnboardHandler(
      new Request("https://stub-4711.supabase.test/functions/v1/x", {
        method: "POST",
        headers: {
          authorization: "Bearer stub-user-token",
          origin: "https://host.usemingla.com",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          action: "create_subaccount",
          brand_id: BRAND_ID,
          account_number: "0123456789",
          bank_code: "058",
        }),
      }),
    );
    await res.body?.cancel();
    return { status: res.status, recorded };
  } finally {
    globalThis.fetch = originalFetch;
    console.info = originalInfo;
    console.error = originalError;
  }
}

const SANITIZE = { sanitizeOps: false, sanitizeResources: false };

function outcomeLogs(recorded: Recorded): string[] {
  return recorded.logs.filter((l) =>
    l.includes('"paystack_onboarding_auto_stamp"') && l.includes('"outcome"')
  );
}

Deno.test({
  name:
    "#4711 adversarial: already-stamped brand records skipped_already_stamped only",
  ...SANITIZE,
  fn: async () => {
    STAMP_MODE.respond = () => jsonRes("skipped_already_stamped");
    STAMP_MODE.ledgerRows = () => [];
    STAMP_MODE.ledgerInsert = () => new Response(null, { status: 201 });
    const { status, recorded } = await runBankAdd(undefined);
    assertEquals(status, 200);
    assertEquals(recorded.brandUpdates.length, 1);
    assertEquals(recorded.stampBodies.length, 1);
    assertEquals(
      recorded.ledgerInserts.length,
      0,
      "no stamp_failed row for a skip",
    );
    const outs = outcomeLogs(recorded);
    assertEquals(outs.length, 1, outs.join("\n"));
    assert(outs[0].includes('"skipped_already_stamped"'), outs[0]);
    assert(!outs[0].includes('"flipped"'), outs[0]);
  },
});

Deno.test({
  name:
    "#4711 adversarial: stamp RPC error keeps the bank, logs stamp_failed, never success",
  ...SANITIZE,
  fn: async () => {
    STAMP_MODE.respond = () =>
      jsonRes({
        code: "P0001",
        message: "brand_not_found",
        details: null,
        hint: null,
      }, 400);
    STAMP_MODE.ledgerRows = () => [];
    STAMP_MODE.ledgerInsert = () => new Response(null, { status: 201 });
    const { status, recorded } = await runBankAdd(undefined);
    assertEquals(status, 200, "bank creation must not break on a stamp error");
    assertEquals(recorded.brandUpdates.length, 1);
    assertEquals(recorded.stampBodies.length, 1);
    assertEquals(
      recorded.ledgerInserts.length,
      1,
      "a stamp_failed ledger row is written",
    );
    const row = recorded.ledgerInserts[0] as Record<string, unknown>;
    assertEquals(row.result, "stamp_failed");
    const outs = outcomeLogs(recorded);
    assertEquals(outs.length, 1, outs.join("\n"));
    assert(outs[0].includes('"stamp_failed"'), outs[0]);
    assert(
      !outs.some((l) =>
        l.includes('"flipped"') || l.includes('"skipped_already_stamped"')
      ),
    );
  },
});

Deno.test({
  name:
    "#4711 adversarial: stamp error + failed ledger write ends stamp_outcome_unknown, bank kept",
  ...SANITIZE,
  fn: async () => {
    STAMP_MODE.respond = () =>
      jsonRes(
        { code: "XX000", message: "boom", details: null, hint: null },
        500,
      );
    STAMP_MODE.ledgerRows = () => [];
    STAMP_MODE.ledgerInsert = () =>
      jsonRes(
        { code: "42501", message: "denied", details: null, hint: null },
        403,
      );
    const { status, recorded } = await runBankAdd(undefined);
    assertEquals(status, 200);
    assertEquals(recorded.brandUpdates.length, 1);
    assertEquals(recorded.stampBodies.length, 1);
    const outs = outcomeLogs(recorded);
    assertEquals(outs.length, 1, outs.join("\n"));
    assert(outs[0].includes('"stamp_outcome_unknown"'), outs[0]);
  },
});

Deno.test({
  name:
    "#4711 adversarial: bundle flag explicitly TRUE still stamps exactly once",
  ...SANITIZE,
  fn: async () => {
    STAMP_MODE.respond = () => jsonRes("flipped");
    STAMP_MODE.ledgerRows = () => [];
    STAMP_MODE.ledgerInsert = () => new Response(null, { status: 201 });
    const { status, recorded } = await runBankAdd(JSON.stringify({
      schema_version: 3,
      marketing_send_live_enabled: false,
      sms_live_enabled: { ng: false, us: false },
      payment_operations: {
        payout_hold_onboard_flip: false,
        paystack_payout_hold_onboard_flip: true,
        payout_release_execute: false,
        source_refunds_post_disabled: true,
      },
    }));
    assertEquals(status, 200);
    assertEquals(recorded.stampBodies.length, 1);
    const outs = outcomeLogs(recorded);
    assertEquals(outs.length, 1);
    assert(outs[0].includes('"flipped"'));
  },
});
