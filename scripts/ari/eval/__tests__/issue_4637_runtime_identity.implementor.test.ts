// Issue #4637 — derive the live-eval identity with the same Deno module graph
// as the edge runtime. The Node-only governance suite cannot truthfully do this.

import { ariRuntimeIdentity } from "../runtime-identity.ts";

const EXPECTED_IDENTITY = {
  prompt_version: "v48",
  model_id: "gemini-3.6-flash",
  // #5022: create_referral_offer rewards with cash or a perk, no voucher.
  tool_registry_digest:
    "d66b7de4e1e2f257ed93ea21207d31423026eaea52b8a0cd0c820af22a7106ce",
  tool_count: 200,
};

Deno.test("#4637 derives the exact prompt, model and unique 200-tool registry", async () => {
  const actual = await ariRuntimeIdentity();
  if (JSON.stringify(actual) !== JSON.stringify(EXPECTED_IDENTITY)) {
    throw new Error(
      `Ari runtime identity drifted: ${JSON.stringify(actual)}`,
    );
  }
});
