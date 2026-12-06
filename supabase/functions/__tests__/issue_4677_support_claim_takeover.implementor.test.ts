// #4677 live support: support-claim reads the RPC's refusal as "who has this".
// Run: deno test supabase/functions/__tests__/issue_4677_support_claim_takeover.implementor.test.ts
import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { claimedByOther } from "../support-claim/claimResult.ts";

Deno.test("a PT409 claimed_by_other refusal names the holder", () => {
  assertEquals(claimedByOther({ code: "PT409", message: "claimed_by_other", details: "Kunle Adeyemi" }), "Kunle Adeyemi");
});

Deno.test("a holder name that looks like an email is never shown", () => {
  assertEquals(claimedByOther({ code: "PT409", message: "claimed_by_other", details: "kunle@usemingla.com" }), "Someone else");
  assertEquals(claimedByOther({ code: "PT409", message: "claimed_by_other", details: null }), "Someone else");
});

Deno.test("any other error is not a refusal", () => {
  assertEquals(claimedByOther({ code: "P0001", message: "ticket_not_found", details: null }), null);
  assertEquals(claimedByOther({ code: "PT409", message: "ticket_closed", details: null }), null);
  assertEquals(claimedByOther(null), null);
});
