// Ari multi-model — the Claude adapter.
//
// Takes the same arguments agentGemini's router passes every provider and
// returns the same GeminiResult shape, so nothing above the router knows
// which model answered. Built on the official Anthropic SDK.
//
// Claude Opus 5.5 / Sonnet 5.5 specifics this file honours:
//   - Thinking is always on and cannot be disabled; depth is `output_config.
//     effort` (the router's difficulty tier maps onto it).
//   - No temperature (a 400 on current models) and no assistant prefill (the
//     neutral transcript always ends on a user turn).
//   - Forced tool choice is a 400, so the router never sends a forced call
//     here (ariProviderForcesTools).
//   - `stop_reason: "refusal"` is checked before content is read, and the
//     server-side `fallbacks: "default"` re-runs a declined request on another
//     Claude model inside the same call; a refusal that survives that becomes
//     a failover to the next provider in the chain.
//   - Thinking blocks are not replayed (see ariProviderTranscript.ts).

import Anthropic from "npm:@anthropic-ai/sdk@1.16.0";
import type {
  GeminiContentMessage,
  GeminiResult,
  GeminiToolCall,
  GeminiToolDef,
  GeminiUsage,
} from "./agentGemini.ts";
import { aiCallCostMicros, aiModelSpec } from "./aiModels.ts";
import { recordApiCall } from "./apiHealthLog.ts";
import {
  ARI_CUTOFF_HEALTH_MARKER,
  ariAbortCode,
  ariCutoffHealthError,
} from "./ariModelDeadline.ts";
import {
  ariAttemptController,
  ariProviderEffort,
  ariProviderError,
  ariProviderMaxOutputTokens,
  ariStreamControl,
  awaitWithPulse,
} from "./ariProviderCommon.ts";
import {
  decodeTextAttachment,
  type NeutralTurn,
  toNeutralTranscript,
  toProviderJsonSchema,
} from "./ariProviderTranscript.ts";

/** Models that accept the server-side refusal fallback (`fallbacks`). */
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5"]);
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export interface AriAnthropicDeps {
  apiKey: string;
  /** Tests only. */
  fetch?: typeof fetch;
}

function client(deps: AriAnthropicDeps): Anthropic {
  return new Anthropic({
    apiKey: deps.apiKey,
    // The router owns retry and failover inside the turn deadline; the SDK's
    // own retries would spend that deadline twice.
    maxRetries: 0,
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
  });
}

function toClaudeContent(
  turn: NeutralTurn,
): Anthropic.Beta.BetaContentBlockParam[] {
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const part of turn.parts) {
    if (part.kind === "text") {
      blocks.push({ type: "text", text: part.text });
    } else if (part.kind === "call") {
      blocks.push({
        type: "tool_use",
        id: part.id,
        name: part.name,
        input: part.args,
      });
    } else if (part.kind === "result") {
      blocks.push({
        type: "tool_result",
        tool_use_id: part.id,
        content: JSON.stringify(part.response),
      });
    } else {
      const mime = part.mimeType.toLowerCase();
      if (mime === "application/pdf") {
        blocks.push({
          type: "document",
          source: {
            type: "base64",
            media_type: "application/pdf",
            data: part.data,
          },
        });
      } else if (mime.startsWith("text/")) {
        const text = decodeTextAttachment(part.data);
        if (text.trim()) {
          blocks.push({
            type: "document",
            source: { type: "text", media_type: "text/plain", data: text },
          });
        }
      } else if (
        mime === "image/jpeg" || mime === "image/png" ||
        mime === "image/gif" || mime === "image/webp"
      ) {
        blocks.push({
          type: "image",
          source: { type: "base64", media_type: mime, data: part.data },
        });
      } else {
        throw ariProviderError(
          "anthropic",
          "unsupported_input",
          `Claude cannot read ${mime} attachments.`,
        );
      }
    }
  }
  return blocks;
}

export function toClaudeMessages(
  contents: readonly GeminiContentMessage[],
): Anthropic.Beta.BetaMessageParam[] {
  return toNeutralTranscript(contents, "toolu_ari_").map((turn) => ({
    role: turn.role,
    content: toClaudeContent(turn),
  }));
}

function claudeTools(
  tools: readonly GeminiToolDef[],
): Anthropic.Beta.BetaToolUnion[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: toProviderJsonSchema(tool.parameters, {
      closeObjects: false,
    }) as Anthropic.Beta.BetaTool.InputSchema,
  }));
}

function usageOf(
  model: string,
  message: Anthropic.Beta.BetaMessage,
): GeminiUsage {
  const usage = message.usage;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const input = usage.input_tokens + cacheRead + cacheWrite;
  const thinking = usage.output_tokens_details?.thinking_tokens ?? 0;
  // A server-side fallback may have answered on another Claude model; price
  // the call at the model that served it when it is on the closed list.
  const spec = aiModelSpec("anthropic", message.model) ??
    aiModelSpec("anthropic", model);
  return {
    prompt_tokens: input,
    completion_tokens: Math.max(0, usage.output_tokens - thinking),
    total_tokens: input + usage.output_tokens,
    cached_input_tokens: cacheRead,
    thinking_tokens: thinking,
    provider: "anthropic",
    model: spec?.id ?? model,
    cost_micros: spec
      ? aiCallCostMicros(spec, {
        inputTokens: input,
        cachedInputTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        outputTokens: usage.output_tokens,
      })
      : 0,
  };
}

