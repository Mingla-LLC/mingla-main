// ORCH-0821 — Gemini call wrapper for Ari.
//
// Adapted from the proven pattern in supabase/functions/run-place-intelligence-trial/index.ts
// (Gemini 2.5 Flash, MALFORMED_FUNCTION_CALL retry loop, function calling mode ANY).
// Uses GEMINI_API_KEY_ARI (isolated from place-intel quota).

// ORCH-1201 — Layer-C passive health observation (fire-and-forget, best-effort).
import { recordApiCall } from "./apiHealthLog.ts";
// issue #3605 — the two Gemini 3.x contents rules, enforced on the way out.
import { sanitizeGeminiContents } from "./agentGeminiContents.ts";
// issue #3526 — model id + thinking level come from the single source.
import {
  GEMINI_MODEL_ID,
  GEMINI_THINKING_LEVEL_MINIMAL,
  geminiErrorFingerprint,
  geminiGenerateContentUrl,
  geminiStreamGenerateContentUrl,
} from "./geminiModel.ts";
import {
  ARI_MODEL_CALL_MAX_MS,
  ariAbortCode,
  ariCutoffHealthError,
  ariSignalDeadline,
  linkAriSignal,
  markAriSignalDeadline,
} from "./ariModelDeadline.ts";
// Ari multi-model — the per-job model chain, the other providers' adapters.
import type { AiProvider } from "./aiModels.ts";
import {
  ARI_GEMINI_DEFAULT_TARGET,
  type AriModelTarget,
  ariProviderForcesTools,
  ariProviderReadsMime,
  isGeminiDefault,
} from "./ariModelRouting.ts";
import {
  ariProviderApiKey,
  type AriProviderError,
} from "./ariProviderCommon.ts";
import { inlineMimeTypes } from "./ariProviderTranscript.ts";
import { callAnthropicAri, callAnthropicStructured } from "./ariAnthropic.ts";
import { callAmazonAri, callAmazonStructured } from "./ariAmazon.ts";
import { callOpenAIAri, callOpenAIStructured } from "./ariOpenAI.ts";

const MAX_MALFORMED_RETRIES = 2;
const MAX_OUTPUT_TOKENS = 1500;
const LOCAL_MAX_OUTPUT_TOKENS = 384;
const LOCAL_CONTEXT_TOKENS = 32_768;
// Keep an awaited local inference inside agent-chat's 115 s test budget so a
// slow or wedged Ollama request cannot strand the chat beyond the loop deadline.
export const ARI_LOCAL_MODEL_REQUEST_TIMEOUT_MS = 100_000;
const TEMPERATURE = 0.3;

export interface GeminiToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
}

export interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface GeminiContentMessage {
  role: "user" | "model";
  parts: Array<
    | { text: string }
    | { inlineData: { mimeType: string; data: string } }
    // issue #3605 — `thoughtSignature` is the opaque token a Gemini 3.x model
    // returns beside every functionCall. Echoing the call back without it is
    // HTTP 400 "Function call is missing a thought_signature in functionCall
    // parts", which is what silently broke every Ari inline read. Carry it.
    | {
      functionCall: { name: string; args: Record<string, unknown> };
      thoughtSignature?: string;
    }
    | { functionResponse: { name: string; response: Record<string, unknown> } }
  >;
}

export interface GeminiUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cached_input_tokens?: number;
  thinking_tokens?: number;
  /**
   * Ari multi-model: set by the Claude, OpenAI and Amazon adapters only.
   * Absent means the pinned Gemini rate card, which ariTurnMeter applies.
   */
  provider?: AiProvider;
  model?: string;
  /** The call's exact cost in microUSD at the serving model's rates. */
  cost_micros?: number;
  /**
   * What earlier models in the chain billed for responses that were then
   * rejected (a refusal, a cut-off tool call, invalid JSON). The meter adds
   * each at its own provider's price.
   */
  failed_attempts?: GeminiUsage[];
}

export interface GeminiToolCall {
  name: string;
  args: Record<string, unknown>;
  /**
   * issue #3605 — the model's own signature for this call. Undefined only for
   * a provider that did not send one; when it IS present the caller MUST put
   * it back on the functionCall part it echoes into the next request.
   */
  thoughtSignature?: string;
}

export interface GeminiResult {
  textResponse?: string;
  /** Every function call emitted in provider order. */
  toolCalls: GeminiToolCall[];
  /** Compatibility alias for the legacy single-call path. */
  toolCall?: GeminiToolCall;
  usage: GeminiUsage;
  finishReason: string;
  attemptCount: number;
  /** Ari multi-model: which provider and model answered. Absent = Gemini. */
  provider?: AiProvider;
  model?: string;
}

export interface GeminiError extends Error {
  kind:
    | "config"
    | "http"
    | "malformed"
    | "empty"
    | "schema"
    | "unsupported_input";
  status?: number;
  detail?: string;
}

function makeError(
  kind: GeminiError["kind"],
  message: string,
  detail?: { status?: number; detail?: string },
): GeminiError {
  const err = new Error(message) as GeminiError;
  err.kind = kind;
  if (detail?.status !== undefined) err.status = detail.status;
  if (detail?.detail !== undefined) err.detail = detail.detail;
  return err;
}

const PROVIDER_SCHEMA_FIELDS = new Set([
  "type",
  "format",
  "title",
  "description",
  "nullable",
  "enum",
  "maxItems",
  "minItems",
  "properties",
  "required",
  "minProperties",
  "maxProperties",
  "minLength",
  "maxLength",
  "pattern",
  "example",
  "anyOf",
  "propertyOrdering",
  "default",
  "items",
  "minimum",
  "maximum",
]);

const INT64_SCHEMA_FIELDS = new Set([
  "maxItems",
  "minItems",
  "minProperties",
  "maxProperties",
  "minLength",
  "maxLength",
]);

const STRING_SCHEMA_FIELDS = new Set([
  "format",
  "title",
  "description",
  "pattern",
]);

const STRING_ARRAY_SCHEMA_FIELDS = new Set([
  "required",
  "propertyOrdering",
]);

const PROVIDER_TYPES = new Set([
  "STRING",
  "NUMBER",
  "INTEGER",
  "BOOLEAN",
  "ARRAY",
  "OBJECT",
  "NULL",
]);

const MAX_SIGNED_INT64 = 9_223_372_036_854_775_807n;

type JsonValue = null | boolean | number | string | JsonValue[] | {
  [key: string]: JsonValue;
};

function escapeJsonPointerSegment(segment: string): string {
  return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}

function schemaError(
  toolName: string,
  pointer: string,
  keyword: string,
  reason: string,
): GeminiError {
  return makeError(
    "schema",
    `Ari tool schema invalid: tool=${toolName} path=${pointer} keyword=${keyword} reason=${reason}`,
    { detail: `tool=${toolName} path=${pointer} keyword=${keyword}` },
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cloneJsonValue(
  value: unknown,
  toolName: string,
  pointer: string,
  keyword: string,
): JsonValue {
  if (
    value === null || typeof value === "string" || typeof value === "boolean"
  ) return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw schemaError(toolName, pointer, keyword, "must be JSON-compatible");
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry, index) =>
      cloneJsonValue(entry, toolName, `${pointer}/${index}`, keyword)
    );
  }
  if (isPlainRecord(value)) {
    const copy: { [key: string]: JsonValue } = {};
    for (const [key, entry] of Object.entries(value)) {
      copy[key] = cloneJsonValue(
        entry,
        toolName,
        `${pointer}/${escapeJsonPointerSegment(key)}`,
        keyword,
      );
    }
    return copy;
  }
  throw schemaError(toolName, pointer, keyword, "must be JSON-compatible");
}

