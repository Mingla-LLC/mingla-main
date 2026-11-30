// MINGLA-INVARIANT: I-ARI-OLD-CLIENT-UNCHANGED | issue #4637 | A client without Wave 3 feature advertisements receives no new block types or metric series.

import {
  assertEquals,
  assertExists,
  assertFalse,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  ARI_RENDITION_BLOCK_TYPES,
  type AriUiCapabilitiesV2,
  buildGenericProposalRendition,
  buildToolReadRendition,
  parseAriUiCapabilities,
} from "../ariRendition.ts";

const OLD_CAPABILITIES: AriUiCapabilitiesV2 = {
  protocol_version: 2,
  max_schema_version: 2,
  block_version: 1,
  action_version: 1,
  block_types: [...ARI_RENDITION_BLOCK_TYPES],
  graphic_types: ["event"],
  platform: "android",
  app_version: "1.1.6",
  runtime_version: null,
};

Deno.test("#4637 extra blocks stay additive and out of base block_types", () => {
  const parsed = parseAriUiCapabilities({
    ...OLD_CAPABILITIES,
    features: {
      extra_blocks: ["diff", "checklist", "preview", "unsafe"],
      metric_series: 1,
    },
  });
  assertExists(parsed);
  assertEquals(parsed.features?.extra_blocks, ["diff", "checklist", "preview"]);
  assertFalse(parsed.block_types.includes("diff" as never));
  assertEquals(parsed.features?.metric_series, 1);
});

Deno.test("#4637 old clients receive fallbacks and never receive new block types or series", () => {
  const proposal = buildGenericProposalRendition({
    toolName: "update_brand",
    toolArgs: { name: "After" },
    before: { name: "Before" },
    pendingActionId: "pending-2",
    capabilities: OLD_CAPABILITIES,
    shapesEnabled: true,
  });
  assertExists(proposal);
  assertEquals(proposal.blocks[0]?.type, "key_value");
  assertFalse(JSON.stringify(proposal).includes('"type":"diff"'));

  const metrics = buildToolReadRendition({
    toolName: "get_brand_analytics",
    capabilities: OLD_CAPABILITIES,
    shapesEnabled: true,
    result: {
      conversion: {
        customers_driven_30d: 3,
        customers_driven_lifetime: 9,
        value_cents_30d: {
          USD: 1_000,
          previous: 500,
          series: [1, 2, 3],
        },
        value_cents_lifetime: { USD: 5_000 },
      },
    },
  });
  assertExists(metrics);
  assertFalse(JSON.stringify(metrics).includes('"series"'));
});

Deno.test("#4637 rollout-off rendition is byte-compatible with the pre-shape adapter", () => {
  const input = {
    toolName: "list_events",
    capabilities: OLD_CAPABILITIES,
    result: {
      events: [{ title: "One" }, { title: "Two" }, { title: "Three" }],
    },
  };
  assertEquals(
    buildToolReadRendition({ ...input, shapesEnabled: false }),
    buildToolReadRendition(input),
  );
});

Deno.test("#4637 runtime wiring is rollout-gated and persists answer_shape beside rendition", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assertStringIncludes(source, 'const ARI_W3_SHAPES = "ari-4637-w3-shapes"');
  assertStringIncludes(source, "shapesEnabled: w3ShapesOn");
  assertStringIncludes(source, "answer_shape: ariAnswerShapeForRendition");
  assertStringIncludes(source, "readProposalBeforeState(");
  assertStringIncludes(source, "callerClient: userClient");
  assertStringIncludes(source, "answerShapes: w3ShapesOn");
  assertStringIncludes(source, '.eq("brand_id", brandId)');
  assertStringIncludes(
    source,
    '"name,description,contact_email,cover_media_url,cover_media_type,cover_media_poster_url"',
  );
  assertStringIncludes(source, 'client.from(\n      "event_dates",');
  assertStringIncludes(source, '.select("start_at,end_at")');
  assertStringIncludes(source, "visibility,party_types");
  assertStringIncludes(source, "!unguardedArgs.nextState.pending_question");
  assertStringIncludes(source, '!unguardedArgs.text.includes("?")');
  assertStringIncludes(source, "options: suggestions.slice(0, 3)");
  assertStringIncludes(source, "structuredReconciliation");
});
