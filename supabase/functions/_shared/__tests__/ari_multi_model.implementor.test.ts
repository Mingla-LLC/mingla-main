// MINGLA-INVARIANT: I-ARI-MODEL-CHAIN-ENDS-ON-GEMINI | issue #4599 | Every routed Ari model chain names only models on the closed list and ends on the pinned Gemini model; a job with no chain makes today's Gemini call, a failed or unfit provider hands off to the next model, and the turn deadline never fails over.

import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  callGemini,
  callGeminiStructured,
  takeAriSpentUsage,
} from "../agentGemini.ts";
import { markAriSignalDeadline } from "../ariModelDeadline.ts";
import type { GeminiContentMessage } from "../agentGemini.ts";
import { aiCallCostMicros, aiModelSpec } from "../aiModels.ts";
import { callAnthropicAri } from "../ariAnthropic.ts";
import {
  ariGeminiRouteOptions,
  ariRoutingConfig,
} from "../ariDifficultyRouting.ts";
import {
  ARI_GEMINI_DEFAULT_TARGET,
  ariClaimCheckChain,
  ariModelChain,
  ariModelRoutingWithinBudget,
  parseAriModelRouting,
} from "../ariModelRouting.ts";
import { setAriProviderCredentialsForTest } from "../ariProviderCommon.ts";
import {
  NEUTRAL_CONTINUE_TEXT,
  toNeutralTranscript,
  toProviderJsonSchema,
} from "../ariProviderTranscript.ts";
import { AriTurnMeter } from "../ariTurnMeter.ts";
import {
  currentAriAnswerModel,
  noteAriAnswerModel,
  runWithAriRequest,
} from "../agentReliabilityHttp.ts";
import { BEDROCK_CHAT_COMPLETIONS_URL } from "../ariAmazon.ts";
import { GEMINI_MODEL_ID } from "../geminiModel.ts";

const OPENAI = { provider: "openai" as const, model: "gpt-6.2-sol" };
const CLAUDE = { provider: "anthropic" as const, model: "claude-opus-5-5" };
const ERGO = { provider: "amazon" as const, model: "ergo-1.0" };

const TOOLS = [{
  name: "list_events",
  description: "List the brand's events.",
  parameters: {
    type: "OBJECT",
    properties: { limit: { type: "INTEGER", minimum: 1, maximum: 50 } },
  },
}];

const USER_ONLY: GeminiContentMessage[] = [{
  role: "user",
  parts: [{ text: "What's my next event?" }],
}];

// ── fetch stub ──────────────────────────────────────────────────────────────

interface Seen {
  url: string;
  body: Record<string, unknown>;
  headers: Headers;
}

function urlOf(input: RequestInfo | URL): string {
  return input instanceof Request ? input.url : String(input);
}

