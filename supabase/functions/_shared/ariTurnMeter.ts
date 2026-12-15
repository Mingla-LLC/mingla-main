// Issue #4637 — one per-turn owner for model usage, spend and phase timings.
// The meter is intentionally provider-agnostic: callers feed it the usage
// returned by each model call, then persist one terminal snapshot.

import {
  GEMINI_INPUT_MICROUSD_PER_TOKEN,
  GEMINI_OUTPUT_MICROUSD_PER_TOKEN,
  GEMINI_PRICING_VERSION,
} from "./geminiModel.ts";
import type { GeminiUsage } from "./agentGemini.ts";
import { AI_MODELS_PRICING_VERSION, type AiProvider } from "./aiModels.ts";
import type { AriModelRouting } from "./ariModelRouting.ts";

export type AriRouteTier = "quick" | "considered" | "deep";
export type AriStreamMode = "streamed" | "buffered" | "none";
export type AriAttemptStatus =
  | "completed"
  | "failed"
  | "stopped"
  | "reconciliation_required";

export interface AriTurnMeterSnapshot {
  input_tokens: number;
  output_tokens: number;
  cached_input_tokens: number;
  thinking_tokens: number;
  model_calls: number;
  estimated_cost_micros: number;
  pricing_version: string;
  phase_ms: Record<string, number>;
  first_progress_ms: number | null;
  first_text_ms: number | null;
  complete_ms: number;
  route_tier: AriRouteTier;
  stream_mode: AriStreamMode;
  runtime_keys: string[];
  attempt_status: AriAttemptStatus;
  answer_ready_ms: number | null;
  first_word_shown_ms: number | null;
  pace_tier: string | null;
  held_ms: number;
}

interface AriTurnMeterOptions {
  startedAtMs?: number;
  now?: () => number;
}

const ARI_TURN_PHASES = [
  // #4599 P11: the steps before the turn's own work, metered too.
  "auth",
  "brief",
  "rollouts",
  "setup",
  "pre_model",
  "intent",
  "context",
  "main_call",
  "tools",
  "followup_call",
  "claim_check",
  "commit",
] as const;

