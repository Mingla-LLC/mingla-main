// Ari multi-model — what the Claude, OpenAI and Amazon adapters share: credentials,
// the error shape agent-chat already understands, effort and output sizing,
// and the idle pulse that keeps the live stream warm.

import type { GeminiError, GeminiUsage } from "./agentGemini.ts";
import type { AiProvider } from "./aiModels.ts";

export type AriProviderErrorKind = GeminiError["kind"] | "refusal";

export interface AriProviderError extends Error {
  kind: AriProviderErrorKind;
  provider: AiProvider;
  status?: number;
  detail?: string;
  /** What the provider billed for a response that was then rejected. */
  usage?: GeminiUsage;
}

export function ariProviderError(
  provider: AiProvider,
  kind: AriProviderErrorKind,
  message: string,
  extra: { status?: number; detail?: string; usage?: GeminiUsage } = {},
): AriProviderError {
  const error = new Error(message) as AriProviderError;
  error.kind = kind;
  error.provider = provider;
  if (extra.status !== undefined) error.status = extra.status;
  if (extra.detail !== undefined) error.detail = extra.detail;
  if (extra.usage !== undefined) error.usage = extra.usage;
  return error;
}

// ── Credentials ────────────────────────────────────────────────────────────
//
// OpenAI: OPENAI_API_KEY is already a governed secret (content moderation,
// curated experiences, the API-health probe), so routing a job to OpenAI adds
// no secret.
//
// Anthropic: there is deliberately NO key read yet. A Claude key would be a
// new Supabase secret; the standing hold in AGENTS.md says none is added
// without Seth's go, and the manifest sits at its approved ceiling. Until he
// approves it, every Claude entry in a routing chain is skipped and the chain
// falls through to its next model. Turning Claude on is: Seth approves the
// name, the secret is set and declared in supabase/secrets.manifest.json and
// the function env contract, and this function reads it.
//
// Amazon: the same hold applies. Ergo on Bedrock needs a Bedrock API key (a
// bearer token, proposed name AWS_BEARER_TOKEN_BEDROCK), which would be a new
// secret; until Seth approves it every Amazon entry is skipped.

let testCredentials: Partial<Record<AiProvider, string | null>> | null = null;

/** Tests only: stand in for the deployed secrets. Pass null to clear. */
export function setAriProviderCredentialsForTest(
  credentials: Partial<Record<AiProvider, string | null>> | null,
): void {
  testCredentials = credentials;
}

export function ariProviderApiKey(provider: AiProvider): string | null {
  if (testCredentials && provider in testCredentials) {
    return testCredentials[provider] ?? null;
  }
  if (provider === "openai") {
    const key = Deno.env.get("OPENAI_API_KEY")?.trim();
    return key ? key : null;
  }
  return null;
}

// ── Effort and output size ─────────────────────────────────────────────────

/**
 * Ari's difficulty router speaks Gemini thinking levels (#4637). Neither
 * other provider has a "minimal": quick turns run at their lowest effort that
 * still reasons, and each step up follows the router.
 */
export function ariProviderEffort(
  thinkingLevel: "minimal" | "low" | "medium" | undefined,
): "low" | "medium" | "high" {
  if (thinkingLevel === "medium") return "high";
  if (thinkingLevel === "low") return "medium";
  return "low";
}

/**
 * Gemini's output cap is the visible answer size (≤ 3,000 tokens). On Claude
 * and OpenAI reasoning tokens count against the same cap, so the visible
 * budget gets reasoning headroom on top; too low a cap cuts the answer off
 * mid-sentence, which costs a retry. Spend stays bounded by the per-day budget
 * in the routing row.
 */
export const ARI_PROVIDER_REASONING_HEADROOM_TOKENS = 8_000;

export function ariProviderMaxOutputTokens(
  visibleCap: number | undefined,
): number {
  const visible = Math.max(
    1,
    Math.min(3_000, Math.floor(visibleCap ?? 1_500)),
  );
  return visible + ARI_PROVIDER_REASONING_HEADROOM_TOKENS;
}

// ── Waiting with a pulse ───────────────────────────────────────────────────

/** Same idle gap as the Gemini stream reader. */
export const ARI_PROVIDER_PULSE_IDLE_MS = 700;

/**
 * Await `promise`, calling `onPulse` after every 700 ms with nothing settled,
 * like the Gemini stream reader, so the host's waiting state keeps moving on
 * every provider. `onPulse` is awaited and its failure is thrown at once:
 * that is how Ari's Stop and attempt-ownership checks end a call, so the
 * caller must cancel the request it was waiting on. A rejection of the
 * abandoned promise is absorbed.
 */
export async function awaitWithPulse<T>(
  promise: Promise<T>,
  onPulse: (() => void | Promise<void>) | undefined,
): Promise<T> {
  if (!onPulse) return await promise;
  promise.catch(() => undefined);
  while (true) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      promise.then((value) => ({ settled: true as const, value })),
      new Promise<{ settled: false }>((resolve) => {
        timer = setTimeout(
          () => resolve({ settled: false }),
          ARI_PROVIDER_PULSE_IDLE_MS,
        );
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
    if (outcome.settled) return outcome.value;
    await onPulse();
  }
}

/**
 * Keeps the caller's control check (Stop, attempt ownership) running while a
 * stream is busy with events that carry no text, such as tool arguments or
 * thinking: those arrive too often for the idle pulse to fire and never reach
 * the text callback. `pulse` goes to awaitWithPulse; `textChecked` follows
 * each awaited text callback; `afterEvent` follows every other event and
 * runs the check once 700 ms have passed without one.
 */
export function ariStreamControl(
  onPulse: (() => void | Promise<void>) | undefined,
): {
  pulse: (() => Promise<void>) | undefined;
  textChecked: () => void;
  afterEvent: () => Promise<void>;
} {
  let lastCheck = Date.now();
  const pulse = onPulse
    ? async () => {
      lastCheck = Date.now();
      await onPulse();
    }
    : undefined;
  return {
    pulse,
    textChecked: () => {
      lastCheck = Date.now();
    },
    afterEvent: async () => {
      if (pulse && Date.now() - lastCheck >= ARI_PROVIDER_PULSE_IDLE_MS) {
        await pulse();
      }
    },
  };
}

/**
 * A signal that aborts with the caller's signal, and that the adapter can
 * abort itself when a callback fails, so the provider request stops at once.
 */
export function ariAttemptController(parent: AbortSignal | undefined): {
  signal: AbortSignal;
  abort: (reason: unknown) => void;
} {
  const local = new AbortController();
  return {
    signal: parent ? AbortSignal.any([parent, local.signal]) : local.signal,
    abort: (reason) => {
      if (!local.signal.aborted) local.abort(reason);
    },
  };
}
