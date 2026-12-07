// Issue #4711 rework (tester P1-1, P3-2) — when Ari saved Nigeria as the bank
// country but the payments step failed, the host must be told exactly that:
// the country is saved, online payments aren't ready yet, Mingla has been
// told. Never the generic "Nothing was changed. Try again shortly.", and never
// offered as a retry. A refusal of the caller asks for a brand owner or admin.
// FAILS-ON-REVERT: dropping NIGERIA_* from PARTIAL_FAILURE_COPY
// (ariFailureCopy.ts) fails tests 1 and 2; dropping them from
// mapLegacyAriErrorCode fails test 3.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ariFailureClass, buildAriFailureReply } from "../ariFailureCopy.ts";
import { ARI_ERROR_REGISTRY, mapLegacyAriErrorCode } from "../agentReliability.ts";
import { toolErrorHttpStatus } from "../../agent-confirm-action/executionOutcome.ts";

const TOOL = "set_brand_payout_country";

Deno.test("#4711 rework 1 — NIGERIA_PAYMENTS_NOT_READY: the confirm reply says the country saved and payments are not ready", () => {
  const reply = buildAriFailureReply({ errorCode: "NIGERIA_PAYMENTS_NOT_READY", toolName: TOOL });
  assert(reply.text.includes("Nigeria is saved as the bank country"), reply.text);
  assert(reply.text.includes("online payments for this brand aren't ready yet"), reply.text);
  assert(reply.text.includes("Mingla has been told"), reply.text);
  assert(!/nothing was changed/i.test(reply.text), reply.text);
  assert(!/try again/i.test(reply.text), reply.text);
  assertEquals(reply.structured.failure.changed_anything, true);
  assertEquals(reply.structured.failure.retryable, false);
  assertEquals(ariFailureClass("NIGERIA_PAYMENTS_NOT_READY"), "tool_failed");
});

Deno.test("#4711 rework 2 — NIGERIA_PAYOUTS_NEED_OWNER: asks for a brand owner or admin, never 'Nothing was changed'", () => {
  const reply = buildAriFailureReply({ errorCode: "NIGERIA_PAYOUTS_NEED_OWNER", toolName: TOOL });
  assert(reply.text.includes("Ask a brand owner or admin to set the bank country"), reply.text);
  assert(!/nothing was changed/i.test(reply.text), reply.text);
  assertEquals(reply.structured.failure.class, "permission");
  assertEquals(reply.structured.failure.changed_anything, true);
  assertEquals(reply.structured.failure.retryable, false);
});

Deno.test("#4711 rework 3 — both codes reach the Host as PAYOUT_NOT_READY: not retryable, truthful copy on the client", async () => {
  for (const code of ["NIGERIA_PAYMENTS_NOT_READY", "NIGERIA_PAYOUTS_NEED_OWNER"]) {
    assertEquals(mapLegacyAriErrorCode(code), "PAYOUT_NOT_READY", code);
    assertEquals(toolErrorHttpStatus(code), 409, code);
  }
  assertEquals(ARI_ERROR_REGISTRY.PAYOUT_NOT_READY.safeToRetry, false);
  assertEquals(ARI_ERROR_REGISTRY.PAYOUT_NOT_READY.retryability, "never");
  // The Host client's fallback copy for that envelope code (ariChatErrorCopy.ts).
  const client = await Deno.readTextFile(
    new URL("../../../../mingla-business/src/screens/ari/ariChatErrorCopy.ts", import.meta.url),
  );
  const line = client.match(/PAYOUT_NOT_READY:\s*\n?\s*"([^"]+)"/);
  assert(line, "the Host client has copy for PAYOUT_NOT_READY");
  assert(!/nothing was changed/i.test(line[1]), line[1]);
});

Deno.test("#4711 rework 4 — other codes keep the generic wording", () => {
  const reply = buildAriFailureReply({ errorCode: "HANDLER_THREW" });
  assert(/Nothing was changed/.test(reply.text));
  assertEquals(reply.structured.failure.changed_anything, false);
  assertEquals(reply.structured.failure.retryable, true);
});
