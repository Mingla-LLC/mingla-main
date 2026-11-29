// MINGLA-INVARIANT: I-4656-MALFORMED-CLIENT-ID-IS-NAMED-400 | issue #4656 | An edge function that receives a malformed client id or idempotency key answers a named 400 before any RPC, maps Postgres 22P02 to that named 400, never returns raw Postgres text, and logs every unknown RPC error with its pg_code before mapping it.
//
// #4656 SC-9 — the Host phone app sent `1a224c42b67-0000-4000-8000-000000000000`
// as `client_request_id`. Postgres raised 22P02 on the uuid argument and
// marketing-send answered 503 BOOK_BLAST_PREVIEW_UNAVAILABLE with nothing in
// its own logs. Now: a malformed id on either confirm path is 400
// BOOK_BLAST_INVALID_ID before any RPC; a 22P02 from an RPC maps to the same
// 400; an unknown RPC error is logged with its pg_code and still returns 503
// (I-4273-STALE-MEANS-STALE preserved: never STALE).
//
// FAILS-ON-REVERT: delete the invalidConfirmIdField checks and the malformed
// confirms reach the RPCs (and answer 409/503); delete the logError call and
// the log case fails; delete the 22P02 mapping and the 22P02 case answers 503.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  bookRpcErrorEnvelope,
  bookRpcErrorResponse,
  handleMarketingSendRequest,
  handlePushCampaignAction,
  invalidConfirmIdField,
} from "./index.ts";

const BAD_ID = "1a224c42b67-0000-4000-8000-000000000000";
const CAMPAIGN = "46560000-0000-4000-8000-000000000001";
const GOOD_REQUEST = "46560000-0000-4000-8000-000000000002";
const ACTOR = "46560000-0000-4000-8000-000000000003";

type Captured = { rpcCalls: string[]; errors: string[] };