async function withFetch(
  handler: (url: string, body: Record<string, unknown>) => Response,
  run: (seen: Seen[]) => Promise<void>,
): Promise<void> {
  const original = globalThis.fetch;
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    const raw = init?.body ??
      (input instanceof Request ? await input.text() : "");
    const body = typeof raw === "string" && raw ? JSON.parse(raw) : {};
    seen.push({ url, body, headers: new Headers(init?.headers) });
    if (init?.signal?.aborted) throw init.signal.reason;
    return handler(url, body);
  }) as typeof fetch;
  Deno.env.set("GEMINI_API_KEY_ARI", "test-gemini-key");
  try {
    await run(seen);
  } finally {
    globalThis.fetch = original;
    setAriProviderCredentialsForTest(null);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const geminiOk = () =>
  json({
    candidates: [{
      content: { parts: [{ text: "From Gemini." }] },
      finishReason: "STOP",
    }],
    usageMetadata: {
      promptTokenCount: 10,
      candidatesTokenCount: 4,
      totalTokenCount: 14,
    },
  });

function openAIText(text: string): Response {
  return json({
    model: "gpt-6.2-sol",
    status: "completed",
    output: [
      { type: "reasoning" },
      { type: "message", content: [{ type: "output_text", text }] },
    ],
    usage: {
      input_tokens: 1_000,
      input_tokens_details: { cached_tokens: 400 },
      output_tokens: 300,
      output_tokens_details: { reasoning_tokens: 200 },
      total_tokens: 1_300,
    },
  });
}

// ── routing config ─────────────────────────────────────────────────────────

Deno.test("multi-model: no models key keeps every job on today's Gemini call", () => {
  assertEquals(parseAriModelRouting(undefined), null);
  assertEquals(parseAriModelRouting({}), null);
  const config = ariRoutingConfig({ daily_budget_micros: 5 });
  assertEquals(config.models, null);
  // Byte-identical options: no modelChain key at all.
  assertEquals(ariGeminiRouteOptions("deep", config), {
    thinkingLevel: "medium",
    maxOutputTokens: 3_000,
  });
  assertEquals(ariModelChain("intent", config.models), undefined);
  assertEquals(ariClaimCheckChain(config.models, "gemini"), undefined);
});

Deno.test("multi-model: unknown models are dropped and every chain ends on Gemini", () => {
  const routing = parseAriModelRouting({
    answer_deep: [
      "anthropic:claude-opus-5-5",
      "openai:gpt-9-imaginary",
      "evil:anything",
      "anthropic:claude-opus-5-5",
      "openai:gpt-6.2-sol",
      "openai:gpt-6.2-astra",
      "openai:gpt-6-luna",
    ],
    intent: ["gemini:not-a-pinned-model"],
  });
  assert(routing);
  // Duplicates and unknowns dropped, capped at three, Gemini appended.
  assertEquals(ariModelChain("answer_deep", routing), [
    CLAUDE,
    OPENAI,
    { provider: "openai", model: "gpt-6.2-astra" },
    ARI_GEMINI_DEFAULT_TARGET,
  ]);
  // A job whose only entries were invalid is not routed.
  assertEquals(ariModelChain("intent", routing), undefined);
  // A chain that is just the pinned Gemini model is the default path.
  assertEquals(
    ariModelChain(
      "answer_quick",
      parseAriModelRouting({ answer_quick: [`gemini:${GEMINI_MODEL_ID}`] }),
    ),
    undefined,
  );
});

Deno.test("multi-model: guest drafts use the writer chain; tiers use their own", () => {
  const config = ariRoutingConfig({
    models: {
      answer_considered: ["openai:gpt-6.2-sol"],
      guest_draft: ["anthropic:claude-opus-5-5"],
    },
  });
  assertEquals(
    ariGeminiRouteOptions("considered", config, ["guest_draft"]).modelChain,
    [CLAUDE, ARI_GEMINI_DEFAULT_TARGET],
  );
  assertEquals(
    ariGeminiRouteOptions("considered", config, ["money_math"]).modelChain,
    [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
  );
  assertEquals(ariGeminiRouteOptions("quick", config).modelChain, undefined);
});

Deno.test("multi-model: cross_check drops the writer's provider and keeps Gemini last", () => {
  const routing = parseAriModelRouting({
    claim_check: ["anthropic:claude-sonnet-5-5", "openai:gpt-6.2-sol"],
    cross_check: true,
  });
  const sonnet = { provider: "anthropic", model: "claude-sonnet-5-5" };
  const all = () => true;
  // Claude answered → OpenAI checks, then Gemini.
  assertEquals(ariClaimCheckChain(routing, "anthropic", all), [
    OPENAI,
    ARI_GEMINI_DEFAULT_TARGET,
  ]);
  // OpenAI answered → Claude checks, then Gemini; never OpenAI itself.
  assertEquals(ariClaimCheckChain(routing, "openai", all), [
    sonnet,
    ARI_GEMINI_DEFAULT_TARGET,
  ]);
  // OpenAI answered and Claude has no key → Gemini checks, not OpenAI.
  assertEquals(
    ariClaimCheckChain(
      routing,
      "openai",
      (target) => target.provider !== "anthropic",
    ),
    undefined,
  );
  // Gemini answered → the first configured model, then Gemini (#4599 W2:
  // the claim check is a two-slot plan, never three models).
  assertEquals(ariClaimCheckChain(routing, "gemini", all), [
    sonnet,
    ARI_GEMINI_DEFAULT_TARGET,
  ]);
  // cross_check alone: OpenAI answered, Gemini (another family) checks.
  assertEquals(
    ariClaimCheckChain(parseAriModelRouting({ cross_check: true }), "openai"),
    undefined,
  );
  // Gemini configured first still runs last, with or without cross_check.
  const geminiFirst = parseAriModelRouting({
    claim_check: [`gemini:${GEMINI_MODEL_ID}`, "openai:gpt-6.2-sol"],
    answer_quick: [`gemini:${GEMINI_MODEL_ID}`, "openai:gpt-6.2-sol"],
    cross_check: true,
  });
  assertEquals(ariClaimCheckChain(geminiFirst, "anthropic", all), [
    OPENAI,
    ARI_GEMINI_DEFAULT_TARGET,
  ]);
  assertEquals(ariModelChain("answer_quick", geminiFirst), [
    OPENAI,
    ARI_GEMINI_DEFAULT_TARGET,
  ]);
});

// ── transcript ─────────────────────────────────────────────────────────────

Deno.test("multi-model: calls pair with results; anything unpaired becomes words", () => {
  const turns = toNeutralTranscript([
    // Orphan result at the head of a slid window.
    {
      role: "user",
      parts: [{ functionResponse: { name: "old", response: { a: 1 } } }],
    },
    { role: "user", parts: [{ text: "Show events" }] },
    {
      role: "model",
      parts: [
        {
          functionCall: { name: "list_events", args: { limit: 2 } },
          thoughtSignature: "sig",
        },
        { functionCall: { name: "never_answered", args: {} } },
      ],
    },
    // agent-chat appends each observation as its own user turn.
    {
      role: "user",
      parts: [{
        functionResponse: { name: "list_events", response: { events: [] } },
      }],
    },
    { role: "model", parts: [{ text: "You have none." }] },
  ], "call_");
  assertEquals(turns.map((turn) => turn.role), [
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
  ]);
  assertEquals(turns[0].parts[0].kind, "text"); // the orphan, in words
  assertEquals(turns[1].parts[0], {
    kind: "call",
    // The orphan and "Show events" merge into one user turn, so the model
    // turn is index 1.
    id: "call_1_0",
    name: "list_events",
    args: { limit: 2 },
  });
  assertEquals(turns[1].parts[1].kind, "text"); // unanswered call, in words
  assertEquals(turns[2].parts[0], {
    kind: "result",
    id: "call_1_0",
    name: "list_events",
    response: { events: [] },
  });
  // Ends on a user turn: current Claude models reject a trailing assistant turn.
  assertEquals(turns.at(-1)?.parts, [{
    kind: "text",
    text: NEUTRAL_CONTINUE_TEXT,
  }]);
});

Deno.test("multi-model: Gemini schemas become standard JSON Schema", () => {
  assertEquals(
    toProviderJsonSchema({
      type: "OBJECT",
      propertyOrdering: ["a"],
      properties: {
        a: { type: "STRING", nullable: true, enum: ["x"], maxLength: 4 },
        b: { type: "ARRAY", items: { type: "OBJECT" }, maxItems: "3" },
      },
      required: ["a"],
    }, { closeObjects: true }),
    {
      type: "object",
      properties: {
        a: { type: ["string", "null"], enum: ["x", null] },
        b: {
          type: "array",
          items: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
        },
      },
      required: ["a"],
      additionalProperties: false,
    },
  );
});

// ── cost ───────────────────────────────────────────────────────────────────

Deno.test("multi-model: cost prices cached, written and output tokens separately", () => {
  const opus = aiModelSpec("anthropic", "claude-opus-5-5")!;
  // 1,000 plain × 4 + 2,000 cached × 0.2 + 500 written × 5 + 100 out × 20
  assertEquals(
    aiCallCostMicros(opus, {
      inputTokens: 3_500,
      cachedInputTokens: 2_000,
      cacheWriteTokens: 500,
      outputTokens: 100,
    }),
    4_000 + 400 + 2_500 + 2_000,
  );
  assertEquals(aiModelSpec("openai", "gpt-unknown"), null);
});

Deno.test("multi-model: the turn meter adds exact provider cost to Gemini's", () => {
  const meter = new AriTurnMeter({ now: () => 0 });
  meter.addModelUsage({
    prompt_tokens: 1_000,
    completion_tokens: 100,
    total_tokens: 1_100,
  });
  const geminiOnly = meter.snapshot({ attemptStatus: "completed" });
  meter.addModelUsage({
    prompt_tokens: 5_000,
    completion_tokens: 10,
    total_tokens: 5_010,
    provider: "openai",
    model: "gpt-6.2-sol",
    cost_micros: 777,
  });
  const mixed = meter.snapshot({ attemptStatus: "completed" });
  assertEquals(
    mixed.estimated_cost_micros,
    geminiOnly.estimated_cost_micros + 777,
  );
  assertEquals(mixed.input_tokens, 6_000);
  assert(mixed.pricing_version.includes("+ai-models-"));
  assert(!geminiOnly.pricing_version.includes("+"));
});

// ── router ─────────────────────────────────────────────────────────────────

Deno.test("multi-model: OpenAI answers its job through the Responses API", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  await withFetch(() => openAIText("From OpenAI."), async (seen) => {
    const result = await callGemini({
      systemPrompt: "You are Ari.",
      contents: USER_ONLY,
      tools: TOOLS,
      modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
      thinkingLevel: "low",
    });
    assertEquals(result.textResponse, "From OpenAI.");
    assertEquals(result.provider, "openai");
    assertEquals(seen.length, 1);
    assertEquals(seen[0].url, "https://api.openai.com/v1/responses");
    assertEquals(seen[0].headers.get("authorization"), "Bearer test-openai");
    const body = seen[0].body;
    assertEquals(body.model, "gpt-6.2-sol");
    assertEquals(body.store, false);
    assertEquals(body.instructions, "You are Ari.");
    assertEquals(body.tool_choice, "auto");
    assertEquals(body.reasoning, { effort: "medium" });
    assertEquals(
      (body.tools as Array<{ parameters: unknown }>)[0].parameters,
      { type: "object", properties: { limit: { type: "integer" } } },
    );
    // 600 plain × 2 + 400 cached × 0.1 + 300 out × 10
    assertEquals(result.usage.cost_micros, 1_200 + 40 + 3_000);
    assertEquals(result.usage.thinking_tokens, 200);
  });
});

Deno.test("multi-model: a failing provider hands over to Gemini", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  await withFetch(
    (url) =>
      url.includes("openai")
        ? json({ error: { code: "server_error" } }, 500)
        : geminiOk(),
    async (seen) => {
      const result = await callGemini({
        systemPrompt: "s",
        contents: USER_ONLY,
        tools: TOOLS,
        modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
      });
      assertEquals(result.textResponse, "From Gemini.");
      assertEquals(result.provider, undefined);
      assertEquals(seen.map((call) => new URL(call.url).host), [
        "api.openai.com",
        "generativelanguage.googleapis.com",
      ]);
    },
  );
});

