// Ari multi-model — what the Claude, OpenAI and Amazon adapters share: credentials,
// the error shape agent-chat already understands, effort and output sizing,
// and the idle pulse that keeps the live stream warm.

import type { GeminiError, GeminiUsage } from "./agentGemini.ts";
import type { AiProvider } from "./aiModels.ts";
import { linkAriSignal } from "./ariModelDeadline.ts";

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
// Ari's model keys live in ONE bundle secret, ARI_MODEL_KEYS (Seth, 6 Dec
// 2026, #4599): a JSON object with a field per model company. A new company
// becomes a new field, never a new secret.
//
//   anthropic       Claude
//   openai          an OpenAI key just for Ari, so its spend shows separately
//   amazon_bedrock  the Bedrock bearer token for Amazon Ergo
//
// The bundle is read lazily and parsed once. A missing secret, bad JSON, a
// non-object or an empty field means "no key" for that provider: its routing
// entries are skipped and the chain falls through, exactly as before the
// bundle existed. Nothing throws and nothing is logged (never the value, and
// never which field failed). OpenAI falls back to the shared OPENAI_API_KEY
// when the bundle has no openai field.
//
// Nothing here turns a model on: non-Gemini models run only when the
// ari-4637-w2-routing switch lists them.

type AriModelKeyField = "anthropic" | "openai" | "amazon_bedrock";

const ARI_MODEL_KEY_FIELD: Partial<Record<AiProvider, AriModelKeyField>> = {
  anthropic: "anthropic",
  openai: "openai",
  amazon: "amazon_bedrock",
};

let testCredentials: Partial<Record<AiProvider, string | null>> | null = null;
let modelKeyBundle: Partial<Record<AriModelKeyField, string>> | undefined;

/** Tests only: stand in for the deployed secrets. Pass null to clear. */
export function setAriProviderCredentialsForTest(
  credentials: Partial<Record<AiProvider, string | null>> | null,
): void {
  testCredentials = credentials;
}

/** Tests only: forget the parsed ARI_MODEL_KEYS so the next read parses again. */
export function resetAriModelKeysForTest(): void {
  modelKeyBundle = undefined;
}

/** Parses the ARI_MODEL_KEYS bundle. Never throws; unusable input is {}. */
export function parseAriModelKeys(
  raw: string | null | undefined,
): Partial<Record<AriModelKeyField, string>> {
  if (!raw || !raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const keys: Partial<Record<AriModelKeyField, string>> = {};
  for (const field of ["anthropic", "openai", "amazon_bedrock"] as const) {
    const value = (parsed as Record<string, unknown>)[field];
    if (typeof value === "string" && value.trim()) keys[field] = value.trim();
  }
  return keys;
}

function ariModelKeys(): Partial<Record<AriModelKeyField, string>> {
  if (modelKeyBundle === undefined) {
    let raw: string | undefined;
    try {
      raw = Deno.env.get("ARI_MODEL_KEYS");
    } catch {
      raw = undefined;
    }
    modelKeyBundle = parseAriModelKeys(raw);
  }
  return modelKeyBundle;
}

export function ariProviderApiKey(provider: AiProvider): string | null {
  if (testCredentials && provider in testCredentials) {
    return testCredentials[provider] ?? null;
  }
  const field = ARI_MODEL_KEY_FIELD[provider];
  const bundled = field ? ariModelKeys()[field] : undefined;
  if (bundled) return bundled;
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
    signal: parent
      ? linkAriSignal(AbortSignal.any([parent, local.signal]), parent)
      : local.signal,
    abort: (reason) => {
      if (!local.signal.aborted) local.abort(reason);
    },
  };
}
