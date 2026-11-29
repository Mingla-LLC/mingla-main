// #4656 SC-10 / SC-11 — contact-import execute with a malformed idempotencyKey
// (the Host phone app's old `<base36>-<8>-<8>` randomId fallback) reached
// issue_1775_execute_import(p_idempotency uuid), failed with 22P02, then called
// issue_1775_mark_failed with the same bad key and answered 500 IMPORT_FAILED.
// Now: a named 400 INVALID_IDEMPOTENCY_KEY before any import RPC; a 22P02 from
// any RPC is 400 INVALID_REQUEST with no raw Postgres text; the failure is
// logged with its pg_code and action.
// Invariant: I-4656-MALFORMED-CLIENT-ID-IS-NAMED-400 (declared in
// marketing-send/issue_4656_malformed_client_id.implementor.test.ts).
//
// FAILS-ON-REVERT: delete the idempotencyKey UUID check and the malformed case
// calls issue_1775_execute_import and issue_1775_mark_failed; delete the 22P02
// mapping and the 22P02 case answers 500.
import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.168.0/testing/asserts.ts";
import {
  CONTACT_IMPORT_ATTESTATION_VERSION,
  CONTACT_IMPORT_MAPPING_VERSION,
  renderContactImportAttestation,
} from "./importContract.ts";
import { handler } from "./index.ts";

const BRAND = "46560000-0000-4000-8000-0000000000b1";
const BATCH = "46560000-0000-4000-8000-0000000000b2";
const USER = "46560000-0000-4000-8000-0000000000b3";
const BAD_KEY = "mib2k3l0-4f8a9c1d-2b7e6a5f";
const GOOD_KEY = "46560000-0000-4000-8000-0000000000b4";

type Captured = { rpcCalls: string[]; errors: string[] };

async function withStub(
  executeError: { code: string; message: string } | null,
  run: (captured: Captured) => Promise<void>,
): Promise<void> {
  const captured: Captured = { rpcCalls: [], errors: [] };
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const ENV_KEYS = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"];
  const savedEnv = ENV_KEYS.map((key) => [key, Deno.env.get(key)] as const);
  Deno.env.set("SUPABASE_URL", "http://stub.supabase.local");
  Deno.env.set("SUPABASE_ANON_KEY", "anon-test-key");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "service-test-key");
  const reply = (status: number, body: unknown) =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  globalThis.fetch = (input: Request | URL | string) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/user")) return reply(200, { id: USER, aud: "authenticated", role: "authenticated" });
    if (url.includes("/rest/v1/brands")) return reply(200, { name: "Test Brand" });
    const rpc = url.match(/\/rest\/v1\/rpc\/([^?]+)/)?.[1];
    if (rpc) captured.rpcCalls.push(rpc);
    if (rpc === "issue_1775_import_authorized") return reply(200, true);
    if (rpc === "issue_1775_execute_import" && executeError !== null) return reply(400, { ...executeError, details: null, hint: null });
    return reply(200, null);
  };
  console.error = (line: unknown) => captured.errors.push(String(line));
  try {
    await run(captured);
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
    for (const [key, value] of savedEnv) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
}

const executeRequest = (idempotencyKey: unknown) =>
  new Request("http://local/contact-import", {
    method: "POST",
    headers: { Authorization: "Bearer user-jwt", "content-type": "application/json" },
    body: JSON.stringify({
      action: "execute",
      brandId: BRAND,
      batchId: BATCH,
      accepted: true,
      idempotencyKey,
      previewToken: "token",
      fileSha256: "a".repeat(64),
      normalizedMapping: {},
      mappingVersion: CONTACT_IMPORT_MAPPING_VERSION,
      attestationVersion: CONTACT_IMPORT_ATTESTATION_VERSION,
      attestationText: renderContactImportAttestation("Test Brand"),
    }),
  });

// supabase-js clients start auth refresh timers; the handler owns them, not this test.
const SANITIZE = { sanitizeOps: false, sanitizeResources: false };

Deno.test({ name: "#4656 SC-10 a malformed idempotencyKey is 400 INVALID_IDEMPOTENCY_KEY; execute and mark_failed are never called", ...SANITIZE, fn: async () => {
  for (const key of [BAD_KEY, "", 42, null]) {
    await withStub(null, async (captured) => {
      const res = await handler(executeRequest(key));
      assertEquals(res.status, 400);
      const body = await res.json();
      assertEquals(body.ok, false);
      assertEquals(body.error.code, "INVALID_IDEMPOTENCY_KEY");
      assert(!captured.rpcCalls.includes("issue_1775_execute_import"), "execute_import not called");
      assert(!captured.rpcCalls.includes("issue_1775_mark_failed"), "mark_failed not called");
    });
  }
} });

Deno.test({ name: "#4656 SC-11 a 22P02 from the import RPC is 400 INVALID_REQUEST, logged with pg_code, no raw Postgres text", ...SANITIZE, fn: async () => {
  await withStub({ code: "22P02", message: 'invalid input syntax for type uuid: "x"' }, async (captured) => {
    const res = await handler(executeRequest(GOOD_KEY));
    assertEquals(res.status, 400);
    const body = await res.json();
    assertEquals(body.error.code, "INVALID_REQUEST");
    assert(!JSON.stringify(body).includes("invalid input syntax"), "no raw Postgres text");
    assert(captured.rpcCalls.includes("issue_1775_execute_import"), "the valid key reached the RPC");
    const logged = captured.errors.map((line) => JSON.parse(line)).find((line) => line.fn === "contact-import");
    assert(logged, "one structured log line");
    assertEquals(logged.pg_code, "22P02");
    assertEquals(logged.action, "execute");
  });
} });
