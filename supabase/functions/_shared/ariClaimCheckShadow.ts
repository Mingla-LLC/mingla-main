// Issue #4599 W2 (spec §6) — the Ergo shadow claim check.
//
// Ergo is off the live claim check. On pilot turns (the routing row still
// lists an Amazon model for claim_check) the same check request is sent to
// Ergo in the background with its own 4-second budget. Its answer is never
// used; only the call is measured. Every shadow call writes one API Health
// row (service "amazon") whose error_text starts with ARI_SHADOW_HEALTH_TAG,
// so the 20-attempt bar can be read straight from api_health_observations:
//
//   select count(*) as attempts,
//          count(*) filter (where ok) as succeeded,
//          percentile_cont(0.9) within group (order by latency_ms) as p90_ms
//   from api_health_observations
//   where service_key = 'amazon'
//     and error_text like 'ari_shadow_claim_check%';
//
// Ergo comes back to the live check only when attempts >= 20, succeeded /
// attempts >= 95% and p90_ms <= 2,500 (ariShadowVerdict).
//
// #4599 rework (gate P3): the cap is a hard 20 under concurrency. Each
// attempt first claims a slot with the atomic ari_claim_shadow_slot RPC
// (migration 20290111034599); no slot, no call. A claim that fails or cannot
// be read stops the shadow (fail closed).

import type { GeminiContentMessage } from "./agentGemini.ts";
import type { AriModelTarget } from "./ariModelRouting.ts";

export const ARI_SHADOW_HEALTH_TAG = "ari_shadow_claim_check";
export const ARI_SHADOW_TIMEOUT_MS = 4_000;
export const ARI_SHADOW_ATTEMPTS = 20;
export const ARI_SHADOW_MIN_SUCCESS = 0.95;
export const ARI_SHADOW_MAX_P90_MS = 2_500;

export interface AriShadowRequest {
  systemPrompt: string;
  contents: GeminiContentMessage[];
  responseSchema: Readonly<Record<string, unknown>>;
  maxOutputTokens?: number;
}

export const ARI_SHADOW_SLOT_KEY = "claim_check_ergo";

export interface AriShadowDeps {
  /**
   * Claims one of the ARI_SHADOW_ATTEMPTS slots atomically: the slot number,
   * or null when every slot is taken.
   */
  claimSlot: () => Promise<number | null>;
  /** One Ergo structured call, tagged with ARI_SHADOW_HEALTH_TAG. */
  call: (
    target: AriModelTarget,
    request: AriShadowRequest & { signal: AbortSignal },
  ) => Promise<unknown>;
}

/**
 * Runs one shadow attempt when a slot is claimed (never more than
 * ARI_SHADOW_ATTEMPTS in all).
 * Never throws and never returns the answer: the caller has already moved
 * on. Returns what happened, for logs and tests.
 */
export async function runAriClaimCheckShadow(
  target: AriModelTarget | null,
  request: AriShadowRequest,
  deps: AriShadowDeps,
): Promise<"no_target" | "bar_reached" | "answered" | "failed"> {
  if (!target) return "no_target";
  try {
    const slot = await deps.claimSlot();
    if (
      typeof slot !== "number" || !Number.isInteger(slot) || slot < 1 ||
      slot > ARI_SHADOW_ATTEMPTS
    ) {
      return "bar_reached";
    }
  } catch (error) {
    console.warn(
      "[ari-claim-check-shadow] slot claim failed",
      error instanceof Error ? error.message.slice(0, 120) : "unknown",
    );
    return "failed";
  }
  try {
    await deps.call(target, {
      ...request,
      signal: AbortSignal.timeout(ARI_SHADOW_TIMEOUT_MS),
    });
    return "answered";
  } catch (error) {
    // Recorded in API Health by the adapter; nothing reaches the host.
    console.info(
      "[ari-claim-check-shadow] attempt failed",
      JSON.stringify({
        kind: (error as { kind?: unknown } | null)?.kind ?? null,
        name: error instanceof Error ? error.name : null,
      }),
    );
    return "failed";
  }
}

export interface AriShadowRow {
  ok: boolean;
  latency_ms: number | null;
}

/** Whether the recorded shadow attempts clear Seth's bar. */
export function ariShadowVerdict(rows: readonly AriShadowRow[]): {
  attempts: number;
  successRate: number;
  p90Ms: number | null;
  passes: boolean;
} {
  const attempts = rows.length;
  const succeeded = rows.filter((row) => row.ok).length;
  const latencies = rows.map((row) => row.latency_ms ?? Infinity).sort((
    a,
    b,
  ) => a - b);
  const p90Ms = attempts === 0
    ? null
    : latencies[Math.min(attempts - 1, Math.ceil(attempts * 0.9) - 1)];
  const successRate = attempts === 0 ? 0 : succeeded / attempts;
  return {
    attempts,
    successRate,
    p90Ms: p90Ms === Infinity ? null : p90Ms,
    passes: attempts >= ARI_SHADOW_ATTEMPTS &&
      successRate >= ARI_SHADOW_MIN_SUCCESS &&
      p90Ms !== null && p90Ms <= ARI_SHADOW_MAX_P90_MS,
  };
}