function fallbackParams(model: string): {
  betas?: Anthropic.Beta.AnthropicBeta[];
  fallbacks?: "default";
} {
  return FALLBACK_MODELS.has(model)
    ? { betas: [FALLBACK_BETA], fallbacks: "default" }
    : {};
}

// The SDK types its signal with Node's AbortSignal; under Deno 1.x that is a
// different type from the runtime's global one, though the object is the same.
type ClaudeRequestOptions = NonNullable<
  Parameters<Anthropic["beta"]["messages"]["create"]>[1]
>;

function requestOptions(signal: AbortSignal | undefined): ClaudeRequestOptions {
  return { signal } as unknown as ClaudeRequestOptions;
}

function wrapError(error: unknown, signal: AbortSignal | undefined): never {
  if (signal?.aborted) throw signal.reason ?? error;
  if (error instanceof Anthropic.APIUserAbortError) throw error;
  if (error instanceof Anthropic.APIError && typeof error.status === "number") {
    throw ariProviderError(
      "anthropic",
      "http",
      `Claude HTTP ${error.status}`,
      { status: error.status, detail: error.message.slice(0, 500) },
    );
  }
  if (error instanceof Error && "kind" in error) throw error;
  throw ariProviderError(
    "anthropic",
    "http",
    "Claude request failed",
    { detail: error instanceof Error ? error.message.slice(0, 500) : "" },
  );
}

export async function callAnthropicAri(
  deps: AriAnthropicDeps,
  args: {
    model: string;
    systemPrompt: string;
    contents: GeminiContentMessage[];
    tools: GeminiToolDef[];
    signal?: AbortSignal;
    thinkingLevel?: "minimal" | "low" | "medium";
    maxOutputTokens?: number;
    onTextChunk?: (chunk: string) => void | Promise<void>;
    onStreamPulse?: () => void | Promise<void>;
  },
): Promise<GeminiResult> {
  const messages = toClaudeMessages(args.contents);
  const params = {
    model: args.model,
    max_tokens: ariProviderMaxOutputTokens(args.maxOutputTokens),
    system: args.systemPrompt,
    messages,
    ...(args.tools.length > 0
      ? {
        tools: claudeTools(args.tools),
        tool_choice: { type: "auto" as const },
      }
      : {}),
    output_config: { effort: ariProviderEffort(args.thinkingLevel) },
    // Ari's tool list and system prompt are a large, stable prefix and a turn
    // makes several calls on it: cache it automatically.
    cache_control: { type: "ephemeral" as const },
    ...fallbackParams(args.model),
  };
  const sdk = client(deps);
  const attempt = ariAttemptController(args.signal);
  // #4599 W1 rework (P3-3): an error the caller's own Stop or ownership
  // callback threw is a Stop; any other error is not an abort.
  const callerErrors: unknown[] = [];
  const fromCaller = <A extends unknown[]>(
    fn: ((...a: A) => void | Promise<void>) | undefined,
  ): ((...a: A) => Promise<void>) | undefined =>
    fn
      ? async (...a: A) => {
        try {
          await fn(...a);
        } catch (error) {
          callerErrors.push(error);
          throw error;
        }
      }
      : undefined;
  const onTextChunk = fromCaller(args.onTextChunk);
  const onStreamPulse = fromCaller(args.onStreamPulse);
  const started = Date.now();
  let message: Anthropic.Beta.BetaMessage;
  let stream: ReturnType<typeof sdk.beta.messages.stream> | undefined;
  try {
    if (onTextChunk) {
      // Events are read one at a time and each text delta is awaited where it
      // arrives, as the Gemini reader does: a failing callback (Stop, a lost
      // attempt) aborts the stream at once and nothing is left queued to land
      // in a later draft.
      stream = sdk.beta.messages.stream(params, requestOptions(attempt.signal));
      const events: AsyncIterator<Anthropic.Beta.BetaRawMessageStreamEvent> =
        stream[Symbol.asyncIterator]();
      const control = ariStreamControl(onStreamPulse);
      while (true) {
        const next = await awaitWithPulse(events.next(), control.pulse);
        if (next.done) break;
        const event = next.value;
        if (
          event.type === "content_block_delta" &&
          event.delta.type === "text_delta" && event.delta.text
        ) {
          await onTextChunk(event.delta.text);
          control.textChecked();
        } else {
          // Thinking and tool-input deltas carry no text: Stop still holds.
          await control.afterEvent();
        }
      }
      message = await stream.finalMessage();
    } else {
      message = await awaitWithPulse(
        sdk.beta.messages.create(params, requestOptions(attempt.signal)),
        onStreamPulse,
      );
    }
  } catch (error) {
    // #4599 W1: why a cut-off attempt stopped, read before this catch aborts
    // the attempt itself. Only a real abort is timeout, deadline or aborted:
    // the signal had already fired (a time cap, the job's deadline, Stop), or
    // the caller's own Stop or ownership callback threw. Anything else, such
    // as a bug's TypeError, is recorded as "unknown", never as an abort.
    const abortCode = attempt.signal.aborted
      ? ariAbortCode(attempt.signal)
      : callerErrors.includes(error)
      ? "aborted"
      : undefined;
    attempt.abort(error);
    // The abandoned stream settles as aborted; nothing may be left unhandled.
    stream?.finalMessage().catch(() => undefined);
    void recordApiCall(
      "anthropic",
      false,
      Date.now() - started,
      error instanceof Anthropic.APIError ? error.status : undefined,
      abortCode
        ? { code: abortCode, text: ARI_CUTOFF_HEALTH_MARKER }
        : error instanceof Anthropic.APIError
        ? {
          code: String(error.type ?? error.status ?? ""),
          text: error.message,
        }
        : {
          code: "unknown",
          text: error instanceof Error ? error.message.slice(0, 200) : "",
        },
    );
    wrapError(error, args.signal);
  }
  void recordApiCall("anthropic", true, Date.now() - started, 200);
  // Billed even when the response is rejected below.
  const usage = usageOf(args.model, message);

  // Read the stop reason before the content.
  if (message.stop_reason === "refusal") {
    throw ariProviderError(
      "anthropic",
      "refusal",
      "Claude declined the request",
      {
        detail: message.stop_details?.category ?? undefined,
        usage,
      },
    );
  }
  const toolCalls: GeminiToolCall[] = [];
  const text: string[] = [];
  for (const block of message.content) {
    if (block.type === "text") text.push(block.text);
    else if (block.type === "tool_use") {
      toolCalls.push({
        name: block.name,
        args: block.input && typeof block.input === "object"
          ? block.input as Record<string, unknown>
          : {},
      });
    }
  }
  if (message.stop_reason === "max_tokens" && toolCalls.length > 0) {
    // A tool input cut off at the cap can parse as a valid partial object;
    // never run it.
    throw ariProviderError(
      "anthropic",
      "malformed",
      "Claude's tool call was cut off at the output cap",
      { usage },
    );
  }
  const textResponse = text.join("").trim() ? text.join("") : undefined;
  if (!textResponse && toolCalls.length === 0) {
    throw ariProviderError(
      "anthropic",
      "empty",
      "Claude returned no usable content",
      {
        detail: `stop_reason=${message.stop_reason}`,
        usage,
      },
    );
  }
  return {
    textResponse,
    toolCalls,
    toolCall: toolCalls.at(-1),
    usage,
    finishReason: message.stop_reason === "max_tokens" ? "MAX_TOKENS" : "STOP",
    attemptCount: 1,
    provider: "anthropic",
    model: message.model,
  };
}