function normalizeInt64(
  value: unknown,
  toolName: string,
  pointer: string,
  keyword: string,
): string {
  let normalized: string;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw schemaError(
        toolName,
        pointer,
        keyword,
        "must be a safe nonnegative integer",
      );
    }
    normalized = String(value);
  } else if (typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value)) {
    normalized = value;
  } else {
    throw schemaError(
      toolName,
      pointer,
      keyword,
      "must be a canonical nonnegative decimal integer",
    );
  }

  if (BigInt(normalized) > MAX_SIGNED_INT64) {
    throw schemaError(toolName, pointer, keyword, "exceeds signed int64 range");
  }
  return normalized;
}

function normalizeProviderEnum(
  value: unknown,
  schemaType: unknown,
  toolName: string,
  pointer: string,
): string[] {
  if (!Array.isArray(value)) {
    throw schemaError(toolName, pointer, "enum", "must be an array");
  }
  if (value.every((entry) => typeof entry === "string")) {
    return [...value];
  }

  const normalizedType = typeof schemaType === "string"
    ? schemaType.toUpperCase()
    : null;
  if (
    normalizedType === "INTEGER" &&
    value.every((entry) =>
      typeof entry === "number" && Number.isSafeInteger(entry)
    )
  ) {
    return value.map(String);
  }
  if (
    normalizedType === "NUMBER" &&
    value.every((entry) => typeof entry === "number" && Number.isFinite(entry))
  ) {
    return value.map(String);
  }
  throw schemaError(
    toolName,
    pointer,
    "enum",
    "must be all strings or finite numbers matching the schema type",
  );
}

function compileProviderSchema(
  schema: unknown,
  toolName: string,
  pointer: string,
): Record<string, unknown> {
  if (!isPlainRecord(schema)) {
    throw schemaError(toolName, pointer, "parameters", "must be an object");
  }

  const compiled: Record<string, unknown> = {};
  for (const [keyword, value] of Object.entries(schema)) {
    const keywordPointer = `${pointer}/${escapeJsonPointerSegment(keyword)}`;

    if (keyword === "additionalProperties") {
      if (value !== false) {
        throw schemaError(
          toolName,
          keywordPointer,
          keyword,
          "only false can be consumed",
        );
      }
      continue;
    }
    if (!PROVIDER_SCHEMA_FIELDS.has(keyword)) {
      throw schemaError(
        toolName,
        keywordPointer,
        keyword,
        "unsupported typed-schema keyword",
      );
    }

    if (keyword === "type") {
      if (
        typeof value !== "string" || !PROVIDER_TYPES.has(value.toUpperCase())
      ) {
        throw schemaError(
          toolName,
          keywordPointer,
          keyword,
          "must be a supported schema type",
        );
      }
      compiled[keyword] = value;
    } else if (STRING_SCHEMA_FIELDS.has(keyword)) {
      if (typeof value !== "string") {
        throw schemaError(
          toolName,
          keywordPointer,
          keyword,
          "must be a string",
        );
      }
      compiled[keyword] = value;
    } else if (keyword === "nullable") {
      if (typeof value !== "boolean") {
        throw schemaError(
          toolName,
          keywordPointer,
          keyword,
          "must be a boolean",
        );
      }
      compiled[keyword] = value;
    } else if (keyword === "enum") {
      compiled[keyword] = normalizeProviderEnum(
        value,
        schema.type,
        toolName,
        keywordPointer,
      );
    } else if (STRING_ARRAY_SCHEMA_FIELDS.has(keyword)) {
      if (
        !Array.isArray(value) ||
        value.some((entry) => typeof entry !== "string")
      ) {
        throw schemaError(
          toolName,
          keywordPointer,
          keyword,
          "must be an array of strings",
        );
      }
      compiled[keyword] = [...value];
    } else if (INT64_SCHEMA_FIELDS.has(keyword)) {
      compiled[keyword] = normalizeInt64(
        value,
        toolName,
        keywordPointer,
        keyword,
      );
    } else if (keyword === "minimum" || keyword === "maximum") {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw schemaError(
          toolName,
          keywordPointer,
          keyword,
          "must be a finite number",
        );
      }
      compiled[keyword] = value;
    } else if (keyword === "properties") {
      if (!isPlainRecord(value)) {
        throw schemaError(
          toolName,
          keywordPointer,
          keyword,
          "must be an object of schemas",
        );
      }
      const properties: Record<string, unknown> = {};
      for (const [propertyName, propertySchema] of Object.entries(value)) {
        properties[propertyName] = compileProviderSchema(
          propertySchema,
          toolName,
          `${keywordPointer}/${escapeJsonPointerSegment(propertyName)}`,
        );
      }
      compiled[keyword] = properties;
    } else if (keyword === "items") {
      compiled[keyword] = compileProviderSchema(
        value,
        toolName,
        keywordPointer,
      );
    } else if (keyword === "anyOf") {
      if (!Array.isArray(value)) {
        throw schemaError(
          toolName,
          keywordPointer,
          keyword,
          "must be an array of schemas",
        );
      }
      compiled[keyword] = value.map((entry, index) =>
        compileProviderSchema(entry, toolName, `${keywordPointer}/${index}`)
      );
    } else if (keyword === "example" || keyword === "default") {
      compiled[keyword] = cloneJsonValue(
        value,
        toolName,
        keywordPointer,
        keyword,
      );
    }
  }

  return compiled;
}

export function compileGeminiToolDeclarations(
  tools: readonly GeminiToolDef[],
  options: { stable?: boolean } = {},
): GeminiFunctionDeclaration[] {
  const ordered = options.stable
    ? [...tools].sort((left, right) => left.name.localeCompare(right.name))
    : [...tools];
  if (!options.stable) return compileDeclarations(ordered);
  const cacheKey = ordered.map((tool) =>
    `${tool.name}\u0000${tool.description}\u0000${
      JSON.stringify(tool.parameters)
    }`
  ).join("\u0001");
  const cached = declarationCache.get(cacheKey);
  if (cached) return cached;
  const compiled = compileDeclarations(ordered);
  if (declarationCache.size >= GEMINI_DECLARATION_CACHE_MAX) {
    const oldest = declarationCache.keys().next().value;
    if (typeof oldest === "string") declarationCache.delete(oldest);
  }
  declarationCache.set(cacheKey, compiled);
  return compiled;
}

function compileDeclarations(
  tools: readonly GeminiToolDef[],
): GeminiFunctionDeclaration[] {
  return tools.map((tool, index) => {
    const fallbackName = `tools[${index}]`;
    if (typeof tool?.name !== "string" || tool.name.length === 0) {
      throw schemaError(
        fallbackName,
        "/name",
        "name",
        "must be a nonempty string",
      );
    }
    if (typeof tool.description !== "string") {
      throw schemaError(
        tool.name,
        "/description",
        "description",
        "must be a string",
      );
    }
    return {
      name: tool.name,
      description: tool.description,
      parameters: compileProviderSchema(
        tool.parameters,
        tool.name,
        "/parameters",
      ),
    };
  });
}

// #4637: one isolate compiles a stable declaration set once. The stable name
// order also makes the system+declarations prefix eligible for provider
// implicit caching without creating a second source of tool truth.
const declarationCache = new Map<string, GeminiFunctionDeclaration[]>();
const GEMINI_DECLARATION_CACHE_MAX = 64;

export function resetGeminiDeclarationCache(): void {
  declarationCache.clear();
}

export function geminiDeclarationCacheSize(): number {
  return declarationCache.size;
}

