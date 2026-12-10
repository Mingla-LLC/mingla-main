// MINGLA-INVARIANT: I-ARI-ROUTING-PILOT-SCOPED | issue #4599 | Migration 20290111004599 routes only the brand listed in the ari-4637-w2-routing pilot to the Balanced chains, every chain ends on the pinned Gemini model, and any other brand keeps the Gemini-only path.
//
// The models are read from the migration file itself (between the
// ari-models:begin / ari-models:end markers), so this test and the SQL that
// ships cannot drift apart.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { aiModelSpec } from "../aiModels.ts";
import { BEDROCK_CHAT_COMPLETIONS_URL, bedrockModelId } from "../ariAmazon.ts";
import { ariRoutingConfig } from "../ariDifficultyRouting.ts";
import {
  ARI_GEMINI_DEFAULT_TARGET,
  ARI_MODEL_CHAIN_MAX,
  ARI_MODEL_JOBS,
  ariAnswerJob,
  ariClaimCheckChain,
  ariModelChain,
  ariModelRoutingWithinBudget,
  type AriModelTarget,
} from "../ariModelRouting.ts";
import {
  ariRolloutConfigForBrand,
  ariRolloutCovers,
  type AriRolloutRow,
} from "../ariRollout.ts";

const MIGRATION = new URL(
  "../../../migrations/20290111004599_issue_4599_ari_routing_pilot.sql",
  import.meta.url,
);
const SQL = Deno.readTextFileSync(MIGRATION);

function migrationModels(): Record<string, unknown> {
  const block = SQL.split("ari-models:begin")[1]?.split("ari-models:end")[0];
  assert(block, "the migration must keep its ari-models markers");
  const literal = block.match(/'(\{[\s\S]*\})'::jsonb/);
  assert(literal, "the models must be one jsonb literal between the markers");
  return JSON.parse(literal[1]);
}

// The base config 20281207034637 seeded, which the migration guards on.
const SEEDED = {
  issue: 4637,
  slice: 4,
  daily_budget_micros: 20_000_000,
  deep_turns_per_brand_per_day: 20,
  deep_model: null,
};
const HARMATTAN = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const OTHER = "0a0b0c0d-1111-4222-8333-444455556666";

function pilotRow(
  overrides: Partial<AriRolloutRow> = {},
): AriRolloutRow {
  return {
    status: "pilot",
    rollout_percent: 0,
    audience: {
      brand_ids: [HARMATTAN],
      config: { models: migrationModels() },
    },
    ...overrides,
  };
}

const t = (provider: string, model: string): AriModelTarget =>
  ({ provider, model }) as AriModelTarget;
const GEMINI = ARI_GEMINI_DEFAULT_TARGET;

const BALANCED: Record<string, AriModelTarget[]> = {
  answer_quick: [t("anthropic", "claude-haiku-5-5"), GEMINI],
  answer_considered: [t("anthropic", "claude-sonnet-5-5"), GEMINI],
  answer_deep: [
    t("anthropic", "claude-opus-5-5"),
    t("openai", "gpt-6.2-sol"),
    GEMINI,
  ],
  guest_draft: [t("anthropic", "claude-sonnet-5-5"), GEMINI],
  intent: [t("openai", "gpt-6-luna"), GEMINI],
  claim_check: [t("amazon", "ergo-1.0"), t("openai", "gpt-6.2-sol"), GEMINI],
};

Deno.test("#4599 every model the pilot names is on the priced closed list", () => {
  const models = migrationModels();
  assertEquals(
    Object.keys(models).sort(),
    [...ARI_MODEL_JOBS, "cross_check"].sort(),
  );
  assertEquals(models.cross_check, true);
  for (const job of ARI_MODEL_JOBS) {
    const entries = models[job] as string[];
    assert(entries.length > 0 && entries.length < ARI_MODEL_CHAIN_MAX, job);
    for (const entry of entries) {
      const [provider, id] = entry.split(":");
      assert(
        aiModelSpec(provider, id),
        `${entry} must be priced in aiModels.ts`,
      );
    }
  }
});

Deno.test("#4599 Harmattan Club gets the Balanced chains, each ending on Gemini", () => {
  const config = ariRolloutConfigForBrand(SEEDED, [pilotRow()], HARMATTAN);
  const routing = ariRoutingConfig(config);
  assertEquals(routing.daily_budget_micros, 20_000_000);
  assertEquals(routing.deep_turns_per_brand_per_day, 20);
  assert(routing.models, "the pilot brand must be routed");
  assertEquals(routing.models.crossCheck, true);
  for (const job of ARI_MODEL_JOBS) {
    assertEquals(ariModelChain(job, routing.models), BALANCED[job], job);
  }
  // A guest-draft turn takes the guest_draft chain, not the tier's.
  assertEquals(
    ariAnswerJob("considered", ["guest_draft"], routing.models),
    "guest_draft",
  );
});

