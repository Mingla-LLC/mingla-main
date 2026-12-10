// Ari multi-model — the OpenAI adapter, on the Responses API.
//
// Same contract as ariAnthropic.ts: the router's arguments in, a GeminiResult
// out. The Responses API is used rather than Chat Completions because OpenAI
// documents function calling on its current GPT-6 models through Responses.
// Calls are stateless (`store: false`) and carry the whole neutral transcript,
// like every other Ari call; no reasoning items are replayed, so function_call
// items are sent without the item ids that would tie them to one.
//
// Plain fetch, matching every other OpenAI call in supabase/functions.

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
  ariStreamControl,
  awaitWithPulse,
} from "./ariProviderCommon.ts";
import {
  decodeTextAttachment,
  type NeutralTurn,
  toNeutralTranscript,
  toProviderJsonSchema,
} from "./ariProviderTranscript.ts";

export const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";

export interface AriOpenAIDeps {
  apiKey: string;
  /** Tests only. */
  fetch?: typeof fetch;
}

type InputItem = Record<string, unknown>;

function toOpenAIInput(turns: readonly NeutralTurn[]): InputItem[] {
  const items: InputItem[] = [];
  for (const turn of turns) {
    if (turn.role === "assistant") {
      const text: string[] = [];
      const flushText = () => {
        if (text.length > 0) {
          items.push({ role: "assistant", content: text.join("\n") });
          text.length = 0;
        }
      };
      for (const part of turn.parts) {
        if (part.kind === "text") text.push(part.text);
        else if (part.kind === "call") {
          flushText();
          items.push({
            type: "function_call",
            call_id: part.id,
            name: part.name,
            arguments: JSON.stringify(part.args),
          });
        }
      }
      flushText();
      continue;
    }
    const content: InputItem[] = [];
    for (const part of turn.parts) {
      if (part.kind === "result") {
        items.push({
          type: "function_call_output",
          call_id: part.id,
          output: JSON.stringify(part.response),
        });
      } else if (part.kind === "text") {
        content.push({ type: "input_text", text: part.text });
      } else if (part.kind === "inline") {
        const mime = part.mimeType.toLowerCase();
        if (mime.startsWith("image/")) {
          content.push({
            type: "input_image",
            image_url: `data:${mime};base64,${part.data}`,
          });
        } else if (mime === "application/pdf") {
          content.push({
            type: "input_file",
            filename: "attachment.pdf",
            file_data: `data:application/pdf;base64,${part.data}`,
          });
        } else if (mime.startsWith("text/")) {
          const text = decodeTextAttachment(part.data);
          if (text.trim()) content.push({ type: "input_text", text });
        } else {
          throw ariProviderError(
            "openai",
            "unsupported_input",
            `OpenAI cannot read ${mime} attachments.`,
          );
        }
      }
    }
    if (content.length > 0) items.push({ role: "user", content });
  }
  return items;
}

export function toOpenAIInputFromContents(
  contents: readonly GeminiContentMessage[],
): InputItem[] {
  return toOpenAIInput(toNeutralTranscript(contents, "call_ari_"));
}

interface OpenAIResponse {
  model?: string;
  status?: string;
  incomplete_details?: { reason?: string } | null;
  error?: { code?: string; message?: string } | null;
  output?: Array<
    {
      type?: string;
      name?: string;
      arguments?: string;
      content?: Array<{ type?: string; text?: string; refusal?: string }>;
    }
  >;
  usage?: {
    input_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
    output_tokens?: number;
    output_tokens_details?: { reasoning_tokens?: number };
    total_tokens?: number;
  };
}

