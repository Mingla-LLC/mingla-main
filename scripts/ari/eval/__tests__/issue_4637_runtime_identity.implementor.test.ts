// Issue #4637 — derive the live-eval identity with the same Deno module graph
// as the edge runtime. The Node-only governance suite cannot truthfully do this.

import { ariRuntimeIdentity } from "../runtime-identity.ts";

const EXPECTED_IDENTITY = {
  prompt_version: "v48",
  model_id: "gemini-3.6-flash",
  // #4599 R4: list_brands takes an offset (next page of the stable order).
  tool_registry_digest:
    "260a2168a03a0b3aaa05e3431ce2436c21159e5c2379a79f492e8d0a25b97016",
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