Deno.test("multi-model: an unconfigured or unfit provider is skipped, never called", async () => {
  // No Claude key exists until Seth approves the secret: skipped.
  setAriProviderCredentialsForTest({ openai: null });
  await withFetch(() => geminiOk(), async (seen) => {
    await callGemini({
      systemPrompt: "s",
      contents: USER_ONLY,
      tools: TOOLS,
      modelChain: [CLAUDE, OPENAI, ARI_GEMINI_DEFAULT_TARGET],
    });
    assertEquals(seen.length, 1);
    assert(seen[0].url.includes("generativelanguage"));
  });
  // A forced tool call never goes to Claude, which rejects forced tool choice.
  setAriProviderCredentialsForTest({ anthropic: "test-claude" });
  await withFetch(() => geminiOk(), async (seen) => {
    await callGemini({
      systemPrompt: "s",
      contents: USER_ONLY,
      tools: TOOLS,
      allowedFunctionNames: ["list_events"],
      modelChain: [CLAUDE, ARI_GEMINI_DEFAULT_TARGET],
    });
    assertEquals(seen.length, 1);
    assert(seen[0].url.includes("generativelanguage"));
  });
  // An attachment type OpenAI cannot read stays on Gemini.
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  await withFetch(() => geminiOk(), async (seen) => {
    await callGemini({
      systemPrompt: "s",
      contents: [{
        role: "user",
        parts: [{ text: "listen" }, {
          inlineData: { mimeType: "audio/mpeg", data: "AAAA" },
        }],
      }],
      tools: TOOLS,
      modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
    });
    assertEquals(seen.length, 1);
    assert(seen[0].url.includes("generativelanguage"));
  });
});

Deno.test("multi-model: the turn's own deadline is not failed over", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  await withFetch(() => openAIText("late"), async (seen) => {
    const signal = AbortSignal.abort(
      new DOMException("Ari model deadline", "TimeoutError"),
    );
    const error = await assertRejects(() =>
      callGemini({
        systemPrompt: "s",
        contents: USER_ONLY,
        tools: TOOLS,
        signal,
        modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
      })
    );
    // meteredAnswerCall's quick-tier retry keys on exactly this error.
    assert(error instanceof DOMException && error.name === "TimeoutError");
    assert(seen.every((call) => !call.url.includes("generativelanguage")));
  });
});

