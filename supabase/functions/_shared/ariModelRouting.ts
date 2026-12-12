// Ari multi-model — which model does which job, and in what order to fall
// back when a provider fails.
//
// Ari used to send every call to one Gemini model. Each JOB now has an ordered
// chain of models, read from the governed routing rollout row
// (`ari_runtime_versions.config.models`, the same row that already carries the
// #4637 budget and deep-tier limits), so an operator can give a job to the
// model that is best at it — and roll that out to one brand first through the
// row's audience override — without a deploy:
//
//   "models": {
//     "answer_deep":  ["anthropic:claude-opus-5-5", "openai:gpt-6.2-sol"],
//     "guest_draft":  ["anthropic:claude-opus-5-5"],
//     "claim_check":  ["openai:gpt-6.2-sol", "anthropic:claude-sonnet-5-5"],
//     "cross_check":  true
//   }
//
// RULES, each enforced here rather than trusted from the row:
//   - A job with no chain keeps today's behaviour exactly: the pinned Gemini
//     model through the unchanged Gemini path.
//   - Entries must name a model on the closed list in aiModels.ts; anything
//     else is dropped. A chain is at most three models.
//   - Every configured chain ENDS with the pinned Gemini model unless it
//     already contains a Gemini entry. Gemini is the proven path, so a second
//     provider's outage, refusal or rejected request can never take Ari down —
//     the failure mode that hit every Gemini surface at once on 2026-09-17.
//   - cross_check puts a claim-check model from a DIFFERENT provider than the
//     one that wrote the answer first in line. A model checking its own words
//     tends to agree with itself; a second family does not share its blind
//     spots.

import { AI_PROVIDERS, aiModelSpec, type AiProvider } from "./aiModels.ts";
import { ariProviderApiKey } from "./ariProviderCommon.ts";
import { GEMINI_MODEL_ID } from "./geminiModel.ts";

export const ARI_MODEL_JOBS = [
  "answer_quick",
  "answer_considered",
  "answer_deep",
  "guest_draft",
  "intent",
  "claim_check",
] as const;
export type AriModelJob = typeof ARI_MODEL_JOBS[number];

export interface AriModelTarget {
  provider: AiProvider;
  model: string;
}

export interface AriModelRouting {
  chains: Partial<Record<AriModelJob, readonly AriModelTarget[]>>;
  crossCheck: boolean;
}

export const ARI_MODEL_CHAIN_MAX = 3;

export const ARI_GEMINI_DEFAULT_TARGET: AriModelTarget = Object.freeze({
  provider: "gemini",
  model: GEMINI_MODEL_ID,
});

function parseTarget(entry: unknown): AriModelTarget | null {
  if (typeof entry !== "string") return null;
  const separator = entry.indexOf(":");
  if (separator <= 0) return null;
  const provider = entry.slice(0, separator).trim().toLowerCase();
  const model = entry.slice(separator + 1).trim();
  if (!(AI_PROVIDERS as readonly string[]).includes(provider)) return null;
  const known = aiModelSpec(provider, model);
  return known ? { provider: known.provider, model: known.id } : null;
}

/**
 * Parse `config.models`. Returns null when nothing usable is configured, which
 * every caller treats as "Gemini only, exactly as before".
 */
export function parseAriModelRouting(value: unknown): AriModelRouting | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const chains: Partial<Record<AriModelJob, AriModelTarget[]>> = {};
  for (const job of ARI_MODEL_JOBS) {
    const raw = row[job];
    if (!Array.isArray(raw)) continue;
    const seen = new Set<string>();
    const chain: AriModelTarget[] = [];
    for (const entry of raw) {
      const target = parseTarget(entry);
      if (!target) continue;
      const key = `${target.provider}:${target.model}`;
      if (seen.has(key)) continue;
      seen.add(key);
      chain.push(target);
      if (chain.length === ARI_MODEL_CHAIN_MAX) break;
    }
    if (chain.length > 0) chains[job] = chain;
  }
  const crossCheck = row.cross_check === true;
  if (Object.keys(chains).length === 0 && !crossCheck) return null;
  return { chains, crossCheck };
}

/**
 * The configured models in order, with the pinned Gemini model moved to the
 * end whatever position the configuration gave it, so a chain always ends on
 * Gemini: `[gemini, openai]` runs as `[openai, gemini]`.
 */
function withGeminiLastResort(
  chain: readonly AriModelTarget[],
): AriModelTarget[] {
  return [
    ...chain.filter((target) => target.provider !== "gemini"),
    ARI_GEMINI_DEFAULT_TARGET,
  ];
}

/**
 * The chain for one job, or undefined when the job is not routed (the caller
 * then makes today's Gemini call unchanged).
 */
export function ariModelChain(
  job: AriModelJob,
  routing: AriModelRouting | null | undefined,
): AriModelTarget[] | undefined {
  const chain = routing?.chains[job];
  if (!chain || chain.length === 0) return undefined;
  const resolved = withGeminiLastResort(chain);
  // A chain that resolves to the pinned Gemini model alone IS the default
  // path; report it as unrouted so the call is byte-identical to before.
  return resolved.length === 1 && isGeminiDefault(resolved[0])
    ? undefined
    : resolved;
}