export function parseGeminiSseFrames(input: string): {
  payloads: GeminiResponse[];
  remainder: string;
} {
  const normalized = input.replaceAll("\r\n", "\n");
  const frames = normalized.split("\n\n");
  const remainder = frames.pop() ?? "";
  const payloads: GeminiResponse[] = [];
  for (const frame of frames) {
    const data = frame.split("\n").filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart()).join("\n");
    if (!data || data === "[DONE]") continue;
    try {
      payloads.push(JSON.parse(data) as GeminiResponse);
    } catch {
      throw makeError("malformed", "Gemini returned malformed SSE data");
    }
  }
  return { payloads, remainder };
}

export async function readGeminiSseResponse(
  response: Response,
  onTextChunk: (chunk: string) => void | Promise<void>,
  onPulse?: () => void | Promise<void>,
): Promise<GeminiResponse> {
  if (!response.body) {
    throw makeError("empty", "Gemini returned an empty stream");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let wire = "";
  const parts: NonNullable<
    NonNullable<GeminiResponse["candidates"]>[number]["content"]
  >["parts"] = [];
  let finishReason: string | undefined;
  let usageMetadata: GeminiResponse["usageMetadata"];
  const consume = async (payload: GeminiResponse): Promise<void> => {
    const candidate = payload.candidates?.[0];
    if (candidate?.finishReason) finishReason = candidate.finishReason;
    if (payload.usageMetadata) usageMetadata = payload.usageMetadata;
    for (const part of candidate?.content?.parts ?? []) {
      parts?.push(part);
      if ("text" in part && typeof part.text === "string" && part.text) {
        await onTextChunk(part.text);
      }
    }
  };
  try {
    let pending = reader.read();
    while (true) {
      let pulseTimer: ReturnType<typeof setTimeout> | undefined;
      const outcome = await Promise.race([
        pending.then((value) => ({ kind: "read" as const, value })),
        new Promise<{ kind: "pulse" }>((resolve) =>
          pulseTimer = setTimeout(() => resolve({ kind: "pulse" }), 700)
        ),
      ]);
      if (pulseTimer) clearTimeout(pulseTimer);
      if (outcome.kind === "pulse") {
        await onPulse?.();
        continue;
      }
      if (outcome.value.done) break;
      wire += decoder.decode(outcome.value.value, { stream: true });
      const parsed = parseGeminiSseFrames(wire);
      wire = parsed.remainder;
      for (const payload of parsed.payloads) await consume(payload);
      pending = reader.read();
    }
    wire += decoder.decode();
    if (wire.trim()) {
      const parsed = parseGeminiSseFrames(`${wire}\n\n`);
      for (const payload of parsed.payloads) await consume(payload);
    }
  } catch (error) {
    await reader.cancel(error).catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return {
    candidates: [{
      content: { parts: parts ?? [] },
      ...(finishReason ? { finishReason } : {}),
    }],
    ...(usageMetadata ? { usageMetadata } : {}),
  };
}

/** Every argument a model call takes, whichever provider serves it. */
export interface AriModelCallArgs {
  systemPrompt: string;
  contents: GeminiContentMessage[];
  tools: GeminiToolDef[];
  signal?: AbortSignal;
  canRetry?: () => boolean;
  /** Force one of these already-declared functions (mode ANY). */
  allowedFunctionNames?: readonly string[];
  /** #4637: answer-call routing only; classifiers continue to use minimal. */
  thinkingLevel?: "minimal" | "low" | "medium";
  maxOutputTokens?: number;
  /** Governed runtime-version model override for the deep tier. */
  runtimeModelId?: string;
  /** #4637 rollout gate for stable declaration ordering and isolate caching. */
  stableDeclarations?: boolean;
  /**
   * #3355 evaluation-only override. Runtime callers omit this. A candidate is
   * accepted only when the operator has explicitly listed it in the local
   * ARI_EVAL_GEMINI_MODEL_ALLOWLIST secret, so a user request can never steer
   * production traffic to an arbitrary provider model.
   */
  evaluationModelId?: string;
  /** #4637: opting in uses Gemini's SSE endpoint and reports raw text parts. */
  onTextChunk?: (chunk: string) => void | Promise<void>;
  /** Called while a provider read is idle, at most every 750 ms. */
  onStreamPulse?: () => void | Promise<void>;
  /** A provider retry discards every draft unit from the previous attempt. */
  onStreamRetry?: () => void | Promise<void>;
  /** A failed stream may retry once through the buffered JSON endpoint. */
  shouldFallbackToBlocking?: () => boolean;
  /**
   * Ari multi-model: the ordered models for this job (ariModelRouting.ts).
   * Omitted, or the pinned Gemini model alone, makes today's call unchanged.
   */
  modelChain?: readonly AriModelTarget[];
  /**
   * Called before each model is asked, so the caller knows who is writing
   * before any of its words are shown: a reply stopped mid-stream is stamped
   * with, and cross-checked against, the model that wrote it.
   */
  onAttemptModel?: (target: AriModelTarget) => void;
}

export async function callGemini(
  args: AriModelCallArgs,
): Promise<GeminiResult> {
  const chain = args.modelChain;
  if (
    !chain || chain.length === 0 ||
    (chain.length === 1 && isGeminiDefault(chain[0])) ||
    // Evaluation and the local verification lane pin their own model.
    args.evaluationModelId || localModelConfig()
  ) {
    args.onAttemptModel?.({
      provider: "gemini",
      model: args.evaluationModelId ?? args.runtimeModelId ??
        ARI_GEMINI_DEFAULT_TARGET.model,
    });
    return await callGeminiDirect(args);
  }
  return await callAriModelChain(args, chain);
}

async function callGeminiDirect(args: AriModelCallArgs): Promise<GeminiResult> {
  // Compile before secret lookup or network access so provider-contract drift
  // fails locally, deterministically, and without exposing request data.
  const functionDeclarations = compileGeminiToolDeclarations(args.tools, {
    stable: args.stableDeclarations === true,
  });
  const declaredNames = new Set(functionDeclarations.map((tool) => tool.name));
  const allowedFunctionNames = args.allowedFunctionNames?.filter((name) =>
    declaredNames.has(name)
  );

  // #3355 local verification lane. It is opt-in, accepts only an uncredentialed
  // loopback Ollama endpoint, and never becomes a silent production fallback.
  // Production remains pinned to the isolated Gemini key below.
  const localModel = localModelConfig();
  if (localModel) {
    if (
      (args.evaluationModelId &&
        args.evaluationModelId !== localModel.modelId) ||
      (args.runtimeModelId && args.runtimeModelId !== localModel.modelId)
    ) {
      throw makeError(
        "config",
        "The requested evaluation model is not the configured local Ari model.",
      );
    }
    return await callLocalOllama(localModel, {
      systemPrompt: args.systemPrompt,
      contents: args.contents,
      toolDefinitions: args.tools,
      signal: args.signal,
    });
  }
  // Callers with a tighter turn-aware deadline pass it explicitly. This
  // default keeps older Ari continuations bounded while they migrate to the
  // shared turn-budget helper.
  const signal = args.signal ?? AbortSignal.timeout(ARI_MODEL_CALL_MAX_MS);

  // GEMINI_API_KEY_ARI is the ONLY accepted secret. No fallbacks — Ari
  // gets its own isolated quota by design. If this key is missing, the
  // operator must set it in the Supabase function secrets before Ari can
  // respond.
  const apiKey = Deno.env.get("GEMINI_API_KEY_ARI");
  if (!apiKey) {
    throw makeError(
      "config",
      "GEMINI_API_KEY_ARI is not configured in this Supabase project. Operator must add it via Project Settings → Edge Functions → Secrets.",
    );
  }
  let requestModelId: string | undefined;
  if (args.runtimeModelId) {
    if (!/^gemini-[a-z0-9.-]{1,80}$/i.test(args.runtimeModelId)) {
      throw makeError("config", "The routed Ari model id is invalid.");
    }
    requestModelId = args.runtimeModelId;
  } else if (args.evaluationModelId) {
    const allowed = new Set(
      (Deno.env.get("ARI_EVAL_GEMINI_MODEL_ALLOWLIST") ?? "")
        .split(",").map((value) => value.trim()).filter(Boolean),
    );
    if (!allowed.has(args.evaluationModelId)) {
      throw makeError(
        "config",
        "Evaluation model is not in ARI_EVAL_GEMINI_MODEL_ALLOWLIST.",
      );
    }
    requestModelId = args.evaluationModelId;
  }
  // issue #3605 — one chokepoint, both shape rules. Every caller of callGemini
  // (the first hop, the read follow-up, and any future hop) gets a transcript
  // Gemini 3.x will accept: no unsigned functionCall, no orphan
  // functionResponse. Enforced HERE rather than at each call site because a
  // call site that forgets it does not fail loudly — it returns a 400 the
  // follow-up's catch swallows into "Here's what I found."
  const contents = sanitizeGeminiContents(args.contents);

  const requestBody = {
    contents,
    systemInstruction: { parts: [{ text: args.systemPrompt }] },
    tools: [
      {
        function_declarations: functionDeclarations,
      },
    ],
    toolConfig: {
      functionCallingConfig: {
        // mode=AUTO lets Gemini choose between a tool call and a plain text
        // reply. Per Google's FunctionCallingConfig spec, allowedFunctionNames
        // is ONLY valid with mode=ANY (which forces a tool call). Combining
        // AUTO + allowedFunctionNames returns HTTP 400 "Function declaration
        // validation failed". The set of callable tools is already implicitly
        // restricted by the function_declarations list we passed above.
        mode: allowedFunctionNames?.length ? "ANY" : "AUTO",
        ...(allowedFunctionNames?.length ? { allowedFunctionNames } : {}),
      },
    },
    generationConfig: {
      maxOutputTokens: Math.max(
        1,
        Math.min(3_000, Math.floor(args.maxOutputTokens ?? MAX_OUTPUT_TOKENS)),
      ),
      temperature: TEMPERATURE,
      // issue #3526 — Gemini 3 removed `thinkingBudget`. Without an explicit
      // thinking_level a 3.x model defaults to `medium` and bills the thinking
      // tokens as OUTPUT. Set it, never inherit it.
      thinkingConfig: {
        thinking_level: args.thinkingLevel ?? GEMINI_THINKING_LEVEL_MINIMAL,
      },
    },
  };

  let attempt = 0;
  let cutoffRecorded = false;
  let lastFinishReason = "";
  let streaming = Boolean(args.onTextChunk);
  let streamFallbackUsed = false;
  const canFallbackToBlocking = (): boolean =>
    streaming && !streamFallbackUsed && (args.canRetry?.() ?? true) &&
    (args.shouldFallbackToBlocking?.() ?? true);
  const beginBlockingFallback = (): void => {
    streaming = false;
    streamFallbackUsed = true;
  };
  const canRetrySameTransport = (): boolean =>
    !streamFallbackUsed && attempt <= MAX_MALFORMED_RETRIES &&
    (args.canRetry?.() ?? true);
  const totalUsage: GeminiUsage = {
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
    cached_input_tokens: 0,
    thinking_tokens: 0,
  };

  while (attempt <= MAX_MALFORMED_RETRIES + 1) {
    attempt++;

    if (attempt > 1 && args.onStreamRetry) await args.onStreamRetry();

    const _t0 = Date.now();
    const requestUrl = streaming
      ? geminiStreamGenerateContentUrl(requestModelId)
      : geminiGenerateContentUrl(requestModelId);
    const query = streaming ? `alt=sse&key=${apiKey}` : `key=${apiKey}`;
    let response: Response;
    try {
      response = await fetch(`${requestUrl}?${query}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
        signal,
      });
    } catch (error) {
      // #4599 W2: an Ari Gemini attempt that was cut off (a time share, the
      // job's deadline, Stop) is a failed call in API Health, marked so the
      // probe never reads it as a Gemini outage. Recorded once per call.
      if (signal?.aborted && !cutoffRecorded) {
        cutoffRecorded = true;
        void recordApiCall(
          "gemini",
          false,
          Date.now() - _t0,
          undefined,
          ariCutoffHealthError(signal),
        );
      }
      if (canFallbackToBlocking()) {
        beginBlockingFallback();
        continue;
      }
      throw error;
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      // ORCH-1201-R2 Layer-C: capture the Gemini depletion fingerprint. A 429 with
      // error.status=RESOURCE_EXHAUSTED is true quota exhaustion (vs transient).
      // issue #3526 M-3: this used to fire ONLY on 429, so the 17-Sep 403 and the
      // 21-Sep 404 both recorded error_code=NULL and were unmatchable by any
      // depletion/retirement signal. Fingerprint EVERY refusal class now.
      const depErr = geminiErrorFingerprint(response.status, text);
      void recordApiCall(
        "gemini",
        false,
        Date.now() - _t0,
        response.status,
        depErr,
      ); // ORCH-1201 Layer-C
      if (canFallbackToBlocking()) {
        beginBlockingFallback();
        continue;
      }
      // 5xx is transient — retry once via the malformed loop.
      if (
        response.status >= 500 && canRetrySameTransport()
      ) {
        continue;
      }
      throw makeError("http", `Gemini HTTP ${response.status}`, {
        status: response.status,
        detail: text.slice(0, 500),
      });
    }
    void recordApiCall("gemini", true, Date.now() - _t0, response.status); // ORCH-1201 Layer-C (ok path)

    let payload: GeminiResponse;
    try {
      payload = streaming && args.onTextChunk
        ? await readGeminiSseResponse(
          response,
          args.onTextChunk,
          args.onStreamPulse,
        )
        : await response.json() as GeminiResponse;
    } catch (error) {
      if (canFallbackToBlocking()) {
        beginBlockingFallback();
        continue;
      }
      throw error;
    }

    // Capture usage if present
    if (payload.usageMetadata) {
      totalUsage.prompt_tokens += payload.usageMetadata.promptTokenCount ?? 0;
      totalUsage.completion_tokens +=
        payload.usageMetadata.candidatesTokenCount ?? 0;
      totalUsage.total_tokens += payload.usageMetadata.totalTokenCount ?? 0;
      totalUsage.cached_input_tokens = (totalUsage.cached_input_tokens ?? 0) +
        (payload.usageMetadata.cachedContentTokenCount ?? 0);
      totalUsage.thinking_tokens = (totalUsage.thinking_tokens ?? 0) +
        (payload.usageMetadata.thoughtsTokenCount ?? 0);
    }

    const candidate = payload.candidates?.[0];
    lastFinishReason = candidate?.finishReason ?? "UNKNOWN";

    // Retry on MALFORMED_FUNCTION_CALL — Gemini sometimes truncates a tool
    // call mid-emit when output tokens are tight.
    if (
      lastFinishReason === "MALFORMED_FUNCTION_CALL" &&
      canFallbackToBlocking()
    ) {
      beginBlockingFallback();
      continue;
    }
    if (
      lastFinishReason === "MALFORMED_FUNCTION_CALL" &&
      canRetrySameTransport()
    ) {
      continue;
    }

    // Successful candidate — extract either a tool call or text
    const parts = candidate?.content?.parts ?? [];
    const toolCalls: GeminiToolCall[] = [];
    const textParts: string[] = [];
    for (const part of parts) {
      if ("functionCall" in part && part.functionCall) {
        // issue #3605 — Gemini 3.x puts the signature on the PART (sibling of
        // `functionCall`); older shapes nested it. Read both, keep whichever
        // exists, and never invent one: an absent signature is a fact the
        // repair pass downstream has to act on, not a field to fabricate.
        const signature = typeof part.thoughtSignature === "string"
          ? part.thoughtSignature
          : typeof part.functionCall.thoughtSignature === "string"
          ? part.functionCall.thoughtSignature
          : undefined;
        toolCalls.push({
          name: part.functionCall.name,
          args: (part.functionCall.args ?? {}) as Record<string, unknown>,
          ...(signature ? { thoughtSignature: signature } : {}),
        });
      } else if ("text" in part && typeof part.text === "string") {
        textParts.push(part.text);
      }
    }

    const toolCall = toolCalls.at(-1);
    if (!toolCall && textParts.length === 0) {
      // Empty response — final attempt
      if (canFallbackToBlocking()) {
        beginBlockingFallback();
        continue;
      }
      if (canRetrySameTransport()) {
        continue;
      }
      throw makeError("empty", "Gemini returned no usable content", {
        detail: `finishReason=${lastFinishReason}`,
      });
    }

    return {
      textResponse: textParts.length > 0 ? textParts.join("") : undefined,
      toolCalls,
      toolCall,
      usage: totalUsage,
      finishReason: lastFinishReason,
      attemptCount: attempt,
    };
  }

  throw makeError(
    "malformed",
    `Gemini failed after ${attempt} attempts with finishReason=${lastFinishReason}`,
    { detail: lastFinishReason },
  );
}

// ── Ari multi-model: the chain router ──────────────────────────────────────
//
// Tries each model of the job's chain in order. A model is skipped when it
// cannot take this request (no key, a forced tool it cannot force, an
// attachment type it cannot read); a model that fails hands over to the next.
// The chain always ends on Gemini (ariModelRouting.ts), the proven path, and
// Gemini is always eligible, so the worst case is today's behaviour.
//
// What does NOT fail over: the turn's own deadline (the caller's signal) — the
// time is gone for every provider, and meteredAnswerCall's quick-tier retry
// must still see the TimeoutError — and a tool-schema error, which is our bug
// and identical on every provider.

/** How long a model that is not last in its chain gets before the next one. */
export const ARI_PROVIDER_ATTEMPT_MAX_MS = 15_000;
/** A model that would get less than this is skipped: it could not answer. */
export const ARI_PROVIDER_ATTEMPT_MIN_MS = 1_000;

// Usage billed by attempts that failed, carried on the error a router throws
// so meteredModelCall can still charge it. Read once, then forgotten.
const spentUsageByError = new WeakMap<object, GeminiUsage[]>();

function withSpentUsage(error: unknown, spent: GeminiUsage[]): unknown {
  if (spent.length > 0 && error && typeof error === "object") {
    spentUsageByError.set(error, [
      ...(spentUsageByError.get(error) ?? []),
      ...spent,
    ]);
  }
  return error;
}

/** Usage billed by failed attempts behind `error`; returns it only once. */
export function takeAriSpentUsage(error: unknown): GeminiUsage[] {
  if (!error || typeof error !== "object") return [];
  const spent = spentUsageByError.get(error) ?? [];
  spentUsageByError.delete(error);
  return spent;
}

function withFailedAttempts<T extends { usage: GeminiUsage }>(
  result: T,
  spent: GeminiUsage[],
): T {
  return spent.length === 0 ? result : {
    ...result,
    usage: {
      ...result.usage,
      failed_attempts: [...(result.usage.failed_attempts ?? []), ...spent],
    },
  };
}

function billedUsage(error: unknown): GeminiUsage | undefined {
  return (error as AriProviderError | null)?.usage;
}

type AriSkipReason =
  | "not_configured"
  | "cannot_force_tools"
  | "attachment_type";

function ariTargetSkipReason(
  target: AriModelTarget,
  request: { forced: boolean; mimeTypes: readonly string[] },
): AriSkipReason | null {
  if (target.provider === "gemini") return null;
  if (!ariProviderApiKey(target.provider)) return "not_configured";
  if (request.forced && !ariProviderForcesTools(target.provider)) {
    return "cannot_force_tools";
  }
  if (
    request.mimeTypes.some((mime) =>
      !ariProviderReadsMime(target.provider, mime)
    )
  ) return "attachment_type";
  return null;
}

function eligibleTargets(
  chain: readonly AriModelTarget[],
  request: { forced: boolean; mimeTypes: readonly string[] },
): AriModelTarget[] {
  const eligible: AriModelTarget[] = [];
  for (const target of chain) {
    const skip = ariTargetSkipReason(target, request);
    if (skip) {
      logSkip(target, skip);
      continue;
    }
    eligible.push(target);
  }
  // Unreachable with a chain from ariModelRouting.ts (it always holds a
  // Gemini entry), but a hand-built chain must never leave Ari with nothing.
  if (!eligible.some((target) => target.provider === "gemini")) {
    eligible.push({ provider: "gemini", model: GEMINI_MODEL_ID });
  }
  return eligible;
}

/**
 * The signal for attempt `index` of `total`. The last model gets whatever the
 * job has left. Every earlier model gets an equal share of the time left, at
 * most ARI_PROVIDER_ATTEMPT_MAX_MS, so a stalled model can never spend the
 * time the Gemini model at the end needs, and short jobs (a 4-second claim
 * check) still fail over inside their own deadline. Null means skip: the
 * share is too short to answer in.
 */
function attemptSignal(
  parent: AbortSignal | undefined,
  index: number,
  total: number,
): AbortSignal | undefined | null {
  if (index === total - 1) return parent;
  const deadline = ariSignalDeadline(parent);
  const share = deadline === undefined
    ? ARI_PROVIDER_ATTEMPT_MAX_MS
    : Math.floor((deadline - Date.now()) / (total - index));
  const capMs = Math.min(ARI_PROVIDER_ATTEMPT_MAX_MS, share);
  if (capMs < ARI_PROVIDER_ATTEMPT_MIN_MS) return null;
  const timeout = AbortSignal.timeout(capMs);
  return parent
    ? linkAriSignal(AbortSignal.any([parent, timeout]), parent)
    : timeout;
}

/** #4599 W2 (spec §6): what the claim check keeps for its Gemini slot. */
export const ARI_CLAIM_CHECK_GEMINI_RESERVE_MS = 1_500;

/**
 * #4599 W2 (spec §6): the claim check's two-slot plan. The first model gets
 * the job's time less ARI_CLAIM_CHECK_GEMINI_RESERVE_MS (about 2,500 ms of a
 * 4-second check) instead of an equal share; the Gemini model at the end
 * gets everything left. Null means skip: under a second would be left.
 */
function claimCheckAttemptSignal(
  parent: AbortSignal | undefined,
  index: number,
  total: number,
): AbortSignal | undefined | null {
  if (index === total - 1) return parent;
  const deadline = ariSignalDeadline(parent);
  const share = deadline === undefined
    ? ARI_PROVIDER_ATTEMPT_MAX_MS
    : deadline - Date.now() - ARI_CLAIM_CHECK_GEMINI_RESERVE_MS;
  const capMs = Math.min(ARI_PROVIDER_ATTEMPT_MAX_MS, Math.floor(share));
  if (capMs < ARI_PROVIDER_ATTEMPT_MIN_MS) return null;
  const timeout = AbortSignal.timeout(capMs);
  return parent
    ? linkAriSignal(AbortSignal.any([parent, timeout]), parent)
    : timeout;
}

/**
 * The chain as the router runs it: every non-Gemini model in its order, then
 * the turn's configured Gemini model when it differs from the pinned one
 * (the deep tier's deep_model), then the pinned Gemini model. Gemini is last
 * whatever the chain says.
 */
function routedOrder(
  chain: readonly AriModelTarget[],
  runtimeModelId: string | undefined,
): AriModelTarget[] {
  const others = chain.filter((target) => target.provider !== "gemini");
  const configured = runtimeModelId && runtimeModelId !== GEMINI_MODEL_ID
    ? [{ provider: "gemini" as const, model: runtimeModelId }]
    : [];
  return [...others, ...configured, ARI_GEMINI_DEFAULT_TARGET];
}

function logSkip(target: AriModelTarget, reason: string): void {
  console.info(
    "[agentGemini] model route skipped",
    JSON.stringify({
      fn: "agentGemini",
      provider: target.provider,
      model: target.model,
      reason,
    }),
  );
}

/**
 * Wrap a caller callback so its failure is remembered. Those callbacks are
 * Ari's Stop and attempt-ownership checks: their failure ends the call, it is
 * never a reason to try the next model.
 */
function remembering<A extends unknown[]>(
  fn: (...args: A) => void | Promise<void>,
  failed: { error: unknown }[],
): (...args: A) => Promise<void> {
  return async (...args: A) => {
    try {
      await fn(...args);
    } catch (error) {
      if (failed.length === 0) failed.push({ error });
      throw error;
    }
  };
}

/**
 * #4599 W1: what ended a failed model attempt. The provider's own error kind
 * when it has one; otherwise why the attempt's signal fired (timeout,
 * deadline, aborted), and "unknown" when it did not fire. Never absent.
 */
export function ariRouteErrorKind(
  error: unknown,
  signal: AbortSignal | undefined,
): string {
  const kind = (error as { kind?: unknown } | null | undefined)?.kind;
  if (kind) return String(kind);
  if (signal?.aborted) return ariAbortCode(signal);
  return "unknown";
}

function logRoute(
  target: AriModelTarget,
  outcome: "answered" | "failed_over" | "failed",
  startedAt: number,
  error?: unknown,
  errorKind?: string,
): void {
  const err = error as { status?: unknown } | undefined;
  console.info(
    "[agentGemini] model route",
    JSON.stringify({
      fn: "agentGemini",
      provider: target.provider,
      model: target.model,
      outcome,
      ms: Date.now() - startedAt,
      ...(outcome === "answered"
        ? {}
        : { error_kind: errorKind ?? ariRouteErrorKind(error, undefined) }),
      ...(typeof err?.status === "number" ? { status: err.status } : {}),
    }),
  );
}

async function callAriModelChain(
  args: AriModelCallArgs,
  chain: readonly AriModelTarget[],
): Promise<GeminiResult> {
  // Same contract-drift check as the Gemini path, before any network call.
  compileGeminiToolDeclarations(args.tools, {
    stable: args.stableDeclarations === true,
  });
  const parent = args.signal ??
    markAriSignalDeadline(
      AbortSignal.timeout(ARI_MODEL_CALL_MAX_MS),
      Date.now() + ARI_MODEL_CALL_MAX_MS,
    );
  const targets = eligibleTargets(routedOrder(chain, args.runtimeModelId), {
    forced: (args.allowedFunctionNames?.length ?? 0) > 0,
    mimeTypes: inlineMimeTypes(args.contents),
  });
  const spent: GeminiUsage[] = [];
  let lastError: unknown = null;
  for (const [index, target] of targets.entries()) {
    if (parent.aborted) {
      throw withSpentUsage(parent.reason ?? lastError, spent);
    }
    const last = index === targets.length - 1;
    const signal = attemptSignal(parent, index, targets.length);
    if (signal === null) {
      logSkip(target, "no_time");
      continue;
    }
    let streamed = false;
    const callerFailed: { error: unknown }[] = [];
    const onTextChunk = args.onTextChunk
      ? remembering((chunk: string) => {
        streamed = true;
        return args.onTextChunk!(chunk);
      }, callerFailed)
      : undefined;
    const onStreamPulse = args.onStreamPulse
      ? remembering(args.onStreamPulse, callerFailed)
      : undefined;
    // Once the caller's Stop or ownership check has failed, nothing may try
    // again: Gemini's own retries and its blocking fallback included.
    const callerRunning = () => callerFailed.length === 0;
    args.onAttemptModel?.(target);
    const startedAt = Date.now();
    try {
      let result: GeminiResult;
      if (target.provider === "gemini") {
        result = await callGeminiDirect({
          ...args,
          modelChain: undefined,
          signal,
          onTextChunk,
          onStreamPulse,
          canRetry: () => callerRunning() && (args.canRetry?.() ?? true),
          shouldFallbackToBlocking: () =>
            callerRunning() && (args.shouldFallbackToBlocking?.() ?? true),
          // Every Gemini attempt names its own model: the pinned fallback
          // must never inherit a configured model that just failed.
          runtimeModelId: isGeminiDefault(target) ? undefined : target.model,
        });
      } else {
        const request = {
          model: target.model,
          systemPrompt: args.systemPrompt,
          contents: args.contents,
          tools: args.tools,
          allowedFunctionNames: args.allowedFunctionNames,
          signal,
          thinkingLevel: args.thinkingLevel,
          maxOutputTokens: args.maxOutputTokens,
          onTextChunk,
          onStreamPulse,
        };
        const apiKey = ariProviderApiKey(target.provider)!;
        result = target.provider === "anthropic"
          ? await callAnthropicAri({ apiKey }, request)
          : target.provider === "amazon"
          ? await callAmazonAri({ apiKey }, request)
          : await callOpenAIAri({ apiKey }, request);
      }
      if (!callerRunning()) {
        // An answer that arrived after Stop is billed but never returned;
        // the catch below ends the call with the caller's own error.
        spent.push(result.usage);
        throw callerFailed[0].error;
      }
      logRoute(target, "answered", startedAt);
      return withFailedAttempts(result, spent);
    } catch (error) {
      const billed = billedUsage(error);
      if (billed) spent.push(billed);
      // The caller's own Stop or ownership check failed: end the call.
      if (callerFailed.length > 0) {
        logRoute(target, "failed", startedAt, error, "aborted");
        throw withSpentUsage(callerFailed[0].error, spent);
      }
      const errorKind = ariRouteErrorKind(error, signal);
      if (parent.aborted) {
        logRoute(target, "failed", startedAt, error, errorKind);
        throw withSpentUsage(parent.reason ?? error, spent);
      }
      if ((error as { kind?: unknown })?.kind === "schema") {
        logRoute(target, "failed", startedAt, error, errorKind);
        throw withSpentUsage(error, spent);
      }
      if (last) {
        logRoute(target, "failed", startedAt, error, errorKind);
        throw withSpentUsage(error, spent);
      }
      lastError = error;
      logRoute(target, "failed_over", startedAt, error, errorKind);
      // Words this provider already streamed belong to an answer that will
      // not be finished; the next provider starts the draft over.
      if (streamed) await args.onStreamRetry?.();
      // No canRetry gate here: that budget is for asking the same model
      // again. Each later model's time was reserved when the attempts were
      // split, and attemptSignal skips any that would get under a second.
    }
  }
  throw withSpentUsage(
    lastError ?? makeError("config", "No Ari model could take this request."),
    spent,
  );
}

/**
 * #3355 Wave E (E1) — one structured-output call (JSON mode) on the SAME
 * model and key as callGemini (D2b: no model or provider change). Used by the
 * turn's intent read: no tools, a response schema, a short output cap, no
 * retries (the caller's timeout and fallback own failure). Returns the parsed
 * JSON; anything unparseable throws, and the caller falls back.
 */
export interface AriStructuredCallArgs {
  systemPrompt: string;
  contents: GeminiContentMessage[];
  responseSchema: Readonly<Record<string, unknown>>;
  signal?: AbortSignal;
  maxOutputTokens?: number;
  /** Ari multi-model: the ordered models for this job (intent, claim check). */
  modelChain?: readonly AriModelTarget[];
  /**
   * #4599 W2: "claim_check" runs the two-slot plan (one other model, then
   * Gemini with a reserved share). Every other job splits time equally.
   */
  jobKind?: "claim_check";
}

export async function callGeminiStructured(
  args: AriStructuredCallArgs,
): Promise<{ value: unknown; usage: GeminiUsage }> {
  const chain = args.modelChain;
  if (
    !chain || chain.length === 0 ||
    (chain.length === 1 && isGeminiDefault(chain[0])) || localModelConfig()
  ) {
    return await callGeminiStructuredDirect(args);
  }
  const parent = args.signal;
  const claimCheck = args.jobKind === "claim_check";
  let targets = eligibleTargets(routedOrder(chain, undefined), {
    forced: false,
    mimeTypes: inlineMimeTypes(args.contents),
  });
  if (claimCheck && targets.length > 2) {
    for (const middle of targets.slice(1, -1)) {
      logSkip(middle, "claim_check_two_slot");
    }
    targets = [targets[0], targets[targets.length - 1]];
  }
  const spent: GeminiUsage[] = [];
  let lastError: unknown = null;
  for (const [index, target] of targets.entries()) {
    if (parent?.aborted) {
      throw withSpentUsage(parent.reason ?? lastError, spent);
    }
    const last = index === targets.length - 1;
    const signal = claimCheck
      ? claimCheckAttemptSignal(parent, index, targets.length)
      : attemptSignal(parent, index, targets.length);
    if (signal === null) {
      logSkip(target, "no_time");
      continue;
    }
    const startedAt = Date.now();
    try {
      const request = { ...args, modelChain: undefined, signal };
      const apiKey = ariProviderApiKey(target.provider);
      const result = target.provider === "gemini"
        ? await callGeminiStructuredDirect(request)
        : target.provider === "anthropic"
        ? await callAnthropicStructured({ apiKey: apiKey! }, {
          ...request,
          model: target.model,
        })
        : target.provider === "amazon"
        ? await callAmazonStructured({ apiKey: apiKey! }, {
          ...request,
          model: target.model,
        })
        : await callOpenAIStructured({ apiKey: apiKey! }, {
          ...request,
          model: target.model,
        });
      logRoute(target, "answered", startedAt);
      return withFailedAttempts(result, spent);
    } catch (error) {
      const billed = billedUsage(error);
      if (billed) spent.push(billed);
      const errorKind = ariRouteErrorKind(error, signal);
      if (parent?.aborted || last) {
        logRoute(target, "failed", startedAt, error, errorKind);
        throw withSpentUsage(
          parent?.aborted ? parent.reason ?? error : error,
          spent,
        );
      }
      lastError = error;
      logRoute(target, "failed_over", startedAt, error, errorKind);
    }
  }
  throw withSpentUsage(
    lastError ?? makeError("config", "No Ari model could take this check."),
    spent,
  );
}

async function callGeminiStructuredDirect(
  args: AriStructuredCallArgs,
): Promise<{ value: unknown; usage: GeminiUsage }> {
  const localModel = localModelConfig();
  if (localModel) {
    return await callLocalOllamaStructured(localModel, args);
  }
  const apiKey = Deno.env.get("GEMINI_API_KEY_ARI");
  if (!apiKey) {
    throw makeError("config", "GEMINI_API_KEY_ARI is not configured.");
  }
  const requestBody = {
    contents: sanitizeGeminiContents(args.contents),
    systemInstruction: { parts: [{ text: args.systemPrompt }] },
    generationConfig: {
      maxOutputTokens: args.maxOutputTokens ?? 256,
      temperature: 0,
      responseMimeType: "application/json",
      responseSchema: args.responseSchema,
      // issue #3526 — set it, never inherit it.
      thinkingConfig: { thinking_level: GEMINI_THINKING_LEVEL_MINIMAL },
    },
  };
  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(`${geminiGenerateContentUrl()}?key=${apiKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
      ...(args.signal ? { signal: args.signal } : {}),
    });
  } catch (error) {
    // #4599 W2: a cut-off Ari check (intent read, claim check) is recorded,
    // marked so the probe never reads it as a Gemini outage.
    if (args.signal?.aborted) {
      void recordApiCall(
        "gemini",
        false,
        Date.now() - started,
        undefined,
        ariCutoffHealthError(args.signal),
      );
    }
    throw error;
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    void recordApiCall(
      "gemini",
      false,
      Date.now() - started,
      response.status,
      geminiErrorFingerprint(response.status, text),
    );
    throw makeError("http", `Gemini HTTP ${response.status}`, {
      status: response.status,
      detail: text.slice(0, 500),
    });
  }
  void recordApiCall("gemini", true, Date.now() - started, response.status);
  const payload = await response.json() as GeminiResponse;
  const text = (payload.candidates?.[0]?.content?.parts ?? []).flatMap((
    part,
  ) => "text" in part && typeof part.text === "string" ? [part.text] : [])
    .join("").trim();
  if (!text) throw makeError("empty", "Gemini returned no structured content");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw makeError("malformed", "Gemini returned invalid JSON");
  }
  return {
    value,
    usage: {
      prompt_tokens: payload.usageMetadata?.promptTokenCount ?? 0,
      completion_tokens: payload.usageMetadata?.candidatesTokenCount ?? 0,
      total_tokens: payload.usageMetadata?.totalTokenCount ?? 0,
      cached_input_tokens: payload.usageMetadata?.cachedContentTokenCount ?? 0,
      thinking_tokens: payload.usageMetadata?.thoughtsTokenCount ?? 0,
    },
  };
}

/** The Gemini schema subset as a JSON Schema (Ollama's `format`). */
export function geminiSchemaToJsonSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(geminiSchemaToJsonSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (
    const [key, value] of Object.entries(schema as Record<string, unknown>)
  ) {
    if (key === "propertyOrdering" || key === "nullable") continue;
    if (key === "type" && typeof value === "string") {
      const lower = value.toLowerCase();
      out.type = (schema as { nullable?: unknown }).nullable === true
        ? [lower, "null"]
        : lower;
      continue;
    }
    out[key] = geminiSchemaToJsonSchema(value);
  }
  return out;
}

async function callLocalOllamaStructured(
  config: { baseUrl: string; modelId: string },
  args: {
    systemPrompt: string;
    contents: GeminiContentMessage[];
    responseSchema: Readonly<Record<string, unknown>>;
    signal?: AbortSignal;
  },
): Promise<{ value: unknown; usage: GeminiUsage }> {
  const response = await fetch(`${config.baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: args.signal ??
      AbortSignal.timeout(ARI_LOCAL_MODEL_REQUEST_TIMEOUT_MS),
    body: JSON.stringify({
      model: config.modelId,
      stream: false,
      think: false,
      keep_alive: "1h",
      format: geminiSchemaToJsonSchema(args.responseSchema),
      messages: toOllamaMessages(args.systemPrompt, args.contents),
      options: {
        temperature: 0,
        num_ctx: LOCAL_CONTEXT_TOKENS,
        num_predict: 256,
      },
    }),
  });
  if (!response.ok) {
    throw makeError("http", `Local Ari model HTTP ${response.status}`, {
      status: response.status,
    });
  }
  const payload = await response.json() as OllamaResponse;
  const text = payload.message?.content?.trim() ?? "";
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw makeError("malformed", "The local Ari model returned invalid JSON");
  }
  const promptTokens = payload.prompt_eval_count ?? 0;
  const completionTokens = payload.eval_count ?? 0;
  return {
    value,
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
}

// Internal — minimal shape of the Gemini API response we depend on
interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<
        | { text: string; thoughtSignature?: string }
        | {
          // issue #3605 — model this explicitly. While the signature was not
          // in this interface the parser could not see it, so every echoed
          // call went out unsigned and every follow-up turn 400'd.
          functionCall: {
            name: string;
            args?: Record<string, unknown>;
            thoughtSignature?: string;
          };
          thoughtSignature?: string;
        }
      >;
    };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
    cachedContentTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

interface OllamaToolCall {
  function?: {
    name?: string;
    arguments?: Record<string, unknown>;
  };
}

interface OllamaMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  images?: string[];
  tool_name?: string;
  tool_calls?: OllamaToolCall[];
}

interface OllamaResponse {
  message?: {
    content?: string;
    tool_calls?: OllamaToolCall[];
  };
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
}

function localModelConfig(): { baseUrl: string; modelId: string } | null {
  if (Deno.env.get("ARI_LOCAL_MODEL_ENABLED") !== "true") return null;

  const rawBaseUrl = Deno.env.get("ARI_LOCAL_MODEL_BASE_URL") ??
    "http://host.docker.internal:11434";
  let parsed: URL;
  try {
    parsed = new URL(rawBaseUrl);
  } catch {
    throw makeError("config", "ARI_LOCAL_MODEL_BASE_URL is invalid.");
  }
  const allowedHosts = new Set([
    "host.docker.internal",
    "127.0.0.1",
    "localhost",
  ]);
  if (
    parsed.protocol !== "http:" || !allowedHosts.has(parsed.hostname) ||
    parsed.username || parsed.password || parsed.search || parsed.hash ||
    (parsed.port && parsed.port !== "11434")
  ) {
    throw makeError(
      "config",
      "Ari's local model endpoint must be an uncredentialed loopback Ollama URL on port 11434.",
    );
  }
  const modelId = (Deno.env.get("ARI_LOCAL_MODEL_ID") ?? "qwen3:4b-instruct")
    .trim();
  if (!/^[A-Za-z0-9._:-]{1,80}$/.test(modelId)) {
    throw makeError("config", "ARI_LOCAL_MODEL_ID is invalid.");
  }
  return { baseUrl: parsed.origin, modelId };
}

function toOllamaMessages(
  systemPrompt: string,
  contents: GeminiContentMessage[],
): OllamaMessage[] {
  const unsupportedInlineData = contents.some((content) =>
    content.parts.some((part) =>
      "inlineData" in part &&
      !part.inlineData.mimeType.toLowerCase().startsWith("image/")
    )
  );
  if (unsupportedInlineData) {
    // Ollama's chat wire format accepts image bytes, but not audio, video, or
    // arbitrary document bytes. Silently dropping those parts would let Ari
    // answer as though it had inspected evidence it never received.
    throw makeError(
      "unsupported_input",
      "Ari’s current local test model can’t read this attachment type. The upload is safe and still here; use the production multimodal model or attach an image or text file for this local test.",
    );
  }
  const messages: OllamaMessage[] = [{
    role: "system",
    content: systemPrompt,
  }];

  for (const content of contents) {
    const text = content.parts.flatMap((part) =>
      "text" in part ? [part.text] : []
    ).join("\n").trim();
    const images = content.parts.flatMap((part) =>
      "inlineData" in part && part.inlineData.mimeType.startsWith("image/")
        ? [part.inlineData.data]
        : []
    );
    const toolCalls = content.parts.flatMap((part) =>
      "functionCall" in part
        ? [{
          function: {
            name: part.functionCall.name,
            arguments: part.functionCall.args,
          },
        }]
        : []
    );
    const toolResponses = content.parts.flatMap((part) =>
      "functionResponse" in part
        ? [{
          role: "tool" as const,
          content: JSON.stringify(part.functionResponse.response),
          tool_name: part.functionResponse.name,
        }]
        : []
    );

    if (toolCalls.length > 0 || (content.role === "model" && text)) {
      messages.push({
        role: "assistant",
        content: text,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
    } else if (content.role === "user" && (text || images.length > 0)) {
      messages.push({
        role: "user",
        content: text,
        ...(images.length > 0 ? { images } : {}),
      });
    }
    messages.push(...toolResponses);
  }
  return messages;
}

async function callLocalOllama(
  config: { baseUrl: string; modelId: string },
  args: {
    systemPrompt: string;
    contents: GeminiContentMessage[];
    toolDefinitions: GeminiToolDef[];
    signal?: AbortSignal;
  },
): Promise<GeminiResult> {
  const response = await fetch(`${config.baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: args.signal ??
      AbortSignal.timeout(ARI_LOCAL_MODEL_REQUEST_TIMEOUT_MS),
    body: JSON.stringify({
      model: config.modelId,
      stream: false,
      // Qwen3's smaller local variants default to a hidden reasoning pass.
      // The Ari loop already owns explicit planning and tool observations, so
      // disabling that pass preserves the worker budget without weakening the
      // production Gemini lane.
      think: false,
      keep_alive: "1h",
      messages: toOllamaMessages(args.systemPrompt, args.contents),
      tools: args.toolDefinitions.map((definition) => ({
        type: "function",
        function: {
          name: definition.name,
          description: definition.description,
          parameters: definition.parameters,
        },
      })),
      options: {
        temperature: TEMPERATURE,
        // Ari's tool contract plus a live setup plan can exceed Ollama's
        // 4K default before the user sends an answer. Keep the local lane at
        // the same practical context scale as the production reasoning path.
        num_ctx: LOCAL_CONTEXT_TOKENS,
        num_predict: LOCAL_MAX_OUTPUT_TOKENS,
      },
    }),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 500);
    throw makeError("http", `Local Ari model HTTP ${response.status}`, {
      status: response.status,
      detail,
    });
  }
  const payload = await response.json() as OllamaResponse;
  const toolCalls = (payload.message?.tool_calls ?? []).flatMap((call) => {
    const name = call.function?.name;
    if (!name) return [];
    return [{
      name,
      args: call.function?.arguments ?? {},
    }];
  });
  const textResponse = payload.message?.content?.trim() || undefined;
  if (!textResponse && toolCalls.length === 0) {
    throw makeError("empty", "The local Ari model returned no usable content.");
  }
  const promptTokens = payload.prompt_eval_count ?? 0;
  const completionTokens = payload.eval_count ?? 0;
  return {
    textResponse,
    toolCalls,
    toolCall: toolCalls.at(-1),
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
    finishReason: payload.done_reason ?? "stop",
    attemptCount: 1,
  };
}

// Ari's recorded model identity lives in the leaf module (#3355) so callers
// that only stamp it do not import this provider wrapper.
export { ARI_MODEL_VERSION } from "./ariModelVersion.ts";

/**
 * #4764 W1: the provider's own reason for a rejected request, safe to log.
 * Parses the JSON error body Gemini returns ({error:{status,message}}) and
 * truncates the message to 200 characters. Never returns the raw body.
 */
export function geminiErrorSummary(
  detail: unknown,
): { status?: string; message?: string } {
  if (typeof detail !== "string" || !detail.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(detail);
  } catch {
    // The stored body is cut at 500 characters; read the fields directly.
    const status = /"status"\s*:\s*"([A-Z_]{1,60})"/.exec(detail)?.[1];
    const message = /"message"\s*:\s*"((?:[^"\\]|\\.){1,400})/.exec(detail)
      ?.[1];
    const out: { status?: string; message?: string } = {};
    if (status) out.status = status;
    if (message) {
      out.message = message.replace(/\\n|\s+/g, " ").trim().slice(0, 200);
    }
    return out;
  }
  const root = Array.isArray(parsed) ? parsed[0] : parsed;
  const error = (root as { error?: unknown } | null)?.error as
    | { status?: unknown; message?: unknown }
    | undefined;
  if (!error || typeof error !== "object") return {};
  const out: { status?: string; message?: string } = {};
  if (typeof error.status === "string") out.status = error.status.slice(0, 60);
  if (typeof error.message === "string") {
    out.message = error.message.replace(/\s+/g, " ").trim().slice(0, 200);
  }
  return out;
}