Deno.test("multi-model: streamed words from a failed provider are discarded", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  const sse =
    'data: {"type":"response.output_text.delta","delta":"Half an ans"}\n\n' +
    'data: {"type":"response.failed","response":{"status":"failed","error":{"code":"server_error"}}}\n\n';
  await withFetch(
    (url) =>
      url.includes("openai")
        ? new Response(sse, {
          headers: { "content-type": "text/event-stream" },
        })
        : new Response(
          'data: {"candidates":[{"content":{"parts":[{"text":"Whole answer."}]},"finishReason":"STOP"}]}\n\n',
          { headers: { "content-type": "text/event-stream" } },
        ),
    async () => {
      const chunks: string[] = [];
      let retries = 0;
      const result = await callGemini({
        systemPrompt: "s",
        contents: USER_ONLY,
        tools: TOOLS,
        modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
        onTextChunk: (chunk) => {
          chunks.push(chunk);
        },
        onStreamRetry: () => {
          retries++;
        },
      });
      assertEquals(chunks, ["Half an ans", "Whole answer."]);
      assertEquals(retries, 1);
      assertEquals(result.textResponse, "Whole answer.");
    },
  );
});

Deno.test("multi-model: structured checks route and fall back too", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  await withFetch(() => openAIText('{"claims":[]}'), async (seen) => {
    const result = await callGeminiStructured({
      systemPrompt: "check",
      contents: USER_ONLY,
      responseSchema: {
        type: "OBJECT",
        properties: { claims: { type: "ARRAY", items: { type: "STRING" } } },
      },
      modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
    });
    assertEquals(result.value, { claims: [] });
    assertEquals(result.usage.provider, "openai");
    const format = (seen[0].body.text as { format: { type: string } }).format;
    assertEquals(format.type, "json_schema");
  });
});

// ── Claude adapter ─────────────────────────────────────────────────────────

Deno.test("multi-model: the Claude request follows the current Opus rules", async () => {
  const seen: Seen[] = [];
  const stub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    await Promise.resolve();
    seen.push({
      url: urlOf(input),
      body: JSON.parse(String(init?.body ?? "{}")),
      headers: new Headers(init?.headers),
    });
    return json({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      content: [
        { type: "thinking", thinking: "", signature: "x" },
        {
          type: "tool_use",
          id: "toolu_1",
          name: "list_events",
          input: { limit: 3 },
        },
      ],
      stop_reason: "tool_use",
      stop_details: null,
      usage: {
        input_tokens: 100,
        output_tokens: 50,
        cache_read_input_tokens: 1_000,
        cache_creation_input_tokens: 0,
        output_tokens_details: { thinking_tokens: 30 },
      },
    });
  }) as typeof fetch;
  const result = await callAnthropicAri({ apiKey: "k", fetch: stub }, {
    model: "claude-opus-5-5",
    systemPrompt: "You are Ari.",
    contents: USER_ONLY,
    tools: TOOLS,
    thinkingLevel: "medium",
    maxOutputTokens: 3_000,
  });
  assertEquals(result.toolCall, { name: "list_events", args: { limit: 3 } });
  assertEquals(result.provider, "anthropic");
  const body = seen[0].body;
  assert(
    seen[0].url.endsWith("/v1/messages?beta=true") ||
      seen[0].url.endsWith("/v1/messages"),
  );
  assertEquals(body.model, "claude-opus-5-5");
  assertEquals("temperature" in body, false);
  assertEquals("thinking" in body, false);
  assertEquals(body.output_config, { effort: "high" });
  assertEquals(body.tool_choice, { type: "auto" });
  assertEquals(body.fallbacks, "default");
  assert(
    (seen[0].headers.get("anthropic-beta") ?? "").includes(
      "server-side-fallback-2026-07-01",
    ),
  );
  assertEquals(body.max_tokens, 3_000 + 8_000);
  // 100 plain × 4 + 1,000 cached × 0.2 + 50 out × 20
  assertEquals(result.usage.cost_micros, 400 + 200 + 1_000);
  assertEquals(result.usage.thinking_tokens, 30);
});

Deno.test("multi-model: a Claude refusal is a failover, not an answer", async () => {
  const stub = (() =>
    Promise.resolve(json({
      id: "msg_2",
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      content: [{ type: "text", text: "" }],
      stop_reason: "refusal",
      stop_details: { type: "refusal", category: null, explanation: null },
      usage: { input_tokens: 1, output_tokens: 0 },
    }))) as typeof fetch;
  const error = await assertRejects(() =>
    callAnthropicAri({ apiKey: "k", fetch: stub }, {
      model: "claude-haiku-5-5",
      systemPrompt: "s",
      contents: USER_ONLY,
      tools: [],
    })
  );
  assertEquals((error as { kind?: string }).kind, "refusal");
});

// ── Amazon Ergo ────────────────────────────────────────────────────────────

function ergoReply(
  message: Record<string, unknown>,
  finish = "stop",
): Response {
  return json({
    choices: [{ finish_reason: finish, message }],
    usage: {
      prompt_tokens: 1_000,
      prompt_tokens_details: { cached_tokens: 400 },
      completion_tokens: 300,
      completion_tokens_details: { reasoning_tokens: 200 },
      total_tokens: 1_300,
    },
  });
}

