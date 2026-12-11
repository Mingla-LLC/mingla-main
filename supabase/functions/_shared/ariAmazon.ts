// Ari multi-model — the Amazon Ergo adapter.
//
// Amazon Ergo 1.0 is Amazon's open-weight model, served on Bedrock. Bedrock
// offers an OpenAI-compatible Chat Completions endpoint that takes a Bedrock
// API key as a bearer token, so this adapter is plain fetch: no AWS SDK and no
// request signing. It takes the same arguments agentGemini's router passes
// every provider and returns the same GeminiResult shape.
//
// What this file assumes about Ergo (launch week, December 2026; the AWS model
// card is the authority and should be re-read before the first live trial):
//   - Called through the US cross-Region inference profile, so host data stays
//     on US Regions. Base model ids cannot be called in-Region.
//   - Text only: no images or PDFs (ariProviderReadsMime keeps those away).
//   - Reasoning is always on; `reasoning_effort` takes low…max and "none" is a
//     400. Reasoning tokens are priced as output (the cautious reading).
//   - Forced tool choice is not documented, so the router never sends a forced
//     call here (ariProviderForcesTools).
//   - Streaming is not documented for this endpoint, so the answer is read in
//     one response and handed to the live stream as one chunk once it has
//     passed every check below. Nothing reaches the host from a reply that is
//     then thrown away.

import type {
  GeminiContentMessage,
  GeminiResult,
  GeminiToolCall,
  GeminiToolDef,
  GeminiUsage,
} from "./agentGemini.ts";
import { aiCallCostMicros, aiModelSpec } from "./aiModels.ts";
import { recordApiCall } from "./apiHealthLog.ts";
import { ariCutoffHealthError } from "./ariModelDeadline.ts";
import {
  ariAttemptController,
  ariProviderEffort,
  ariProviderError,
  ariProviderMaxOutputTokens,
  awaitWithPulse,
} from "./ariProviderCommon.ts";
import {
  decodeTextAttachment,
  type NeutralTurn,
  toNeutralTranscript,
  toProviderJsonSchema,
} from "./ariProviderTranscript.ts";

// us-east-2: the region where Ergo was verified answering from the Mingla
// AWS account (#4599, 6 Dec 2026). Bedrock model access is granted per source
// region even for a US cross-Region profile, so the endpoint must be a region
// the account has Ergo enabled in; us-west-2 was never verified.
export const BEDROCK_REGION = "us-east-2";
export const BEDROCK_CHAT_COMPLETIONS_URL =
  `https://bedrock-runtime.${BEDROCK_REGION}.amazonaws.com/openai/v1/chat/completions`;

/** Registry id (amazon:<id>) → the Bedrock US inference profile. */
const BEDROCK_PROFILE: Readonly<Record<string, string>> = {
  "ergo-1.0": "us.amazon.ergo-1.0",
};

export function bedrockModelId(model: string): string {
  return BEDROCK_PROFILE[model] ?? model;
}

export interface AriAmazonDeps {
  apiKey: string;
  /** Tests only. */
  fetch?: typeof fetch;
  /**
   * #4599 W2: a label written to every API Health row of these calls (the
   * claim-check shadow), so they can be measured apart from live calls.
   */
  healthTag?: string;
}

type ChatMessage =
  | { role: "system" | "user"; content: string }
  | {
    role: "assistant";
    content: string | null;
    tool_calls?: Array<{
      id: string;
      type: "function";
      function: { name: string; arguments: string };
    }>;
  }
  | { role: "tool"; tool_call_id: string; content: string };

interface ChatCompletion {
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      content?: string | null;
      refusal?: string | null;
      tool_calls?: Array<{
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };
}

function userText(turn: NeutralTurn): string {
  const texts: string[] = [];
  for (const part of turn.parts) {
    if (part.kind === "text") texts.push(part.text);
    else if (part.kind === "inline") {
      if (!part.mimeType.toLowerCase().startsWith("text/")) {
        throw ariProviderError(
          "amazon",
          "unsupported_input",
          `Amazon Ergo cannot read ${part.mimeType} attachments.`,
        );
      }
      const text = decodeTextAttachment(part.data);
      if (text.trim()) texts.push(text);
    }
  }
  return texts.join("\n\n");
}

