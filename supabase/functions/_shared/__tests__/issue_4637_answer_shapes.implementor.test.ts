import {
  assert,
  assertEquals,
  assertExists,
  assertFalse,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";

import { buildSystemPrompt, PROMPT_VERSION } from "../agentSystemPrompt.ts";
import { ariPromptVersionFor } from "../agentSystemPromptLegacy.ts";
import { ariNextStepSuggestions } from "../ariPresentation/registry.ts";
import { ariStructuredReconciliation } from "../ariRequirements.ts";
import { deterministicEventSettingsAnswer } from "../ariAnswerShape.ts";
import { isOwnerSafe } from "../ariOwnerCopy.ts";
import {
  ARI_RENDITION_BLOCK_TYPES,
  ariAnswerShapeForRendition,
  type AriUiCapabilitiesV2,
  buildGenericProposalRendition,
  buildToolReadRendition,
} from "../ariRendition.ts";

const CAPABILITIES: AriUiCapabilitiesV2 = {
  protocol_version: 2,
  max_schema_version: 2,
  block_version: 1,
  action_version: 1,
  block_types: [...ARI_RENDITION_BLOCK_TYPES],
  graphic_types: ["event", "media", "site", "research", "social"],
  platform: "ios",
  app_version: "1.2.0",
  runtime_version: "1.2.0",
  features: {
    extra_blocks: ["diff", "checklist", "preview"],
    metric_series: 1,
  },
};

Deno.test("#4637 Wave 3 renders sales as currency-safe metrics with bounded trend data", () => {
  const rendition = buildToolReadRendition({
    toolName: "get_brand_analytics",
    capabilities: CAPABILITIES,
    shapesEnabled: true,
    currency: "USD",
    locale: "en-US",
    result: {
      conversion: {
        customers_driven_30d: 12,
        customers_driven_lifetime: 44,
        value_cents_30d: {
          USD: 12_500,
          previous: 10_000,
          period_label: "previous 30 days",
          series: Array.from({ length: 40 }, (_, index) => index + 1),
        },
        value_cents_lifetime: { USD: 98_500 },
      },
      venue: { order_count: 21, rev7d_by_currency: { USD: 7_000 } },
    },
  });
  assertExists(rendition);
  assertEquals(ariAnswerShapeForRendition(rendition), "metrics");
  const metrics = rendition.blocks[0] as {
    type: string;
    items: Array<{
      label: string;
      value: string;
      delta?: { direction: string; percent: number };
      series?: { points: number[] };
    }>;
  };
  assertEquals(metrics.type, "metrics");
  assert(metrics.items.some((item) => item.value === "$125"));
  const valueMetric = metrics.items.find((item) =>
    item.label === "Value · 30 days"
  );
  assertExists(valueMetric);
  assertEquals(valueMetric.delta?.direction, "up");
  assertEquals(valueMetric.delta?.percent, 25);
  assertEquals(valueMetric.series?.points.length, 30);
  assert(rendition.body.length > 0);
});

Deno.test("#4637 Wave 3 turns a three-event comparison into a real table", () => {
  const rendition = buildToolReadRendition({
    toolName: "list_events",
    capabilities: CAPABILITIES,
    shapesEnabled: true,
    preferComparison: true,
    result: {
      events: [
        { title: "Dinner", city: "Brooklyn", status: "live" },
        { title: "Brunch", city: "Queens", status: "draft" },
        { title: "Tasting", city: "Manhattan", status: "live" },
      ],
    },
  });
  assertExists(rendition);
  assertEquals(ariAnswerShapeForRendition(rendition), "table");
  assertEquals(rendition.blocks[0]?.type, "table");
  assertFalse(rendition.body.includes("|"));
});

Deno.test("#4599 event settings prose and visuals use the same evidence rows", () => {
  const result = {
    event: { id: "event-1", title: "Untitled draft" },
    refund_policy_set: false,
    tiers: [],
    headcount: {
      capacity_total: 0,
      tickets_held: 0,
      tickets_held_known: true,
    },
  };
  const rendition = buildToolReadRendition({
    toolName: "get_event_settings",
    capabilities: CAPABILITIES,
    shapesEnabled: true,
    result,
  });
  assertExists(rendition);
  const rows = (rendition.blocks[0] as {
    rows: Array<{ label: string; value: string }>;
  }).rows;
  const prose = deterministicEventSettingsAnswer(result);
  for (const row of rows) {
    assertStringIncludes(prose, `${row.label}: ${row.value}`);
  }
  assertStringIncludes(prose, "Payouts: Not in this event-settings read");
  assertStringIncludes(
    prose,
    "Deposits or instalments: Not in records: no ticket tiers returned",
  );
  assertFalse(prose.includes("—"));
  for (const row of rows) {
    assert(isOwnerSafe(row.label), row.label);
    assert(isOwnerSafe(row.value), row.value);
  }
});

Deno.test("#4599 deposits on a non-trip event read as not offered, not as unset", () => {
  const tiers = [{ name: "General", sells_at_door: true, payment_plan: null }];
  const party = deterministicEventSettingsAnswer({
    event: { id: "e1", title: "Party Night", type: "event" },
    refund_policy_set: true,
    tiers,
  });
  assertStringIncludes(
    party,
    "- Deposits or instalments: Not offered for this event type",
  );
  assertFalse(party.includes("Not set on any tier"));
  const trip = deterministicEventSettingsAnswer({
    event: { id: "t1", title: "Lagos to Accra", type: "trip" },
    refund_policy_set: true,
    tiers,
  });
  assertStringIncludes(trip, "- Deposits or instalments: Not set on any tier");
});

Deno.test("#4599 an empty list read never renders a 'found' card over zero rows", () => {
  for (const shapesEnabled of [true, false]) {
    assertEquals(
      buildToolReadRendition({
        toolName: "list_events",
        capabilities: CAPABILITIES,
        shapesEnabled,
        result: { events: [] },
      }),
      null,
    );
    for (
      const [toolName, result] of [
        ["list_brands", { brands: [] }],
        ["list_discounts", { discounts: [], total: 0 }],
        ["list_event_orders", []],
      ] as const
    ) {
      assertEquals(
        buildToolReadRendition({
          toolName,
          capabilities: CAPABILITIES,
          shapesEnabled,
          result,
        }),
        null,
        toolName,
      );
    }
  }
  // A populated list still renders its card.
  const populated = buildToolReadRendition({
    toolName: "list_events",
    capabilities: CAPABILITIES,
    shapesEnabled: false,
    result: { events: [{ id: "e1", title: "Party Night", status: "live" }] },
  });
  assertExists(populated);
  assertEquals(populated.title, "Your events");
  assert(populated.blocks.length > 0);
});

Deno.test("#4637 Wave 3 update proposals show caller-read before and requested after", () => {
  const rendition = buildGenericProposalRendition({
    toolName: "update_event",
    toolArgs: {
      event_id: "private-id",
      title: "Friday Dinner",
      party_types: ["brunch"],
      visibility: "public",
      reason: "Guests need the corrected event type",
    },
    before: {
      title: "Thursday Dinner",
      party_types: ["dinner"],
      visibility: "private",
    },
    pendingActionId: "pending-1",
    capabilities: CAPABILITIES,
    shapesEnabled: true,
  });
  assertExists(rendition);
  assertEquals(ariAnswerShapeForRendition(rendition), "diff");
  const wire = JSON.stringify(rendition);
  assertStringIncludes(wire, '"before":"Thursday Dinner"');
  assertStringIncludes(wire, '"after":"Friday Dinner"');
  assertStringIncludes(wire, '"before":"dinner"');
  assertStringIncludes(wire, '"after":"brunch"');
  assertFalse(wire.includes('"label":"Reason"'));
  assertFalse(wire.includes("private-id"));
  assertEquals(rendition.actions?.length, 2);
});

Deno.test("#4637 Wave 3 prompt has one answer-shape contract and retains legal refusal", async () => {
  const prompt = buildSystemPrompt(null, [], {
    injectStrictReminder: false,
    includeWebsiteRules: false,
    answerShapes: true,
  });
  assertEquals(PROMPT_VERSION, "v46");
  assertEquals(
    prompt.match(/ANSWER SHAPE — use this for every reply:/g)?.length,
    1,
  );
  assertFalse(prompt.includes("One sentence answers"));
  assertFalse(prompt.includes("coming in a future update"));
  assertStringIncludes(
    prompt,
    "That's not something I can help with — check the Help page or contact support.",
  );
  assertFalse(prompt.includes("WEBSITE RULES:"));

  const rolloutOff = buildSystemPrompt(null, [], {
    injectStrictReminder: false,
    includeWebsiteRules: true,
    answerShapes: false,
  });
  assertEquals(ariPromptVersionFor(true, true), "v46");
  assertEquals(ariPromptVersionFor(true, false), "v44");
  assertFalse(rolloutOff.includes("ANSWER SHAPE — use this for every reply:"));
  assertStringIncludes(rolloutOff, "coming in a future update");
  assertStringIncludes(
    rolloutOff,
    "Answer read and how-to questions fully: dates, numbers and states a tool returned are fine to say.",
  );
  const offDigest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(rolloutOff),
      ),
    ),
  ).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  // #4599 W3: the v44 prompt is byte-identical except the active-brand
  // sentence (spec §3: "Do not infer a missing brand" is replaced).
  assertEquals(
    offDigest,
    "34973e89561e284392f36a10a91e24a844a39782b4ab653e4041adbf83930996",
  );
  assertFalse(rolloutOff.includes("Do not infer a missing brand"));
});