Deno.test("multi-model: Amazon Ergo answers through Bedrock's Chat Completions", async () => {
  setAriProviderCredentialsForTest({ amazon: "test-bedrock" });
  const chunks: string[] = [];
  await withFetch(
    () => ergoReply({ content: "From Ergo." }),
    async (seen) => {
      const result = await callGemini({
        systemPrompt: "You are Ari.",
        contents: [
          { role: "user", parts: [{ text: "List my events" }] },
          {
            role: "model",
            parts: [{
              functionCall: { name: "list_events", args: { limit: 2 } },
            }],
          },
          {
            role: "user",
            parts: [{
              functionResponse: {
                name: "list_events",
                response: { events: [] },
              },
            }],
          },
        ],
        tools: TOOLS,
        modelChain: [ERGO, ARI_GEMINI_DEFAULT_TARGET],
        thinkingLevel: "medium",
        onTextChunk: (chunk) => {
          chunks.push(chunk);
        },
      });
      assertEquals(result.textResponse, "From Ergo.");
      assertEquals(result.provider, "amazon");
      assertEquals(result.model, "ergo-1.0");
      assertEquals(chunks, ["From Ergo."]);
      assertEquals(seen.length, 1);
      assertEquals(seen[0].url, BEDROCK_CHAT_COMPLETIONS_URL);
      assertEquals(seen[0].headers.get("authorization"), "Bearer test-bedrock");
      const body = seen[0].body;
      // The US profile keeps host data on US Regions.
      assertEquals(body.model, "us.amazon.ergo-1.0");
      assertEquals(body.reasoning_effort, "high");
      assertEquals(body.tool_choice, "auto");
      const messages = body.messages as Array<Record<string, unknown>>;
      assertEquals(messages.map((m) => m.role), [
        "system",
        "user",
        "assistant",
        "tool",
      ]);
      const call =
        (messages[2].tool_calls as Array<Record<string, unknown>>)[0];
      assertEquals(messages[3].tool_call_id, call.id);
      assertEquals(
        (call.function as { arguments: string }).arguments,
        JSON.stringify({ limit: 2 }),
      );
      // 600 plain × 1.1 + 400 cached × 0.033 + 300 out × 3.3, rounded up
      assertEquals(result.usage.cost_micros, Math.ceil(660 + 13.2 + 990));
    },
  );
});

Deno.test("multi-model: Ergo is skipped for images and forced tools, and off without a key", async () => {
  // No Bedrock key until Seth approves the secret.
  await withFetch(() => geminiOk(), async (seen) => {
    await callGemini({
      systemPrompt: "s",
      contents: USER_ONLY,
      tools: TOOLS,
      modelChain: [ERGO, ARI_GEMINI_DEFAULT_TARGET],
    });
    assertEquals(seen.length, 1);
    assert(seen[0].url.includes("generativelanguage"));
  });
  setAriProviderCredentialsForTest({ amazon: "test-bedrock" });
  await withFetch(() => geminiOk(), async (seen) => {
    await callGemini({
      systemPrompt: "s",
      contents: [{
        role: "user",
        parts: [{ text: "look" }, {
          inlineData: { mimeType: "image/png", data: "AAAA" },
        }],
      }],
      tools: TOOLS,
      modelChain: [ERGO, ARI_GEMINI_DEFAULT_TARGET],
    });
    assertEquals(seen.length, 1);
    assert(seen[0].url.includes("generativelanguage"));
  });
  setAriProviderCredentialsForTest({ amazon: "test-bedrock" });
  await withFetch(() => geminiOk(), async (seen) => {
    await callGemini({
      systemPrompt: "s",
      contents: USER_ONLY,
      tools: TOOLS,
      allowedFunctionNames: ["list_events"],
      modelChain: [ERGO, ARI_GEMINI_DEFAULT_TARGET],
    });
    assertEquals(seen.length, 1);
    assert(seen[0].url.includes("generativelanguage"));
  });
});

Deno.test("multi-model: an Ergo refusal fails over and streams nothing", async () => {
  setAriProviderCredentialsForTest({ amazon: "test-bedrock" });
  const chunks: string[] = [];
  await withFetch(
    (url) =>
      url.includes("bedrock")
        ? ergoReply({ content: "No." }, "content_filter")
        : geminiOk(),
    async () => {
      const result = await callGemini({
        systemPrompt: "s",
        contents: USER_ONLY,
        tools: TOOLS,
        modelChain: [ERGO, ARI_GEMINI_DEFAULT_TARGET],
        onTextChunk: (chunk) => {
          chunks.push(chunk);
        },
      });
      assertEquals(result.textResponse, "From Gemini.");
      assertEquals(chunks.includes("No."), false);
    },
  );
});

Deno.test("multi-model: Ergo's structured check reads JSON", async () => {
  setAriProviderCredentialsForTest({ amazon: "test-bedrock" });
  await withFetch(
    () => ergoReply({ content: '{"ok":true}' }),
    async (seen) => {
      const result = await callGeminiStructured({
        systemPrompt: "Check the reply.",
        contents: USER_ONLY,
        responseSchema: {
          type: "OBJECT",
          properties: { ok: { type: "BOOLEAN" } },
        },
        modelChain: [ERGO, ARI_GEMINI_DEFAULT_TARGET],
      });
      assertEquals(result.value, { ok: true });
      assertEquals(result.usage.provider, "amazon");
      const format = seen[0].body.response_format as {
        type: string;
        json_schema: { schema: unknown };
      };
      assertEquals(format.type, "json_schema");
      assertEquals(format.json_schema.schema, {
        type: "object",
        properties: { ok: { type: "boolean" } },
      });
    },
  );
});

// ── message stamps ─────────────────────────────────────────────────────────

Deno.test("multi-model: each request stamps the model that wrote its answer", async () => {
  // Outside a request there is nothing to stamp and nothing throws.
  noteAriAnswerModel("ergo-1.0");
  assertEquals(currentAriAnswerModel(), null);
  await runWithAriRequest({}, async () => {
    assertEquals(currentAriAnswerModel(), null);
    noteAriAnswerModel("gpt-6.2-sol");
    await Promise.resolve();
    assertEquals(currentAriAnswerModel(), "gpt-6.2-sol");
    // A later Gemini answer goes back to the default stamp.
    noteAriAnswerModel(null);
    assertEquals(currentAriAnswerModel(), null);
  });
  // Concurrent requests never share a stamp.
  await Promise.all([
    runWithAriRequest({}, async () => {
      noteAriAnswerModel("claude-opus-5-5");
      await new Promise((resolve) => setTimeout(resolve, 5));
      assertEquals(currentAriAnswerModel(), "claude-opus-5-5");
    }),
    runWithAriRequest({}, async () => {
      noteAriAnswerModel("ergo-1.0");
      await new Promise((resolve) => setTimeout(resolve, 1));
      assertEquals(currentAriAnswerModel(), "ergo-1.0");
    }),
  ]);
});

// ── review fixes: Stop, deadlines, pinned fallback, billed failures ────────

function openAIStream(events: Array<Record<string, unknown>>): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("");
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

