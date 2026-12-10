// Issue #4637 — derive the live-eval identity with the same Deno module graph
// as the edge runtime. The Node-only governance suite cannot truthfully do this.

import { ariRuntimeIdentity } from "../runtime-identity.ts";

const EXPECTED_IDENTITY = {
  prompt_version: "v46",
  model_id: "gemini-3.6-flash",
  tool_registry_digest:
    "08e35c879fd39dd31be5bd0667ac41bd02cb41e997aed532674f1c4d845f7a1c",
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