Deno.test("#4637 Wave 3 reconciliation uses the F.6 wire contract", () => {
  assertEquals(
    ariStructuredReconciliation([
      {
        key: "title",
        kind: "deliverable",
        text: "Use the new title",
        status: "satisfied",
        matched_fields: ["title"],
      },
      {
        key: "scope",
        kind: "scope",
        text: "Regular tickets only",
        status: "needs_review",
        matched_fields: [],
      },
    ]),
    {
      v: 1,
      status: "partial",
      covered: [{ text: "Use the new title" }],
      not_covered: [{
        text: "Regular tickets only",
        reason: "needs_value",
      }],
    },
  );
  assertEquals(
    ariStructuredReconciliation([
      {
        key: "guest_copy",
        kind: "content",
        text: "Keep the guest note",
        status: "needs_review",
        matched_fields: [],
      },
    ], { phase: "receipt" }),
    {
      v: 1,
      status: "partial",
      covered: [],
      not_covered: [{
        text: "Keep the guest note",
        reason: "not_saved",
      }],
    },
  );
});

Deno.test("#4637 Wave 3 next steps are server-owned, short, and capped at three", () => {
  for (const topic of ["sales revenue", "website pages", "event readiness"]) {
    const suggestions = ariNextStepSuggestions(topic);
    assert(suggestions.length > 0 && suggestions.length <= 3);
    assert(suggestions.every((suggestion) => suggestion.label.length <= 16));
  }
});
