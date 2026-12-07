/**
 * #4711 regression: adding a Paystack bank (create_subaccount) on a brand whose
 * payout_hold_cutover_at is still NULL must always attempt the idempotent
 * stamp_payout_hold_cutover RPC, whatever the delivery bundle says. Before
 * #4711 the call was gated on the paystack_payout_hold_onboard_flip delivery
 * flag, which is off in production, so the bank add logged `dark_skip` and the
 * brand could never collect online (District 10, 1 Dec 2026).
 *
 * The handler runs end to end against a routed fetch stub: no network, no
 * database. The delivery bundle is deliberately absent AND explicitly set with
 * the flag false; both must still stamp.
 */
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";

const BRAND_ID = "47110000-0000-4000-8000-000000000001";
const USER_ID = "47110000-0000-4000-8000-000000000002";

Deno.env.set("SUPABASE_URL", "https://stub-4711.supabase.test");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "stub-service-role-4711");
Deno.env.set("PAYSTACK_SECRET_KEY_TEST", "sk_test_issue4711stub");

const { brandPaystackOnboardHandler } = await import("./index.ts");

interface Recorded {
  stampBodies: Array<Record<string, unknown>>;
  brandUpdates: Array<Record<string, unknown>>;
  logs: string[];
  sentryPosts: string[];
}

// #4711 rework (P3-1): how the stamp RPC answers in the next run.
const STAMP = { fail: false };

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
    if (STAMP.fail) {
      return jsonRes({ code: "P0001", message: "stamp refused", details: null, hint: null }, 400);
    }
    return jsonRes("flipped");
  }
  if (url.hostname === "sentry.issue4711.test") {
    recorded.sentryPosts.push(text);
    return jsonRes({ id: "x" });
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

  const recorded: Recorded = { stampBodies: [], brandUpdates: [], logs: [], sentryPosts: [] };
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

function assertStamped(status: number, recorded: Recorded): void {
  assertEquals(status, 200);
  assertEquals(recorded.brandUpdates.length, 1);
  assertEquals(
    recorded.brandUpdates[0].paystack_subaccount_code,
    "ACCT_issue4711",
  );
  assertEquals(recorded.stampBodies.length, 1);
  assertEquals(recorded.stampBodies[0].p_brand_id, BRAND_ID);
  assertEquals(recorded.stampBodies[0].p_stripe_account_id, null);
  assertEquals(
    recorded.stampBodies[0].p_reason,
    "paystack_onboarding_auto_stamp",
  );
  assert(
    !recorded.logs.some((line) => line.includes('"dark_skip"')),
    `bank add must never dark_skip; logs: ${recorded.logs.join("\n")}`,
  );
  assert(
    recorded.logs.some((line) =>
      line.includes('"paystack_onboarding_auto_stamp"') &&
      line.includes('"flipped"')
    ),
    `expected a flipped stamp log; logs: ${recorded.logs.join("\n")}`,
  );
}

// supabase-js starts auth refresh intervals per client; they are not ours.
const SANITIZE = { sanitizeOps: false, sanitizeResources: false };

Deno.test({
  name:
    "#4711 bank add with NULL cutover stamps when the delivery bundle is absent",
  ...SANITIZE,
  fn: async () => {
    const { status, recorded } = await runBankAdd(undefined);
    assertStamped(status, recorded);
  },
});

Deno.test({
  name:
    "#4711 bank add with NULL cutover stamps even when the Paystack onboard flag is false",
  ...SANITIZE,
  fn: async () => {
    const { status, recorded } = await runBankAdd(JSON.stringify({
      schema_version: 3,
      marketing_send_live_enabled: false,
      sms_live_enabled: { ng: false, us: false },
      payment_operations: {
        payout_hold_onboard_flip: false,
        paystack_payout_hold_onboard_flip: false,
        payout_release_execute: false,
        source_refunds_post_disabled: true,
      },
    }));
    assertStamped(status, recorded);
  },
});

Deno.test({
  name: "#4711 rework P3-1: a failed bank-add stamp goes to monitoring (structured error + Sentry), not only console.error",
  ...SANITIZE,
  fn: async () => {
    STAMP.fail = true;
    Deno.env.set("SENTRY_DSN", "https://publickey@sentry.issue4711.test/4711");
    try {
      const { status, recorded } = await runBankAdd(undefined);
      assertEquals(status, 200, "the bank add still succeeds");
      assertEquals(recorded.stampBodies.length, 1);
      // Telemetry is fire-and-forget: let the Sentry post land.
      for (let i = 0; i < 20 && recorded.sentryPosts.length === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const structured = recorded.logs.find((line) =>
        line.includes('"level":"error"') &&
        line.includes('"message":"paystack_onboarding_auto_stamp"') &&
        line.includes('"outcome":"stamp_failed"')
      );
      assert(structured, `expected a structured error log; logs: ${recorded.logs.join("\n")}`);
      assertEquals(recorded.sentryPosts.length, 1, "one Sentry event");
      assert(recorded.sentryPosts[0].includes("paystack_onboarding_auto_stamp:stamp_failed"));
    } finally {
      STAMP.fail = false;
      Deno.env.delete("SENTRY_DSN");
    }
  },
});