const geminiJson = () =>
  json({
    candidates: [{
      content: { parts: [{ text: "{}" }] },
      finishReason: "STOP",
    }],
    usageMetadata: {
      promptTokenCount: 10,
      candidatesTokenCount: 2,
      totalTokenCount: 12,
    },
  });

/** A provider response that never arrives; it rejects when aborted. */
function hangs(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise((_, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

Deno.test("multi-model: a failing text callback (Stop) ends the call with no failover", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  const stop = new Error("ari_stream_stopped");
  await withFetch(
    (url) =>
      url.includes("openai")
        ? openAIStream([
          { type: "response.output_text.delta", delta: "Hel" },
          { type: "response.output_text.delta", delta: "lo" },
          {
            type: "response.completed",
            response: { status: "completed", output: [] },
          },
        ])
        : geminiOk(),
    async (seen) => {
      const delivered: string[] = [];
      const error = await assertRejects(() =>
        callGemini({
          systemPrompt: "s",
          contents: USER_ONLY,
          tools: TOOLS,
          modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
          onTextChunk: (chunk) => {
            delivered.push(chunk);
            throw stop;
          },
        })
      );
      assertEquals(error, stop);
      // The stream stopped at the first failing chunk; nothing else landed.
      assertEquals(delivered, ["Hel"]);
      // Gemini was never asked: Stop is not a reason to fail over.
      assertEquals(seen.length, 1);
    },
  );
});

Deno.test("multi-model: a failing pulse (Stop) aborts the waiting request at once", async () => {
  setAriProviderCredentialsForTest({ amazon: "test-bedrock" });
  const stop = new Error("ari_stream_stopped");
  let aborted = false;
  const original = globalThis.fetch;
  globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    init?.signal?.addEventListener("abort", () => {
      aborted = true;
    });
    return hangs(init?.signal);
  }) as typeof fetch;
  try {
    const started = Date.now();
    const error = await assertRejects(() =>
      callGemini({
        systemPrompt: "s",
        contents: USER_ONLY,
        tools: TOOLS,
        modelChain: [ERGO, ARI_GEMINI_DEFAULT_TARGET],
        onStreamPulse: () => {
          throw stop;
        },
      })
    );
    assertEquals(error, stop);
    assert(aborted, "the provider request was aborted");
    assert(Date.now() - started < 2_000, "stopped within the pulse interval");
  } finally {
    globalThis.fetch = original;
    setAriProviderCredentialsForTest(null);
  }
});

Deno.test("multi-model: a stalled provider fails over inside a short job deadline", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  const original = globalThis.fetch;
  const hosts: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    hosts.push(new URL(url).host);
    return url.includes("openai")
      ? hangs(init?.signal)
      : Promise.resolve(geminiJson());
  }) as typeof fetch;
  Deno.env.set("GEMINI_API_KEY_ARI", "test-gemini-key");
  try {
    // A 2.6-second job (a claim check is about 4): OpenAI gets half, Gemini
    // answers inside the job's own deadline.
    const job = new AbortController();
    const timer = setTimeout(() => job.abort(new Error("job deadline")), 2_600);
    markAriSignalDeadline(job.signal, Date.now() + 2_600);
    try {
      const started = Date.now();
      const result = await callGeminiStructured({
        systemPrompt: "s",
        contents: USER_ONLY,
        responseSchema: { type: "OBJECT", properties: {} },
        signal: job.signal,
        modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
      });
      assert(Date.now() - started < 2_600);
      assertEquals(result.usage.provider, undefined);
      assertEquals(hosts, [
        "api.openai.com",
        "generativelanguage.googleapis.com",
      ]);
    } finally {
      clearTimeout(timer);
    }
    // Too little time to share: the provider is skipped, Gemini answers.
    hosts.length = 0;
    const short = new AbortController();
    markAriSignalDeadline(short.signal, Date.now() + 1_500);
    await callGeminiStructured({
      systemPrompt: "s",
      contents: USER_ONLY,
      responseSchema: { type: "OBJECT", properties: {} },
      signal: short.signal,
      modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
    });
    assertEquals(hosts, ["generativelanguage.googleapis.com"]);
  } finally {
    globalThis.fetch = original;
    setAriProviderCredentialsForTest(null);
  }
});

Deno.test("multi-model: the pinned Gemini fallback never inherits a configured deep model", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  await withFetch(
    (url) =>
      url.includes("openai")
        ? json({ error: { code: "server_error" } }, 500)
        : url.includes("gemini-deep-test")
        ? json({ error: { message: "model not found" } }, 404)
        : geminiOk(),
    async (seen) => {
      const result = await callGemini({
        systemPrompt: "s",
        contents: USER_ONLY,
        tools: TOOLS,
        runtimeModelId: "gemini-deep-test",
        modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
      });
      assertEquals(result.textResponse, "From Gemini.");
      const urls = seen.map((call) => call.url);
      assert(urls[0].includes("openai"));
      assert(urls.some((url) => url.includes("gemini-deep-test")));
      assert(urls.at(-1)!.includes(GEMINI_MODEL_ID));
    },
  );
});

