// MINGLA-INVARIANT: I-ARI-DIFFICULTY-CAPPED | issue #4637 | Answer-call difficulty is the maximum of trusted intent and deterministic signals, then daily spend and per-brand deep limits may only lower it; a budget-read failure selects quick and never blocks the turn.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ariGeminiRouteOptions,
  ariRoutingConfig,
  capAriDifficulty,
  deterministicAriDifficulty,
  resolveAriDifficulty,
  shouldRetryAriAtQuick,
} from "../ariDifficultyRouting.ts";
import { parseAriIntentRead } from "../ariIntentRead.ts";

Deno.test("#4637 deterministic signals can raise but never lower intent", () => {
  assertEquals(
    deterministicAriDifficulty({ message: "What's my next event?" }).tier,
    "quick",
  );
  assertEquals(
    deterministicAriDifficulty({
      message: "15% off ₦35,000 for 18 people, what do I collect?",
    }).tier,
    "considered",
  );
  assertEquals(
    deterministicAriDifficulty({
      message: "Plan three events in December with ad spend and margins.",
    }).tier,
    "deep",
  );
  const deterministic = deterministicAriDifficulty({
    message:
      "Compare two events, calculate 15% of $400, and plan the margin under capacity constraints? Also draft the guest message?",
  });
  assertEquals(deterministic.tier, "deep");
  const resolved = resolveAriDifficulty({
    deterministic,
    intentTier: "quick",
    intentReasons: [],
    intentConfidence: 0.99,
  });
  assertEquals(resolved.tier, "deep");
});

Deno.test("#4637 spend and deep caps only lower routing", () => {
  const config = ariRoutingConfig({
    daily_budget_micros: 20_000_000,
    deep_turns_per_brand_per_day: 20,
    deep_model: "gemini-3.0-flash",
  });
  assertEquals(
    capAriDifficulty({
      desired: "deep",
      config,
      spentMicros: 2,
      deepTurns: 20,
    }),
    { tier: "considered", capped: true },
  );
  assertEquals(
    capAriDifficulty({
      desired: "considered",
      config,
      spentMicros: 20_000_000,
      deepTurns: 0,
    }),
    { tier: "quick", capped: true },
  );
  assertEquals(
    capAriDifficulty({
      desired: "deep",
      config: { ...config, daily_budget_micros: 0 },
      spentMicros: 0,
      deepTurns: 0,
    }),
    { tier: "quick", capped: true },
  );
  assertEquals(ariGeminiRouteOptions("deep", config), {
    thinkingLevel: "medium",
    maxOutputTokens: 3_000,
    runtimeModelId: "gemini-3.0-flash",
  });
});

Deno.test("#4637 intent read accepts bounded difficulty and read-question target", () => {
  const parsed = parseAriIntentRead({
    intent: "question",
    target: "list_events",
    confidence: 0.9,
    difficulty: "considered",
    difficulty_reasons: ["comparison"],
    stated_values: {},
  }, {
    toolNames: new Set(["list_events"]),
    openFlow: null,
  });
  assertEquals(parsed?.target, "list_events");
  assertEquals(parsed?.difficulty, "considered");
  assertEquals(parsed?.difficulty_reasons, ["comparison"]);
});

Deno.test("#4637 only a timed-out higher tier retries at quick", () => {
  assertEquals(
    shouldRetryAriAtQuick({
      selectedTier: "deep",
      timedOut: true,
      canRetry: true,
    }),
    true,
  );
  assertEquals(
    shouldRetryAriAtQuick({
      selectedTier: "quick",
      timedOut: true,
      canRetry: true,
    }),
    false,
  );
  assertEquals(
    shouldRetryAriAtQuick({
      selectedTier: "considered",
      timedOut: false,
      canRetry: true,
    }),
    false,
  );
});