export function isGeminiDefault(target: AriModelTarget): boolean {
  return target.provider === "gemini" && target.model === GEMINI_MODEL_ID;
}

/**
 * The claim check's chain. With cross_check on and a non-Gemini model having
 * written the reply, models from that same provider are dropped, so the first
 * model that can actually run is from a different provider. Models whose
 * provider has no key are dropped first, so an unconfigured model can never
 * hand the check back to the reply's own provider. Gemini stays last, and is
 * always a different provider from the writer here, so a cross-check always
 * has somewhere to land.
 */
export function ariClaimCheckChain(
  routing: AriModelRouting | null | undefined,
  answeredBy: AiProvider | null | undefined,
  available: (target: AriModelTarget) => boolean = (target) =>
    target.provider === "gemini" || ariProviderApiKey(target.provider) !== null,
): AriModelTarget[] | undefined {
  // #4599 W2 (spec §6): Ergo is off the live claim check (it only runs as
  // a shadow, ariClaimCheckShadowTarget), and the check is a two-slot plan:
  // the first other model that can run, then the pinned Gemini model.
  const base = (routing?.chains.claim_check ?? []).filter((target) =>
    target.provider !== "amazon"
  );
  let chain = withGeminiLastResort(base).filter((target) =>
    isGeminiDefault(target) || available(target)
  );
  if (routing?.crossCheck && answeredBy && answeredBy !== "gemini") {
    chain = chain.filter((target) => target.provider !== answeredBy);
  }
  const first = chain.find((target) => target.provider !== "gemini");
  return first ? [first, ARI_GEMINI_DEFAULT_TARGET] : undefined;
}

/**
 * #4599 R2: the rewrite of a flagged reply runs on the model that wrote it
 * (so the voice stays the same), then the pinned Gemini model. Undefined when
 * Gemini wrote the reply or no answer chain names that provider: the call is
 * then today's Gemini call.
 */
export function ariReviseChain(
  routing: AriModelRouting | null | undefined,
  answeredBy: AiProvider | null | undefined,
  available: (target: AriModelTarget) => boolean = (target) =>
    target.provider === "gemini" || ariProviderApiKey(target.provider) !== null,
): AriModelTarget[] | undefined {
  if (!answeredBy || answeredBy === "gemini") return undefined;
  const writer = (["answer_considered", "answer_quick", "answer_deep"] as const)
    .flatMap((job) => routing?.chains[job] ?? [])
    .find((target) => target.provider === answeredBy && available(target));
  return writer ? [writer, ARI_GEMINI_DEFAULT_TARGET] : undefined;
}

/**
 * #4599 W2 (spec §6): the Ergo shadow for the claim check. Named only when the
 * turn's routing row lists an Amazon model for claim_check (the pilot) and
 * its key is set. The shadow is measured and never used.
 */
export function ariClaimCheckShadowTarget(
  routing: AriModelRouting | null | undefined,
  available: (target: AriModelTarget) => boolean = (target) =>
    ariProviderApiKey(target.provider) !== null,
): AriModelTarget | null {
  return (routing?.chains.claim_check ?? []).find((target) =>
    target.provider === "amazon" && available(target)
  ) ?? null;
}

/** Which answer job a turn's difficulty and reasons select. */
export function ariAnswerJob(
  tier: "quick" | "considered" | "deep",
  reasons: readonly string[] | undefined,
  routing: AriModelRouting | null | undefined,
): AriModelJob {
  if (reasons?.includes("guest_draft") && routing?.chains.guest_draft) {
    return "guest_draft";
  }
  return `answer_${tier}`;
}

// ── What each provider can take ────────────────────────────────────────────

/** Inline attachment types each provider reads. Gemini reads them all. */
export function ariProviderReadsMime(
  provider: AiProvider,
  mimeType: string,
): boolean {
  const mime = mimeType.toLowerCase();
  if (provider === "gemini") return true;
  if (mime.startsWith("text/")) return true;
  // Amazon Ergo 1.0 is text only.
  if (provider === "amazon") return false;
  if (mime === "application/pdf") return true;
  if (provider === "anthropic") {
    return ["image/jpeg", "image/png", "image/gif", "image/webp"].includes(
      mime,
    );
  }
  return mime.startsWith("image/");
}

/**
 * Whether a provider can FORCE one of a set of tools. Claude Opus 5.5 and
 * Sonnet 5.5 reject forced tool choice with a 400, and Amazon Ergo does not
 * document it, so a forced call stays on a provider that honours it rather
 * than silently becoming optional.
 */
export function ariProviderForcesTools(provider: AiProvider): boolean {
  return provider === "gemini" || provider === "openai";
}

/**
 * Other providers bill per call. With the day's Ari budget spent, or the spend
 * unknown (its lookup failed), every job stays on Gemini for the turn: the
 * quick tier a spent budget falls back to must not reach a paid model either.
 */
export function ariModelRoutingWithinBudget(
  routing: AriModelRouting | null,
  spend: { available: boolean; spentMicros: number },
  dailyBudgetMicros: number,
): AriModelRouting | null {
  if (!routing) return null;
  if (!spend.available || spend.spentMicros >= dailyBudgetMicros) return null;
  return routing;
}