export function toBedrockMessages(
  systemPrompt: string,
  contents: readonly GeminiContentMessage[],
): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: "system", content: systemPrompt }];
  for (const turn of toNeutralTranscript(contents, "call_ari_")) {
    if (turn.role === "assistant") {
      const text = turn.parts.flatMap((part) =>
        part.kind === "text" ? [part.text] : []
      ).join("\n");
      const calls = turn.parts.flatMap((part) =>
        part.kind === "call"
          ? [{
            id: part.id,
            type: "function" as const,
            function: { name: part.name, arguments: JSON.stringify(part.args) },
          }]
          : []
      );
      messages.push({
        role: "assistant",
        content: text || null,
        ...(calls.length > 0 ? { tool_calls: calls } : {}),
      });
      continue;
    }
    // Results answer the assistant turn right before them and must come
    // first, each as its own tool message.
    for (const part of turn.parts) {
      if (part.kind === "result") {
        messages.push({
          role: "tool",
          tool_call_id: part.id,
          content: JSON.stringify(part.response),
        });
      }
    }
    const text = userText(turn);
    if (text.trim()) messages.push({ role: "user", content: text });
  }
  return messages;
}

function bedrockTools(tools: readonly GeminiToolDef[]) {
  return tools.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: toProviderJsonSchema(tool.parameters, {
        closeObjects: false,
      }),
    },
  }));
}

function usageOf(model: string, completion: ChatCompletion): GeminiUsage {
  const input = completion.usage?.prompt_tokens ?? 0;
  const cached = completion.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  const output = completion.usage?.completion_tokens ?? 0;
  const reasoning =
    completion.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
  const spec = aiModelSpec("amazon", model);
  return {
    prompt_tokens: input,
    completion_tokens: Math.max(0, output - reasoning),
    total_tokens: completion.usage?.total_tokens ?? input + output,
    cached_input_tokens: cached,
    thinking_tokens: reasoning,
    provider: "amazon",
    model,
    cost_micros: spec
      ? aiCallCostMicros(spec, {
        inputTokens: input,
        cachedInputTokens: cached,
        outputTokens: output,
      })
      : 0,
  };
}