export async function callAnthropicStructured(
  deps: AriAnthropicDeps,
  args: {
    model: string;
    systemPrompt: string;
    contents: GeminiContentMessage[];
    responseSchema: Readonly<Record<string, unknown>>;
    signal?: AbortSignal;
    maxOutputTokens?: number;
  },
): Promise<{ value: unknown; usage: GeminiUsage }> {
  const started = Date.now();
  let message: Anthropic.Beta.BetaMessage;
  try {
    message = await client(deps).beta.messages.create({
      model: args.model,
      max_tokens: ariProviderMaxOutputTokens(args.maxOutputTokens ?? 256),
      system: args.systemPrompt,
      messages: toClaudeMessages(args.contents),
      output_config: {
        effort: "low",
        format: {
          type: "json_schema",
          schema: toProviderJsonSchema(args.responseSchema, {
            closeObjects: true,
          }) as Record<string, unknown>,
        },
      },
      ...fallbackParams(args.model),
    }, requestOptions(args.signal));
  } catch (error) {
    void recordApiCall(
      "anthropic",
      false,
      Date.now() - started,
      error instanceof Anthropic.APIError ? error.status : undefined,
      // #4599 W1: a cut-off check says why it stopped.
      args.signal?.aborted ? ariCutoffHealthError(args.signal) : undefined,
    );
    wrapError(error, args.signal);
  }
  void recordApiCall("anthropic", true, Date.now() - started, 200);
  const usage = usageOf(args.model, message);
  if (message.stop_reason === "refusal") {
    throw ariProviderError(
      "anthropic",
      "refusal",
      "Claude declined the check",
      {
        usage,
      },
    );
  }
  const text = message.content.flatMap((block) =>
    block.type === "text" ? [block.text] : []
  ).join("").trim();
  if (!text) {
    throw ariProviderError("anthropic", "empty", "Claude returned no JSON", {
      usage,
    });
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw ariProviderError(
      "anthropic",
      "malformed",
      "Claude returned invalid JSON",
      { usage },
    );
  }
  return { value, usage };
}