function nonnegativeInteger(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

export class AriTurnMeter {
  private readonly startedAtMs: number;
  private readonly now: () => number;
  private inputTokens = 0;
  private outputTokens = 0;
  private cachedInputTokens = 0;
  private thinkingTokens = 0;
  private modelCalls = 0;
  // Ari multi-model: tokens billed at the Gemini rate card vs calls whose
  // adapter priced them exactly (Claude, OpenAI). Totals above stay inclusive.
  private geminiPricedInputTokens = 0;
  private geminiPricedOutputTokens = 0;
  private providerCostMicros = 0;
  private multiProviderPriced = false;
  private modelRouting: AriModelRouting | null = null;
  private answerProvider: AiProvider | null = null;
  private readonly phaseMs = new Map<string, number>();
  private readonly phaseStartedAt = new Map<string, number>();
  private firstProgressMs: number | null = null;
  private firstTextMs: number | null = null;
  private answerReadyMs: number | null = null;
  private firstWordShownMs: number | null = null;
  private paceTier: string | null = null;
  private paceAnswerStep = false;
  private routeTier: AriRouteTier = "quick";
  private readonly runtimeKeys = new Set<string>();

  constructor(options: AriTurnMeterOptions = {}) {
    this.now = options.now ?? Date.now;
    this.startedAtMs = options.startedAtMs ?? this.now();
    for (const phase of ARI_TURN_PHASES) this.phaseMs.set(phase, 0);
  }

  markModelCallStarted(): void {
    this.modelCalls += 1;
  }

  addModelUsage(usage: GeminiUsage | null | undefined): void {
    // Models earlier in a chain that billed for a rejected response are
    // charged at their own provider's price.
    for (const attempt of usage?.failed_attempts ?? []) {
      this.addModelUsage({ ...attempt, failed_attempts: undefined });
    }
    const input = nonnegativeInteger(usage?.prompt_tokens);
    const output = nonnegativeInteger(usage?.completion_tokens);
    const thinking = nonnegativeInteger(usage?.thinking_tokens);
    this.inputTokens += input;
    this.outputTokens += output;
    this.cachedInputTokens += nonnegativeInteger(usage?.cached_input_tokens);
    this.thinkingTokens += thinking;
    if (
      usage?.provider && usage.provider !== "gemini" &&
      typeof usage.cost_micros === "number"
    ) {
      this.providerCostMicros += nonnegativeInteger(usage.cost_micros);
      this.multiProviderPriced = true;
    } else {
      this.geminiPricedInputTokens += input;
      this.geminiPricedOutputTokens += output + thinking;
    }
  }

  /** Ari multi-model: this turn's per-job model chains (null = Gemini only). */
  setModelRouting(routing: AriModelRouting | null): void {
    this.modelRouting = routing;
  }

  modelRoutingForTurn(): AriModelRouting | null {
    return this.modelRouting;
  }

  /** Record which provider wrote the turn's latest answer. */
  noteAnswerProvider(provider: AiProvider | null | undefined): void {
    this.answerProvider = provider ?? "gemini";
  }

  /** Who wrote the latest answer; the claim check routes away from it. */
  latestAnswerProvider(): AiProvider | null {
    return this.answerProvider;
  }

  startPhase(name: string): void {
    if (!name || this.phaseStartedAt.has(name)) return;
    this.phaseStartedAt.set(name, this.now());
  }

  endPhase(name: string): void {
    const started = this.phaseStartedAt.get(name);
    if (started === undefined) return;
    this.phaseStartedAt.delete(name);
    this.addPhase(name, this.now() - started);
  }

  addPhase(name: string, elapsedMs: number): void {
    if (!name) return;
    const duration = nonnegativeInteger(elapsedMs);
    this.phaseMs.set(name, (this.phaseMs.get(name) ?? 0) + duration);
  }

  markFirstProgress(): void {
    if (this.firstProgressMs === null) this.firstProgressMs = this.elapsed();
  }

  markFirstText(): void {
    if (this.firstTextMs === null) this.firstTextMs = this.elapsed();
  }

  markAnswerReady(): void {
    if (this.answerReadyMs === null) this.answerReadyMs = this.elapsed();
  }

  markFirstWordShown(): void {
    if (this.firstWordShownMs === null) {
      this.firstWordShownMs = this.elapsed();
    }
  }

  setPaceTier(tier: string | null): void {
    this.paceTier = tier?.trim() || null;
  }

  markPaceAnswerStep(): void {
    this.paceAnswerStep = true;
  }

  hasPaceAnswerStep(): boolean {
    return this.paceAnswerStep;
  }

  setRouteTier(tier: AriRouteTier): void {
    this.routeTier = tier;
  }

  markRuntimeKey(key: string | null | undefined): void {
    const normalized = key?.trim();
    if (normalized) this.runtimeKeys.add(normalized);
  }

  snapshot(args: {
    attemptStatus: AriAttemptStatus;
    routeTier?: AriRouteTier;
    streamMode?: AriStreamMode;
    runtimeKeys?: readonly string[];
  }): AriTurnMeterSnapshot {
    for (const name of [...this.phaseStartedAt.keys()]) this.endPhase(name);
    const estimatedCostMicros = Math.ceil(
      this.geminiPricedInputTokens * GEMINI_INPUT_MICROUSD_PER_TOKEN +
        this.geminiPricedOutputTokens * GEMINI_OUTPUT_MICROUSD_PER_TOKEN,
    ) + this.providerCostMicros;
    const answerReadyMs = this.answerReadyMs;
    const firstWordShownMs = this.firstWordShownMs;
    const runtimeKeys = new Set([
      ...this.runtimeKeys,
      ...(args.runtimeKeys ?? []),
    ]);
    if (!runtimeKeys.has("loop_on") && !runtimeKeys.has("loop_off")) {
      runtimeKeys.add("loop_off");
    }
    return {
      input_tokens: this.inputTokens,
      output_tokens: this.outputTokens,
      cached_input_tokens: this.cachedInputTokens,
      thinking_tokens: this.thinkingTokens,
      model_calls: this.modelCalls,
      estimated_cost_micros: estimatedCostMicros,
      // A turn priced only on the Gemini card keeps its historical label, so
      // every existing row and query reads the same as before.
      pricing_version: this.multiProviderPriced
        ? `${GEMINI_PRICING_VERSION}+${AI_MODELS_PRICING_VERSION}`
        : GEMINI_PRICING_VERSION,
      phase_ms: Object.fromEntries(
        [...this.phaseMs.entries()].sort(([a], [b]) => a.localeCompare(b)),
      ),
      first_progress_ms: this.firstProgressMs,
      first_text_ms: this.firstTextMs,
      complete_ms: this.elapsed(),
      route_tier: args.routeTier ?? this.routeTier,
      stream_mode: args.streamMode ?? "none",
      runtime_keys: [...runtimeKeys].sort(),
      attempt_status: args.attemptStatus,
      answer_ready_ms: answerReadyMs,
      first_word_shown_ms: firstWordShownMs,
      pace_tier: this.paceTier,
      held_ms: answerReadyMs !== null && firstWordShownMs !== null
        ? Math.max(0, firstWordShownMs - answerReadyMs)
        : 0,
    };
  }

  private elapsed(): number {
    return nonnegativeInteger(this.now() - this.startedAtMs);
  }
}