async function postChat(
  deps: AriAmazonDeps,
  body: Record<string, unknown>,
  signal: AbortSignal | undefined,
): Promise<ChatCompletion> {
  const started = Date.now();
  const tag = deps.healthTag;
  const record = (
    ok: boolean,
    status?: number,
    err?: { code?: string; text?: string },
  ): void => {
    const text = tag ? [tag, err?.text].filter(Boolean).join(" ") : err?.text;
    void recordApiCall(
      "amazon",
      ok,
      Date.now() - started,
      status,
      err?.code || text ? { code: err?.code, text } : undefined,
    );
  };
  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(BEDROCK_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${deps.apiKey}`,
      },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (signal?.aborted) {
      // #4599 W1: a cut-off attempt is a failed call in API Health too,
      // marked so the probe never reads it as an outage.
      record(false, undefined, ariCutoffHealthError(signal));
      throw signal.reason ?? error;
    }
    record(false);
    throw ariProviderError("amazon", "http", "Amazon Ergo request failed", {
      detail: error instanceof Error ? error.message.slice(0, 500) : "",
    });
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    record(false, response.status, text ? { text: text.slice(0, 300) } : {});
    throw ariProviderError(
      "amazon",
      "http",
      `Amazon Ergo HTTP ${response.status}`,
      { status: response.status, detail: text.slice(0, 500) },
    );
  }
  let payload: ChatCompletion;
  try {
    payload = await response.json() as ChatCompletion;
  } catch (error) {
    if (signal?.aborted) {
      record(false, response.status, ariCutoffHealthError(signal));
      throw signal.reason ?? error;
    }
    record(false, response.status);
    throw ariProviderError(
      "amazon",
      "malformed",
      "Amazon Ergo returned unreadable JSON",
    );
  }
  record(true, response.status);
  return payload;
}

function refusalCheck(completion: ChatCompletion, usage: GeminiUsage): void {
  const choice = completion.choices?.[0];
  if (choice?.finish_reason === "content_filter" || choice?.message?.refusal) {
    throw ariProviderError(
      "amazon",
      "refusal",
      "Amazon Ergo declined the request",
      { detail: choice?.message?.refusal?.slice(0, 200) ?? undefined, usage },
    );
  }
}

export async function callAmazonAri(
  deps: AriAmazonDeps,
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
  const body = {
    model: bedrockModelId(args.model),
    messages: toBedrockMessages(args.systemPrompt, args.contents),
    ...(args.tools.length > 0
      ? { tools: bedrockTools(args.tools), tool_choice: "auto" }
      : {}),
    reasoning_effort: ariProviderEffort(args.thinkingLevel),
    max_completion_tokens: ariProviderMaxOutputTokens(args.maxOutputTokens),
  };
  const attempt = ariAttemptController(args.signal);
  let completion: ChatCompletion;
  try {
    completion = await awaitWithPulse(
      postChat(deps, body, attempt.signal),
      args.onStreamPulse,
    );
  } catch (error) {
    // Stop the request whatever ended the wait, the caller's callbacks
    // included.
    attempt.abort(error);
    if (args.signal?.aborted) throw args.signal.reason ?? error;
    throw error;
  }
  // Billed even when the response is rejected below.
  const usage = usageOf(args.model, completion);
  refusalCheck(completion, usage);
  const choice = completion.choices?.[0];
  const toolCalls: GeminiToolCall[] = [];
  for (const call of choice?.message?.tool_calls ?? []) {
    const name = call.function?.name;
    if (!name) {
      throw ariProviderError(
        "amazon",
        "malformed",
        "Amazon Ergo returned a tool call with no name",
        { usage },
      );
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(call.function?.arguments || "{}");
    } catch {
      throw ariProviderError(
        "amazon",
        "malformed",
        "Amazon Ergo returned tool arguments that are not JSON",
        { usage },
      );
    }
    toolCalls.push({
      name,
      args: parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {},
    });
  }
  if (choice?.finish_reason === "length" && toolCalls.length > 0) {
    throw ariProviderError(
      "amazon",
      "malformed",
      "Amazon Ergo's tool call was cut off at the output cap",
      { usage },
    );
  }
  const content = choice?.message?.content ?? "";
  const textResponse = content.trim() ? content : undefined;
  if (!textResponse && toolCalls.length === 0) {
    throw ariProviderError(
      "amazon",
      "empty",
      "Amazon Ergo returned no usable content",
      { detail: `finish_reason=${choice?.finish_reason ?? "none"}`, usage },
    );
  }
  // Only a reply that passed every check reaches the live stream.
  if (textResponse && args.onTextChunk) {
    try {
      await args.onTextChunk(textResponse);
    } catch (error) {
      // The reply is complete and billed. Stop or an ownership check failed
      // while it was delivered: carry the usage so the turn is charged. The
      // router throws the caller's own error, never this wrapper.
      const delivery = ariProviderError(
        "amazon",
        "http",
        "Delivery of the Amazon Ergo reply was stopped",
        { detail: "caller_stopped_delivery", usage },
      );
      (delivery as Error & { cause?: unknown }).cause = error;
      throw delivery;
    }
  }
  return {
    textResponse,
    toolCalls,
    toolCall: toolCalls.at(-1),
    usage,
    finishReason: choice?.finish_reason === "length" ? "MAX_TOKENS" : "STOP",
    attemptCount: 1,
    provider: "amazon",
    model: args.model,
  };
}

export async function callAmazonStructured(
  deps: AriAmazonDeps,
  args: {
    model: string;
    systemPrompt: string;
    contents: GeminiContentMessage[];
    responseSchema: Readonly<Record<string, unknown>>;
    signal?: AbortSignal;
    maxOutputTokens?: number;
  },
): Promise<{ value: unknown; usage: GeminiUsage }> {
  const completion = await postChat(deps, {
    model: bedrockModelId(args.model),
    messages: toBedrockMessages(args.systemPrompt, args.contents),
    reasoning_effort: "low",
    max_completion_tokens: ariProviderMaxOutputTokens(
      args.maxOutputTokens ?? 256,
    ),
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "ari_structured",
        schema: toProviderJsonSchema(args.responseSchema, {
          closeObjects: false,
        }),
        strict: false,
      },
    },
  }, args.signal);
  const usage = usageOf(args.model, completion);
  refusalCheck(completion, usage);
  const text = completion.choices?.[0]?.message?.content?.trim() ?? "";
  if (!text) {
    throw ariProviderError("amazon", "empty", "Amazon Ergo returned no JSON", {
      usage,
    });
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw ariProviderError(
      "amazon",
      "malformed",
      "Amazon Ergo returned invalid JSON",
      { usage },
    );
  }
  return { value, usage };
}