Deno.test("multi-model: a rejected response is still charged after failover", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  const capped = () =>
    json({
      model: "gpt-6.2-sol",
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [{
        type: "function_call",
        name: "list_events",
        arguments: "{}",
      }],
      usage: { input_tokens: 1_000, output_tokens: 300, total_tokens: 1_300 },
    });
  await withFetch(
    (url) => url.includes("openai") ? capped() : geminiOk(),
    async () => {
      const result = await callGemini({
        systemPrompt: "s",
        contents: USER_ONLY,
        tools: TOOLS,
        modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
      });
      assertEquals(result.textResponse, "From Gemini.");
      const failed = result.usage.failed_attempts ?? [];
      assertEquals(failed.length, 1);
      assertEquals(failed[0].provider, "openai");
      // 1,000 in × 2 + 300 out × 10
      assertEquals(failed[0].cost_micros, 2_000 + 3_000);
      const meter = new AriTurnMeter({ now: () => 0 });
      meter.addModelUsage(result.usage);
      const snapshot = meter.snapshot({ attemptStatus: "completed" });
      assertEquals(snapshot.input_tokens, 1_010);
      assert(snapshot.estimated_cost_micros >= 5_000);
    },
  );
  // Every model failed: the billed usage rides on the error, read once.
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  await withFetch(
    (url) =>
      url.includes("openai")
        ? capped()
        : json({ error: { message: "bad request" } }, 400),
    async () => {
      const error = await assertRejects(() =>
        callGeminiStructured({
          systemPrompt: "s",
          contents: USER_ONLY,
          responseSchema: { type: "OBJECT", properties: {} },
          modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
        })
      );
      const spent = takeAriSpentUsage(error);
      assertEquals(spent.length, 1);
      assertEquals(spent[0].provider, "openai");
      assertEquals(takeAriSpentUsage(error), []);
    },
  );
});

Deno.test("multi-model: a spent or unknown daily budget keeps every job on Gemini", () => {
  const routing = parseAriModelRouting({
    answer_quick: ["openai:gpt-6.2-sol"],
    guest_draft: ["anthropic:claude-opus-5-5"],
  });
  assertEquals(
    ariModelRoutingWithinBudget(
      routing,
      { available: true, spentMicros: 10 },
      100,
    ),
    routing,
  );
  assertEquals(
    ariModelRoutingWithinBudget(
      routing,
      { available: true, spentMicros: 100 },
      100,
    ),
    null,
  );
  // The spend lookup failed: no paid model on a guess.
  assertEquals(
    ariModelRoutingWithinBudget(
      routing,
      { available: false, spentMicros: 0 },
      100,
    ),
    null,
  );
});

// ── review fixes: filtered OpenAI responses, Stop at Ergo delivery ─────────

Deno.test("multi-model: an OpenAI response the content filter stopped is billed and fails over", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  const usage = {
    input_tokens: 1_000,
    input_tokens_details: { cached_tokens: 400 },
    output_tokens: 300,
    output_tokens_details: { reasoning_tokens: 200 },
    total_tokens: 1_300,
  };
  await withFetch(
    (url) =>
      url.includes("openai")
        ? json({
          model: "gpt-6.2-sol",
          status: "incomplete",
          incomplete_details: { reason: "content_filter" },
          output: [{
            type: "message",
            content: [{ type: "output_text", text: "Partial te" }],
          }],
          usage,
        })
        : geminiOk(),
    async (seen) => {
      const result = await callGemini({
        systemPrompt: "s",
        contents: USER_ONLY,
        tools: TOOLS,
        modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
      });
      // The filtered fragment is never the answer.
      assertEquals(result.textResponse, "From Gemini.");
      assertEquals(seen.length, 2);
      const failed = result.usage.failed_attempts ?? [];
      assertEquals(failed.length, 1);
      assertEquals(failed[0].provider, "openai");
    },
  );
  // Any other incomplete reason is not an answer either; the output cap is.
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  await withFetch(
    (url) =>
      url.includes("openai")
        ? json({
          model: "gpt-6.2-sol",
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          output: [{
            type: "message",
            content: [{ type: "output_text", text: "Capped answer" }],
          }],
          usage,
        })
        : geminiOk(),
    async () => {
      const result = await callGemini({
        systemPrompt: "s",
        contents: USER_ONLY,
        tools: TOOLS,
        modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
      });
      assertEquals(result.textResponse, "Capped answer");
      assertEquals(result.finishReason, "MAX_TOKENS");
    },
  );
});

Deno.test("multi-model: Stop while an Ergo reply is delivered keeps its billed usage and does not fail over", async () => {
  setAriProviderCredentialsForTest({ amazon: "test-bedrock" });
  const stop = new Error("ari_stream_stopped");
  await withFetch(
    (url) =>
      url.includes("bedrock")
        ? ergoReply({ content: "From Ergo." })
        : geminiOk(),
    async (seen) => {
      const error = await assertRejects(() =>
        callGemini({
          systemPrompt: "s",
          contents: USER_ONLY,
          tools: TOOLS,
          modelChain: [ERGO, ARI_GEMINI_DEFAULT_TARGET],
          onTextChunk: () => {
            throw stop;
          },
        })
      );
      // The caller's own error comes back, not the adapter's wrapper.
      assertEquals(error, stop);
      assertEquals(seen.length, 1);
      const spent = takeAriSpentUsage(error);
      assertEquals(spent.length, 1);
      assertEquals(spent[0].provider, "amazon");
    },
  );
});

// ── review fixes: Stop during busy non-text streams, Gemini after Stop,
//    and the writer known before its words are shown ──────────────────────

/** A stream that sends one frame every `everyMs`, as a busy provider does. */
function drip(frames: string[], everyMs: number): Response {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let index = 0;
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      return new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          if (index >= frames.length) controller.close();
          else controller.enqueue(encoder.encode(frames[index++]));
          resolve();
        }, everyMs);
      });
    },
    cancel() {
      if (timer !== undefined) clearTimeout(timer);
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

Deno.test("multi-model: Stop holds while OpenAI streams only tool arguments", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  const stop = new Error("ari_stream_stopped");
  const frames = Array.from({ length: 40 }, () =>
    `data: ${
      JSON.stringify({
        type: "response.function_call_arguments.delta",
        delta: " ",
      })
    }\n\n`);
  await withFetch(
    (url) => url.includes("openai") ? drip(frames, 100) : geminiOk(),
    async (seen) => {
      const started = Date.now();
      let pulses = 0;
      const error = await assertRejects(() =>
        callGemini({
          systemPrompt: "s",
          contents: USER_ONLY,
          tools: TOOLS,
          modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
          onTextChunk: () => {},
          onStreamPulse: () => {
            pulses++;
            throw stop;
          },
        })
      );
      assertEquals(error, stop);
      assertEquals(pulses, 1);
      // Checked within one cadence, long before the 4 s stream would end.
      assert(Date.now() - started < 1_500, "Stop ended the busy stream");
      assertEquals(seen.length, 1);
    },
  );
});