/** Stub the network (auth + PostgREST) and console.error for one request. */
async function withStubbedPlatform<T>(run: (captured: Captured) => Promise<T>): Promise<T> {
  const captured: Captured = { rpcCalls: [], errors: [] };
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const ENV_KEYS = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"];
  const savedEnv = ENV_KEYS.map((key) => [key, Deno.env.get(key)] as const);
  Deno.env.set("SUPABASE_URL", "http://stub.supabase.local");
  Deno.env.set("SUPABASE_ANON_KEY", "anon-test-key");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-test-key");
  globalThis.fetch = (input: Request | URL | string, _init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/user")) {
      return Promise.resolve(new Response(JSON.stringify({ id: ACTOR, aud: "authenticated", role: "authenticated" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }));
    }
    const rpc = url.match(/\/rest\/v1\/rpc\/([^?]+)/);
    if (rpc) captured.rpcCalls.push(rpc[1]);
    return Promise.resolve(new Response(JSON.stringify({ code: "XX000", message: "unexpected call in test" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    }));
  };
  console.error = (line: unknown) => captured.errors.push(String(line));
  try {
    return await run(captured);
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
    for (const [key, value] of savedEnv) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
}

function confirmRequest(body: Record<string, unknown>): Request {
  return new Request("http://local/marketing-send", {
    method: "POST",
    headers: { authorization: "Bearer user-jwt", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const confirmBody = (action: string, overrides: Record<string, unknown> = {}) => ({
  action,
  campaign_id: CAMPAIGN,
  client_request_id: BAD_ID,
  quoteHash: "hash",
  quotedAt: new Date().toISOString(),
  expectedCostMinor: null,
  currency: null,
  scheduledFor: null,
  ...overrides,
});

for (const action of ["confirm_combined_v1", "confirm_book_v1", "confirm_people_v2", "confirm_circle_v1"]) {
  Deno.test(`#4656 SC-9 ${action}: a malformed client_request_id is 400 BOOK_BLAST_INVALID_ID with no RPC`, async () => {
    await withStubbedPlatform(async (captured) => {
      const res = await handleMarketingSendRequest(confirmRequest(confirmBody(action)));
      assertEquals(res.status, 400);
      assertEquals(await res.json(), { error: "BOOK_BLAST_INVALID_ID", field: "client_request_id" });
      assertEquals(captured.rpcCalls, []);
    });
  });
}

Deno.test("#4656 SC-9 people confirm: a malformed campaign_id is named too", async () => {
  await withStubbedPlatform(async (captured) => {
    const res = await handleMarketingSendRequest(
      confirmRequest(confirmBody("confirm_combined_v1", { campaign_id: "not-a-uuid", client_request_id: GOOD_REQUEST })),
    );
    assertEquals(res.status, 400);
    assertEquals(await res.json(), { error: "BOOK_BLAST_INVALID_ID", field: "campaign_id" });
    assertEquals(captured.rpcCalls, []);
  });
});

Deno.test("#4656 SC-9 push confirm: a malformed client_request_id is 400 with no RPC", async () => {
  await withStubbedPlatform(async (captured) => {
    const res = await handleMarketingSendRequest(confirmRequest(confirmBody("confirm_push_v1")));
    assertEquals(res.status, 400);
    assertEquals(await res.json(), { error: "BOOK_BLAST_INVALID_ID", field: "client_request_id" });
    assertEquals(captured.rpcCalls, []);
  });
  const calls: string[] = [];
  const supabase = { rpc: (name: string) => { calls.push(name); return Promise.resolve({ data: null, error: null }); } };
  const direct = await handlePushCampaignAction(supabase, ACTOR, {
    action: "confirm_push_v1",
    campaign_id: CAMPAIGN,
    client_request_id: BAD_ID,
  });
  assertEquals(direct.status, 400);
  assertEquals(calls, []);
});

Deno.test("#4656 a missing request id keeps its STALE answer; previews are not affected", () => {
  assertEquals(invalidConfirmIdField(CAMPAIGN, undefined), null);
  assertEquals(invalidConfirmIdField(CAMPAIGN, GOOD_REQUEST), null);
  assertEquals(invalidConfirmIdField(CAMPAIGN, BAD_ID), "client_request_id");
  assertEquals(invalidConfirmIdField("x", GOOD_REQUEST), "campaign_id");
});

Deno.test("#4656 SC-9 a 22P02 from an RPC is 400 BOOK_BLAST_INVALID_ID, never raw Postgres text", async () => {
  await withStubbedPlatform(async (captured) => {
    const res = bookRpcErrorResponse(
      { code: "22P02", message: `invalid input syntax for type uuid: "${BAD_ID}"` },
      "biz_marketing_book_existing_result_v1",
    );
    assertEquals(res.status, 400);
    const body = await res.json();
    assertEquals(body, { error: "BOOK_BLAST_INVALID_ID" });
    assert(!JSON.stringify(body).includes("invalid input syntax"));
    assertEquals(captured.errors.length, 1);
  });
  assertEquals(bookRpcErrorEnvelope("whatever", "22P02"), { error: "BOOK_BLAST_INVALID_ID", status: 400 });
});

Deno.test("#4656 SC-9 an unknown RPC error logs ONE structured line with pg_code and still returns 503 (not STALE)", async () => {
  await withStubbedPlatform(async (captured) => {
    const supabase = {
      rpc: () => Promise.resolve({ data: null, error: { code: "XX000", message: "internal failure" } }),
    };
    const res = await handlePushCampaignAction(supabase, ACTOR, {
      action: "confirm_push_v1",
      campaign_id: CAMPAIGN,
      client_request_id: GOOD_REQUEST,
    });
    assertEquals(res.status, 503);
    assertEquals(await res.json(), { error: "BOOK_BLAST_PREVIEW_UNAVAILABLE" });
    assertEquals(captured.errors.length, 1);
    const line = JSON.parse(captured.errors[0]);
    assertEquals(line.fn, "marketing-send");
    assertEquals(line.pg_code, "XX000");
    assertEquals(line.rpc, "biz_marketing_push_quote_candidates_v1");
    assertEquals(line.level, "error");
  });
});