function usageOf(model: string, response: OpenAIResponse): GeminiUsage {
  const input = response.usage?.input_tokens ?? 0;
  const cached = response.usage?.input_tokens_details?.cached_tokens ?? 0;
  const output = response.usage?.output_tokens ?? 0;
  const reasoning = response.usage?.output_tokens_details?.reasoning_tokens ??
    0;
  const spec = aiModelSpec("openai", model);
  return {
    prompt_tokens: input,
    completion_tokens: Math.max(0, output - reasoning),
    total_tokens: response.usage?.total_tokens ?? input + output,
    cached_input_tokens: cached,
    thinking_tokens: reasoning,
    provider: "openai",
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

/** Parse complete SSE frames; the incomplete tail is returned for the next read. */
export function parseOpenAISseFrames(input: string): {
  events: Array<Record<string, unknown>>;
  remainder: string;
} {
  const frames = input.replaceAll("\r\n", "\n").split("\n\n");
  const remainder = frames.pop() ?? "";
  const events: Array<Record<string, unknown>> = [];
  for (const frame of frames) {
    const data = frame.split("\n").filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart()).join("\n");
    if (!data || data === "[DONE]") continue;
    try {
      events.push(JSON.parse(data) as Record<string, unknown>);
    } catch {
      throw ariProviderError(
        "openai",
        "malformed",
        "OpenAI returned malformed SSE data",
      );
    }
  }
  return { events, remainder };
}

async function readStream(
  response: Response,
  onChunk: (delta: string) => void | Promise<void>,
  onPulse: (() => void | Promise<void>) | undefined,
): Promise<OpenAIResponse> {
  if (!response.body) {
    throw ariProviderError(
      "openai",
      "empty",
      "OpenAI returned an empty stream",
    );
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let wire = "";
  let final: OpenAIResponse | null = null;
  const control = ariStreamControl(onPulse);
  // Each chunk is awaited where it is read, as the Gemini reader does: a
  // failing callback (Stop, a lost attempt) cancels the stream at once and
  // nothing is left queued to land in a later draft.
  const consume = async (event: Record<string, unknown>) => {
    const type = event.type;
    if (
      type === "response.output_text.delta" && typeof event.delta === "string"
    ) {
      if (event.delta) {
        await onChunk(event.delta);
        control.textChecked();
      }
      return;
    }
    if (
      type === "response.completed" || type === "response.incomplete" ||
      type === "response.failed"
    ) {
      final = (event.response ?? null) as OpenAIResponse | null;
    } else if (type === "error") {
      throw ariProviderError("openai", "http", "OpenAI stream error", {
        detail: JSON.stringify(event).slice(0, 500),
      });
    }
    // Tool arguments, reasoning and the rest carry no text: Stop still holds.
    await control.afterEvent();
  };
  try {
    while (true) {
      const { done, value } = await awaitWithPulse(
        reader.read(),
        control.pulse,
      );
      if (done) break;
      wire += decoder.decode(value, { stream: true });
      const parsed = parseOpenAISseFrames(wire);
      wire = parsed.remainder;
      for (const event of parsed.events) await consume(event);
    }
    wire += decoder.decode();
    if (wire.trim()) {
      for (const event of parseOpenAISseFrames(`${wire}\n\n`).events) {
        await consume(event);
      }
    }
  } catch (error) {
    await reader.cancel(error).catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (!final) {
    throw ariProviderError(
      "openai",
      "malformed",
      "OpenAI stream ended without a response",
    );
  }
  return final;
}

async function postResponses(
  deps: AriOpenAIDeps,
  body: Record<string, unknown>,
  signal: AbortSignal | undefined,
): Promise<Response> {
  const started = Date.now();
  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(OPENAI_RESPONSES_URL, {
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
      // #4599 W1: a cut-off attempt is a failed call in API Health too.
      void recordApiCall(
        "openai",
        false,
        Date.now() - started,
        undefined,
        ariCutoffHealthError(signal),
      );
      throw signal.reason ?? error;
    }
    void recordApiCall("openai", false, Date.now() - started);
    throw ariProviderError("openai", "http", "OpenAI request failed", {
      detail: error instanceof Error ? error.message.slice(0, 500) : "",
    });
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let code: string | undefined;
    try {
      code = (JSON.parse(text) as { error?: { code?: string; type?: string } })
        ?.error?.code ?? undefined;
    } catch {
      code = undefined;
    }
    void recordApiCall("openai", false, Date.now() - started, response.status, {
      ...(code ? { code } : {}),
      ...(text ? { text: text.slice(0, 300) } : {}),
    });
    throw ariProviderError("openai", "http", `OpenAI HTTP ${response.status}`, {
      status: response.status,
      detail: text.slice(0, 500),
    });
  }
  void recordApiCall("openai", true, Date.now() - started, response.status);
  return response;
}

/**
 * A failed response is never an answer, and an incomplete one is accepted
 * only when it stopped at the output cap. A content filter is a refusal, and
 * any other reason is not an answer; all carry the billed usage so the router
 * charges them and fails over.
 */
function rejectUnfinished(response: OpenAIResponse, usage: GeminiUsage): void {
  if (response.status === "failed") {
    throw ariProviderError("openai", "http", "OpenAI response failed", {
      detail: JSON.stringify(response.error ?? {}).slice(0, 500),
      usage,
    });
  }
  if (response.status !== "incomplete") return;
  const reason = response.incomplete_details?.reason;
  if (reason === "max_output_tokens") return;
  if (reason === "content_filter") {
    throw ariProviderError(
      "openai",
      "refusal",
      "OpenAI's content filter stopped the response",
      { usage },
    );
  }
  throw ariProviderError(
    "openai",
    "malformed",
    "OpenAI returned an incomplete response",
    { detail: `incomplete_reason=${reason ?? "unknown"}`, usage },
  );
}

function readOutput(response: OpenAIResponse, usage: GeminiUsage): {
  text: string | undefined;
  toolCalls: GeminiToolCall[];
} {
  const text: string[] = [];
  const toolCalls: GeminiToolCall[] = [];
  for (const item of response.output ?? []) {
    if (item.type === "message") {
      for (const part of item.content ?? []) {
        if (part.type === "refusal") {
          throw ariProviderError(
            "openai",
            "refusal",
            "OpenAI declined the request",
            { usage },
          );
        }
        if (part.type === "output_text" && typeof part.text === "string") {
          text.push(part.text);
        }
      }
    } else if (item.type === "function_call" && typeof item.name === "string") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(item.arguments || "{}");
      } catch {
        throw ariProviderError(
          "openai",
          "malformed",
          "OpenAI returned unparseable tool arguments",
          { usage },
        );
      }
      toolCalls.push({
        name: item.name,
        args: parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? parsed as Record<string, unknown>
          : {},
      });
    }
  }
  const joined = text.join("");
  return { text: joined.trim() ? joined : undefined, toolCalls };
}

export async function callOpenAIAri(
  deps: AriOpenAIDeps,
  args: {
    model: string;
    systemPrompt: string;
    contents: GeminiContentMessage[];
    tools: GeminiToolDef[];
    allowedFunctionNames?: readonly string[];
    signal?: AbortSignal;
    thinkingLevel?: "minimal" | "low" | "medium";
    maxOutputTokens?: number;
    onTextChunk?: (chunk: string) => void | Promise<void>;
    onStreamPulse?: () => void | Promise<void>;
  },
): Promise<GeminiResult> {
  const forced =
    args.allowedFunctionNames?.filter((name) =>
      args.tools.some((tool) => tool.name === name)
    ) ?? [];
  // A forced call offers only the allowed tools and requires one of them —
  // the Responses equivalent of Gemini's mode ANY + allowedFunctionNames.
  const offered = forced.length > 0
    ? args.tools.filter((tool) => forced.includes(tool.name))
    : args.tools;
  const body: Record<string, unknown> = {
    model: args.model,
    instructions: args.systemPrompt,
    input: toOpenAIInputFromContents(args.contents),
    store: false,
    max_output_tokens: ariProviderMaxOutputTokens(args.maxOutputTokens),
    reasoning: { effort: ariProviderEffort(args.thinkingLevel) },
    ...(offered.length > 0
      ? {
        tools: offered.map((tool) => ({
          type: "function",
          name: tool.name,
          description: tool.description,
          parameters: toProviderJsonSchema(tool.parameters, {
            closeObjects: false,
          }),
          strict: false,
        })),
        tool_choice: forced.length === 1
          ? { type: "function", name: forced[0] }
          : forced.length > 1
          ? "required"
          : "auto",
      }
      : {}),
    ...(args.onTextChunk ? { stream: true } : {}),
  };
  const attempt = ariAttemptController(args.signal);
  let payload: OpenAIResponse;
  try {
    const response = await awaitWithPulse(
      postResponses(deps, body, attempt.signal),
      args.onStreamPulse,
    );
    payload = args.onTextChunk
      ? await readStream(response, args.onTextChunk, args.onStreamPulse)
      : await awaitWithPulse(
        response.json() as Promise<OpenAIResponse>,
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
  const usage = usageOf(args.model, payload);
  rejectUnfinished(payload, usage);
  const { text, toolCalls } = readOutput(payload, usage);
  const truncated = payload.status === "incomplete" &&
    payload.incomplete_details?.reason === "max_output_tokens";
  if (truncated && toolCalls.length > 0) {
    throw ariProviderError(
      "openai",
      "malformed",
      "OpenAI's tool call was cut off at the output cap",
      { usage },
    );
  }
  if (!text && toolCalls.length === 0) {
    throw ariProviderError(
      "openai",
      "empty",
      "OpenAI returned no usable content",
      {
        detail: `status=${payload.status ?? "unknown"}`,
        usage,
      },
    );
  }
  return {
    textResponse: text,
    toolCalls,
    toolCall: toolCalls.at(-1),
    usage,
    finishReason: truncated ? "MAX_TOKENS" : "STOP",
    attemptCount: 1,
    provider: "openai",
    model: payload.model ?? args.model,
  };
}

export async function callOpenAIStructured(
  deps: AriOpenAIDeps,
  args: {
    model: string;
    systemPrompt: string;
    contents: GeminiContentMessage[];
    responseSchema: Readonly<Record<string, unknown>>;
    signal?: AbortSignal;
    maxOutputTokens?: number;
  },
): Promise<{ value: unknown; usage: GeminiUsage }> {
  const response = await postResponses(deps, {
    model: args.model,
    instructions: args.systemPrompt,
    input: toOpenAIInputFromContents(args.contents),
    store: false,
    max_output_tokens: ariProviderMaxOutputTokens(args.maxOutputTokens ?? 256),
    reasoning: { effort: "low" },
    text: {
      format: {
        type: "json_schema",
        name: "ari_structured",
        schema: toProviderJsonSchema(args.responseSchema, {
          closeObjects: false,
        }),
        strict: false,
      },
    },
  }, args.signal);
  const payload = await response.json() as OpenAIResponse;
  const usage = usageOf(args.model, payload);
  rejectUnfinished(payload, usage);
  const { text } = readOutput(payload, usage);
  if (!text) {
    throw ariProviderError("openai", "empty", "OpenAI returned no JSON", {
      usage,
    });
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw ariProviderError(
      "openai",
      "malformed",
      "OpenAI returned invalid JSON",
      { usage },
    );
  }
  return { value, usage };
}