Deno.test("multi-model: Stop holds while Claude streams only tool input", async () => {
  setAriProviderCredentialsForTest({ anthropic: "test-anthropic" });
  const stop = new Error("ari_stream_stopped");
  const frame = (event: string, data: Record<string, unknown>) =>
    `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const frames = [
    frame("message_start", {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: CLAUDE.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    }),
    frame("content_block_start", {
      type: "content_block_start",
      index: 0,
      content_block: {
        type: "tool_use",
        id: "toolu_1",
        name: "list_events",
        input: {},
      },
    }),
    frame("content_block_delta", {
      type: "content_block_delta",
      index: 0,
      delta: { type: "input_json_delta", partial_json: "{" },
    }),
    ...Array.from({ length: 40 }, () =>
      frame("content_block_delta", {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: " " },
      })),
  ];
  await withFetch(
    (url) => url.includes("anthropic") ? drip(frames, 100) : geminiOk(),
    async (seen) => {
      const started = Date.now();
      const error = await assertRejects(() =>
        callGemini({
          systemPrompt: "s",
          contents: USER_ONLY,
          tools: TOOLS,
          modelChain: [CLAUDE, ARI_GEMINI_DEFAULT_TARGET],
          onTextChunk: () => {},
          onStreamPulse: () => {
            throw stop;
          },
        })
      );
      assertEquals(error, stop);
      assert(Date.now() - started < 1_500, "Stop ended the busy stream");
      assertEquals(seen.length, 1);
    },
  );
});

Deno.test("multi-model: after Stop, the Gemini leg neither retries nor falls back to blocking", async () => {
  // OpenAI has no key, so the chain's Gemini leg answers through the router.
  setAriProviderCredentialsForTest(null);
  const stop = new Error("ari_stream_stopped");
  await withFetch(
    () =>
      new Response(
        'data: {"candidates":[{"content":{"parts":[{"text":"Hel"}]}}]}\n\n' +
          'data: {"candidates":[{"content":{"parts":[{"text":"lo"}]},"finishReason":"STOP"}]}\n\n',
        { headers: { "content-type": "text/event-stream" } },
      ),
    async (seen) => {
      const error = await assertRejects(() =>
        callGemini({
          systemPrompt: "s",
          contents: USER_ONLY,
          tools: TOOLS,
          modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
          onTextChunk: () => {
            throw stop;
          },
        })
      );
      assertEquals(error, stop);
      // One streamed request; no blocking fallback request after Stop.
      assertEquals(seen.length, 1);
    },
  );
});

Deno.test("multi-model: the writer is known before its first word, and updated on failover", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  const sse =
    'data: {"type":"response.output_text.delta","delta":"Half an ans"}\n\n' +
    'data: {"type":"response.failed","response":{"status":"failed","error":{"code":"server_error"}}}\n\n';
  await withFetch(
    (url) =>
      url.includes("openai")
        ? new Response(sse, {
          headers: { "content-type": "text/event-stream" },
        })
        : new Response(
          'data: {"candidates":[{"content":{"parts":[{"text":"Whole answer."}]},"finishReason":"STOP"}]}\n\n',
          { headers: { "content-type": "text/event-stream" } },
        ),
    async () => {
      let writer: string | null = null;
      const writersAtChunks: string[] = [];
      await callGemini({
        systemPrompt: "s",
        contents: USER_ONLY,
        tools: TOOLS,
        modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
        onAttemptModel: (target) => {
          writer = `${target.provider}:${target.model}`;
        },
        onTextChunk: () => {
          writersAtChunks.push(writer ?? "unknown");
        },
      });
      assertEquals(writersAtChunks, [
        `openai:${OPENAI.model}`,
        `gemini:${ARI_GEMINI_DEFAULT_TARGET.model}`,
      ]);
    },
  );
  // A Gemini-only call names Gemini too, so an earlier writer never lingers.
  await withFetch(() => geminiOk(), async () => {
    const writers: string[] = [];
    await callGemini({
      systemPrompt: "s",
      contents: USER_ONLY,
      tools: TOOLS,
      onAttemptModel: (target) => writers.push(target.provider),
    });
    assertEquals(writers, ["gemini"]);
  });
});

// ── review fixes: failed structured responses, failover after a used-up
//    same-model retry budget ──────────────────────────────────────────────

Deno.test("multi-model: an OpenAI structured response marked failed is never the answer", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  await withFetch(
    (url) =>
      url.includes("openai")
        ? json({
          model: "gpt-6.2-sol",
          status: "failed",
          error: { code: "server_error" },
          output: [{
            type: "message",
            content: [{ type: "output_text", text: '{"claims":["wrong"]}' }],
          }],
          usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110 },
        })
        : geminiJson(),
    async (seen) => {
      const result = await callGeminiStructured({
        systemPrompt: "check",
        contents: USER_ONLY,
        responseSchema: { type: "OBJECT", properties: {} },
        modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
      });
      assertEquals(result.value, {});
      assertEquals(seen.length, 2);
    },
  );
});

Deno.test("multi-model: Gemini still answers when the same-model retry budget is spent", async () => {
  setAriProviderCredentialsForTest({ openai: "test-openai" });
  await withFetch(
    (url) =>
      url.includes("openai")
        ? json({ error: { code: "server_error" } }, 500)
        : geminiOk(),
    async (seen) => {
      const result = await callGemini({
        systemPrompt: "s",
        contents: USER_ONLY,
        tools: TOOLS,
        modelChain: [OPENAI, ARI_GEMINI_DEFAULT_TARGET],
        // Too little turn left to ask a model again, but Gemini's share of
        // this call was reserved when the attempts were split.
        canRetry: () => false,
      });
      assertEquals(result.textResponse, "From Gemini.");
      assertEquals(seen.length, 2);
    },
  );
});
