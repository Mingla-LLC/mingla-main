// Ari multi-model — THE single source of truth for every model Ari may route
// to, what each costs, and which provider serves it.
//
// WHY ONE FILE. #3526 taught us what happens when a model id is a bare string
// in ten places: a provider retires it and every surface goes down at once.
// Gemini keeps its own owner (geminiModel.ts, guarded by the i-3526 gate); this
// file imports that id rather than restating it, and owns the rest.
//
// WHY A CLOSED LIST. The routing table lives in the database
// (`ari_runtime_versions.config.models`), so an operator can change which
// model does which job without a deploy. A row can only NAME a model listed
// here: an unknown id is dropped, so neither a typo nor a tampered row can
// steer production traffic to an arbitrary model or an unpriced one.
//
// PRICES are per TOKEN in microUSD (the convention of geminiModel.ts and
// ariTurnMeter.ts). Bump AI_MODELS_PRICING_VERSION in the same change as any
// rate below, so a stored cost always names the rate card that produced it.
//
//   Anthropic, published rates (Claude API, 2026-11):
//     claude-opus-5-5    $4.00 in / $20.00 out per 1M, cache read $0.20
//     claude-sonnet-5-5  $2.00 in / $10.00 out per 1M, cache read $0.10
//     claude-haiku-5-5   $0.10 in /  $0.50 out per 1M (prompts up to 100K)
//   OpenAI, https://developers.openai.com/api/docs/pricing (2026-12-03),
//   short-context standard tier:
//     gpt-6.2-astra      $8.00 in / $40.00 out per 1M, cached $0.40
//     gpt-6.2-sol        $2.00 in / $10.00 out per 1M, cached $0.10
//     gpt-6-luna         $0.10 in /  $0.50 out per 1M, cached $0.01
//   Amazon Bedrock, US cross-Region profile (launch rates, 2026-12-02; the
//   global profile is 10% cheaper but may serve outside the US):
//     ergo-1.0           $1.10 in /  $3.30 out per 1M, cached $0.033,
//                        cache write $1.375

import {
  GEMINI_INPUT_MICROUSD_PER_TOKEN,
  GEMINI_MODEL_ID,
  GEMINI_OUTPUT_MICROUSD_PER_TOKEN,
} from "./geminiModel.ts";

export const AI_PROVIDERS = [
  "gemini",
  "anthropic",
  "openai",
  "amazon",
] as const;
export type AiProvider = typeof AI_PROVIDERS[number];

export const AI_MODELS_PRICING_VERSION = "ai-models-2026-12";

export interface AiModelSpec {
  provider: AiProvider;
  id: string;
  inputMicrousdPerToken: number;
  /** Price of an input token served from the provider's prompt cache. */
  cachedInputMicrousdPerToken: number;
  /** Price of an input token written to the cache (Anthropic only). */
  cacheWriteMicrousdPerToken: number;
  /** Output price; reasoning/thinking tokens are billed as output. */
  outputMicrousdPerToken: number;
}

function spec(
  provider: AiProvider,
  id: string,
  inputPerMillion: number,
  cachedPerMillion: number,
  outputPerMillion: number,
  cacheWritePerMillion = inputPerMillion,
): AiModelSpec {
  return {
    provider,
    id,
    inputMicrousdPerToken: inputPerMillion,
    cachedInputMicrousdPerToken: cachedPerMillion,
    cacheWriteMicrousdPerToken: cacheWritePerMillion,
    outputMicrousdPerToken: outputPerMillion,
  };
}

// 1M tokens × $X = X microUSD per token, so the per-million dollar figure is
// the per-token microUSD figure.
const MODELS: readonly AiModelSpec[] = [
  spec(
    "gemini",
    GEMINI_MODEL_ID,
    GEMINI_INPUT_MICROUSD_PER_TOKEN,
    GEMINI_INPUT_MICROUSD_PER_TOKEN,
    GEMINI_OUTPUT_MICROUSD_PER_TOKEN,
  ),
  // Anthropic cache writes cost 1.25× input for the default 5-minute TTL.
  spec("anthropic", "claude-opus-5-5", 4, 0.2, 20, 5),
  spec("anthropic", "claude-sonnet-5-5", 2, 0.1, 10, 2.5),
  // Haiku's cache-read rate is taken as 0.1× input (the standard ratio) until
  // a published figure replaces it; that can only over-state, never hide, cost.
  spec("anthropic", "claude-haiku-5-5", 0.1, 0.01, 0.5, 0.125),
  spec("openai", "gpt-6.2-astra", 8, 0.4, 40),
  spec("openai", "gpt-6.2-sol", 2, 0.1, 10),
  spec("openai", "gpt-6-luna", 0.1, 0.01, 0.5),
  // Amazon has not said whether Ergo's reasoning tokens bill as output; they
  // are priced as output here, which can only over-state cost.
  spec("amazon", "ergo-1.0", 1.1, 0.033, 3.3, 1.375),
];

const BY_KEY = new Map(MODELS.map((model) => [modelKey(model), model]));

function modelKey(model: { provider: string; id: string }): string {
  return `${model.provider}:${model.id}`;
}

/** The registered spec, or null for anything not on the closed list. */
export function aiModelSpec(
  provider: string,
  id: string,
): AiModelSpec | null {
  return BY_KEY.get(modelKey({ provider, id })) ?? null;
}

export function listAiModels(): readonly AiModelSpec[] {
  return MODELS;
}

export interface AiUsageForCost {
  /** Every input token, cached or not. */
  inputTokens: number;
  /** The share of inputTokens read from the provider's cache. */
  cachedInputTokens?: number;
  /** The share of inputTokens written to the cache (Anthropic). */
  cacheWriteTokens?: number;
  /** Every output token, reasoning included. */
  outputTokens: number;
}

/** Integer microUSD for one call, rounded up like the competitor-intel ledger. */
export function aiCallCostMicros(
  model: AiModelSpec,
  usage: AiUsageForCost,
): number {
  const nonNegative = (value: number | undefined) =>
    typeof value === "number" && Number.isFinite(value) && value > 0
      ? value
      : 0;
  const input = nonNegative(usage.inputTokens);
  const cached = Math.min(input, nonNegative(usage.cachedInputTokens));
  const written = Math.min(input - cached, nonNegative(usage.cacheWriteTokens));
  const plain = input - cached - written;
  return Math.ceil(
    plain * model.inputMicrousdPerToken +
      cached * model.cachedInputMicrousdPerToken +
      written * model.cacheWriteMicrousdPerToken +
      nonNegative(usage.outputTokens) * model.outputMicrousdPerToken,
  );
}