Deno.test("#4599 any other brand keeps the Gemini-only path", () => {
  const rows = [pilotRow()];
  assertEquals(ariRolloutCovers(rows, HARMATTAN), true);
  assertEquals(ariRolloutCovers(rows, HARMATTAN.toUpperCase()), true);
  for (const brand of [OTHER, null]) {
    assertEquals(ariRolloutCovers(rows, brand), false);
    const routing = ariRoutingConfig(
      ariRolloutConfigForBrand(SEEDED, rows, brand),
    );
    assertEquals(routing.models, null);
    for (const job of ARI_MODEL_JOBS) {
      assertEquals(ariModelChain(job, routing.models), undefined);
    }
  }
});

Deno.test("#4599 pausing or rolling back the pilot returns Harmattan to Gemini", () => {
  for (const status of ["paused", "rolled_back", "draft"]) {
    const rows = [pilotRow({ status })];
    assertEquals(ariRolloutCovers(rows, HARMATTAN), false, status);
    const routing = ariRoutingConfig(
      ariRolloutConfigForBrand(SEEDED, rows, HARMATTAN),
    );
    assertEquals(routing.models, null, status);
  }
});

Deno.test("#4599 scope pin: expanding the row carries the models to bucketed brands", () => {
  // Why the migration header says never to press Expand on this pilot.
  const routing = ariRoutingConfig(
    ariRolloutConfigForBrand(
      SEEDED,
      [pilotRow({ status: "expanding", rollout_percent: 100 })],
      OTHER,
    ),
  );
  assert(routing.models);
});

Deno.test("#4599 a spent or unknown budget keeps the pilot brand on Gemini", () => {
  const routing = ariRoutingConfig(
    ariRolloutConfigForBrand(SEEDED, [pilotRow()], HARMATTAN),
  ).models;
  assert(routing);
  assertEquals(
    ariModelRoutingWithinBudget(routing, {
      available: true,
      spentMicros: 20_000_000,
    }, 20_000_000),
    null,
  );
  assertEquals(
    ariModelRoutingWithinBudget(
      routing,
      { available: false, spentMicros: 0 },
      20_000_000,
    ),
    null,
  );
  assertEquals(
    ariModelRoutingWithinBudget(routing, {
      available: true,
      spentMicros: 19_999_999,
    }, 20_000_000),
    routing,
  );
});

Deno.test("#4599 claim check: cross-provider, and a provider with no key is skipped", () => {
  const routing = ariRoutingConfig(
    ariRolloutConfigForBrand(SEEDED, [pilotRow()], HARMATTAN),
  ).models;
  const all = () => true;
  // Claude wrote the answer: Ergo checks first.
  assertEquals(
    ariClaimCheckChain(routing, "anthropic", all),
    BALANCED.claim_check,
  );
  // GPT wrote the deep answer (Claude failed over): GPT is never its own checker.
  assertEquals(ariClaimCheckChain(routing, "openai", all), [
    t("amazon", "ergo-1.0"),
    GEMINI,
  ]);
  // No Bedrock key: Ergo is skipped and GPT-6.2 Sol checks.
  const noAmazon = (target: AriModelTarget) => target.provider !== "amazon";
  assertEquals(ariClaimCheckChain(routing, "anthropic", noAmazon), [
    t("openai", "gpt-6.2-sol"),
    GEMINI,
  ]);
  // No keys at all: the check is the unchanged Gemini call.
  assertEquals(
    ariClaimCheckChain(routing, "anthropic", () => false),
    undefined,
  );
});

Deno.test("#4599 the migration's guards, kill switch and read-back stay in the file", () => {
  for (
    const needle of [
      "lower(b.slug) = 'harmattanclub' AND b.deleted_at IS NULL",
      "nothing changed",
      "no active brand with slug harmattanclub here; nothing changed",
      "AND r.status IN ('pilot', 'expanding', 'active')",
      "'ari-4637-w2-routing' = ANY (t.runtime_keys)",
      "m.model_version ~ '^(claude|gpt|ergo)-'",
      "m.role = 'assistant'",
      "service_key IN ('anthropic', 'openai', 'amazon')",
      "matches % brands",
      "is not the seeded candidate",
      "is not the seeded draft",
      "already live",
      "rollout_percent = 0",
      "SET status = 'paused'",
      "NEVER press",
    ]
  ) {
    assert(SQL.includes(needle), `migration must keep: ${needle}`);
  }
  // pricing_version is set by any priced non-Gemini call (an intent read, a
  // billed failed attempt), so it must never be the proof that answers moved.
  assert(
    !SQL.includes("pricing_version"),
    "read-back must not rely on pricing_version",
  );
  // The guard compares jsonb, so key order is irrelevant; the literal must
  // still be the one 20281207034637 seeded.
  const seeded = SQL.match(
    /v_seeded_config constant jsonb :=\s*'([^']+)'::jsonb/,
  );
  assert(seeded, "the seeded-config guard must stay in the file");
  assertEquals(JSON.parse(seeded[1]), SEEDED);
});

Deno.test("#4599 Ergo is called in the region it was verified in", () => {
  // Ergo heads the pilot's claim_check chain, so a region the account has no
  // access in would cost every claim check a failed call before GPT-6.2 Sol.
  assertEquals(
    BEDROCK_CHAT_COMPLETIONS_URL,
    "https://bedrock-runtime.us-east-2.amazonaws.com/openai/v1/chat/completions",
  );
  assertEquals(bedrockModelId("ergo-1.0"), "us.amazon.ergo-1.0");
});
