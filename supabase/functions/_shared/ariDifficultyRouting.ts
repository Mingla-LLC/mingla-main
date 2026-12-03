// Issue #4637 — deterministic, capped difficulty routing for answer calls.

import type { AriRouteTier } from "./ariTurnMeter.ts";
import {
  ariAnswerJob,
  ariModelChain,
  type AriModelRouting,
  type AriModelTarget,
  parseAriModelRouting,
} from "./ariModelRouting.ts";

export const ARI_DIFFICULTY_REASONS = [
  "money_math",
  "multi_part",
  "comparison",
  "planning",
  "constraints",
  "guest_draft",
  "ambiguity",
] as const;
export type AriDifficultyReason = typeof ARI_DIFFICULTY_REASONS[number];

export interface AriRoutingConfig {
  daily_budget_micros: number;
  deep_turns_per_brand_per_day: number;
  deep_model: string | null;
  /**
   * Ari multi-model: per-job model chains from the same row's `models` key.
   * null keeps every answer on Gemini, exactly as before.
   */
  models: AriModelRouting | null;
}

export interface AriDifficultyDecision {
  tier: AriRouteTier;
  reasons: AriDifficultyReason[];
}

const RANK: Record<AriRouteTier, number> = {
  quick: 0,
  considered: 1,
  deep: 2,
};

function higher(a: AriRouteTier, b: AriRouteTier): AriRouteTier {
  return RANK[a] >= RANK[b] ? a : b;
}

export function ariRoutingConfig(value: unknown): AriRoutingConfig {
  const row = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const integer = (candidate: unknown, fallback: number): number =>
    typeof candidate === "number" && Number.isSafeInteger(candidate) &&
      candidate >= 0
      ? candidate
      : fallback;
  const model = typeof row.deep_model === "string" &&
      /^gemini-[a-z0-9.-]{1,80}$/i.test(row.deep_model)
    ? row.deep_model
    : null;
  return {
    daily_budget_micros: integer(row.daily_budget_micros, 20_000_000),
    deep_turns_per_brand_per_day: integer(
      row.deep_turns_per_brand_per_day,
      20,
    ),
    deep_model: model,
    models: parseAriModelRouting(row.models),
  };
}

export function deterministicAriDifficulty(args: {
  message: string;
  hasAttachment?: boolean;
  repeatedOrFrustrated?: boolean;
}): AriDifficultyDecision {
  const text = args.message.trim();
  const lower = text.toLowerCase();
  const reasons = new Set<AriDifficultyReason>();
  const moneyTokens = text.match(
    /(?:[$£€₦]|\b\d+(?:[.,]\d+)?\s*(?:%|usd|gbp|eur|ngn|naira|dollars?|pounds?))/gi,
  ) ?? [];
  if (
    moneyTokens.length >= 2 ||
    /\d+(?:\.\d+)?%[^\n]{0,80}(?:[$£€₦]|\d)/.test(text)
  ) {
    reasons.add("money_math");
  }
  const enumerated = text.match(/(?:^|\n)\s*(?:\d+[.)]|[-*])\s+/gm) ?? [];
  if ((text.match(/\?/g) ?? []).length >= 2 || enumerated.length >= 3) {
    reasons.add("multi_part");
  }
  if (/\b(?:compare|vs\.?|versus)\b/.test(lower)) reasons.add("comparison");
  if (/\b(?:plan|budget|profit|margin|breakeven)\b/.test(lower)) {
    reasons.add("planning");
  }
  if (
    /\b(?:capacity|refund|split|constraint|must|except|only if)\b/.test(lower)
  ) {
    reasons.add("constraints");
  }
  if (
    /\b(?:draft|write|announce|email|message|post)\b[^.]{0,80}\b(?:guest|buyer|attendee|customer)s?\b/
      .test(lower)
  ) {
    reasons.add("guest_draft");
  }
  if (text.length > 600 || args.hasAttachment) reasons.add("ambiguity");

  let tier: AriRouteTier = reasons.size > 0 ? "considered" : "quick";
  const multiOfferingPlan =
    /\b(?:several|multiple|two|three|four|five)\b[^.]{0,80}\b(?:events?|trips?|experiences?|offerings?)\b/
      .test(lower) &&
    /\b(?:plan|budget|margin|profit|schedule)\b/.test(lower);
  if (reasons.size >= 3 || multiOfferingPlan || args.repeatedOrFrustrated) {
    tier = "deep";
  }
  return { tier, reasons: [...reasons] };
}

export function resolveAriDifficulty(args: {
  deterministic: AriDifficultyDecision;
  intentTier?: AriRouteTier | null;
  intentReasons?: readonly AriDifficultyReason[];
  intentConfidence?: number;
}): AriDifficultyDecision {
  const trustIntent = (args.intentConfidence ?? 0) >= 0.55;
  return {
    tier: trustIntent && args.intentTier
      ? higher(args.deterministic.tier, args.intentTier)
      : args.deterministic.tier,
    reasons: [
      ...new Set([
        ...args.deterministic.reasons,
        ...(trustIntent ? args.intentReasons ?? [] : []),
      ]),
    ],
  };
}

export function capAriDifficulty(args: {
  desired: AriRouteTier;
  config: AriRoutingConfig;
  spentMicros: number;
  deepTurns: number;
}): { tier: AriRouteTier; capped: boolean } {
  if (args.spentMicros >= args.config.daily_budget_micros) {
    return { tier: "quick", capped: args.desired !== "quick" };
  }
  if (
    args.desired === "deep" &&
    args.deepTurns >= args.config.deep_turns_per_brand_per_day
  ) return { tier: "considered", capped: true };
  return { tier: args.desired, capped: false };
}

export function ariGeminiRouteOptions(
  tier: AriRouteTier,
  config: AriRoutingConfig,
  reasons?: readonly AriDifficultyReason[],
): {
  thinkingLevel: "minimal" | "low" | "medium";
  maxOutputTokens: number;
  runtimeModelId?: string;
  modelChain?: AriModelTarget[];
} {
  // Ari multi-model: the job's model chain rides along with the tier's
  // sizing; absent when the job is not routed, so the call is unchanged.
  const chain = ariModelChain(
    ariAnswerJob(tier, reasons, config.models),
    config.models,
  );
  const routed = chain ? { modelChain: chain } : {};
  if (tier === "deep") {
    return {
      thinkingLevel: "medium",
      maxOutputTokens: 3_000,
      ...(config.deep_model ? { runtimeModelId: config.deep_model } : {}),
      ...routed,
    };
  }
  if (tier === "considered") {
    return { thinkingLevel: "low", maxOutputTokens: 2_000, ...routed };
  }
  return { thinkingLevel: "minimal", maxOutputTokens: 1_500, ...routed };
}

export function shouldRetryAriAtQuick(args: {
  selectedTier: AriRouteTier | undefined;
  timedOut: boolean;
  canRetry: boolean;
}): boolean {
  return args.timedOut && args.canRetry && args.selectedTier !== undefined &&
    args.selectedTier !== "quick";
}
