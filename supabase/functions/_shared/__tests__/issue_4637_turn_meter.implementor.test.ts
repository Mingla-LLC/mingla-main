// MINGLA-INVARIANT: I-ARI-TURN-METERED | issue #4637 | Every owner turn past the durable claim records the real prompt version, aggregate model usage, cost and phase timings, including terminal failures and deterministic zero-call lanes.

import {
  assert,
  assertEquals,
  assertObjectMatch,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { AriTurnMeter } from "../ariTurnMeter.ts";
import { GEMINI_PRICING_VERSION } from "../geminiModel.ts";
import {
  detectAriQualitySignals,
  recordAriTrainingTurn,
} from "../agentQuality.ts";
import {
  currentAriRuntimeQualitySignals,
  noteAriRuntimeQualitySignal,
  runWithAriRequest,
} from "../agentReliabilityHttp.ts";

Deno.test("turn meter sums every model call and prices thinking as output", () => {
  let now = 1_000;
  const meter = new AriTurnMeter({ startedAtMs: now, now: () => now });
  meter.startPhase("intent");
  now += 120;
  meter.endPhase("intent");
  meter.markModelCallStarted();
  meter.addModelUsage({
    prompt_tokens: 1_000,
    completion_tokens: 200,
    total_tokens: 1_240,
    cached_input_tokens: 300,
    thinking_tokens: 40,
  });
  meter.markModelCallStarted();
  meter.addModelUsage({
    prompt_tokens: 500,
    completion_tokens: 100,
    total_tokens: 620,
    cached_input_tokens: 0,
    thinking_tokens: 20,
  });
  meter.markModelCallStarted();
  meter.addModelUsage({
    prompt_tokens: 250,
    completion_tokens: 50,
    total_tokens: 310,
    cached_input_tokens: 50,
    thinking_tokens: 10,
  });
  now += 80;
  meter.markFirstProgress();
  now += 300;
  meter.markAnswerReady();
  now += 5_200;
  meter.markFirstWordShown();
  meter.markRuntimeKey("ari-understand-first-3355");

  const snapshot = meter.snapshot({
    attemptStatus: "completed",
    runtimeKeys: ["loop_off", "ari-4637-w2-activity", "loop_off"],
  });

  assertObjectMatch(snapshot, {
    input_tokens: 1_750,
    output_tokens: 350,
    cached_input_tokens: 350,
    thinking_tokens: 70,
    model_calls: 3,
    // ceil(1750 * .75 + (350 + 70) * 3.75) microUSD
    estimated_cost_micros: 2_888,
    pricing_version: GEMINI_PRICING_VERSION,
    first_progress_ms: 200,
    answer_ready_ms: 500,
    first_word_shown_ms: 5_700,
    held_ms: 5_200,
    attempt_status: "completed",
  });
  assertEquals(snapshot.phase_ms, {
    auth: 0,
    brief: 0,
    claim_check: 0,
    commit: 0,
    context: 0,
    followup_call: 0,
    intent: 120,
    main_call: 0,
    pre_model: 0,
    rollouts: 0,
    setup: 0,
    tools: 0,
  });
  assertEquals(snapshot.runtime_keys, [
    "ari-4637-w2-activity",
    "ari-understand-first-3355",
    "loop_off",
  ]);
});

Deno.test("turn meter records deterministic and failed lanes honestly", () => {
  let now = 20_000;
  const deterministic = new AriTurnMeter({
    startedAtMs: now,
    now: () => now,
  });
  now += 45;
  const zero = deterministic.snapshot({ attemptStatus: "completed" });
  assertEquals(zero.model_calls, 0);
  assertEquals(zero.estimated_cost_micros, 0);
  assertEquals(zero.complete_ms, 45);
  assertEquals(zero.runtime_keys, ["loop_off"]);

  const failed = new AriTurnMeter({ startedAtMs: now, now: () => now });
  failed.markModelCallStarted();
  now += 25_000;
  const terminal = failed.snapshot({ attemptStatus: "failed" });
  assertEquals(terminal.model_calls, 1);
  assertEquals(terminal.attempt_status, "failed");
  assertEquals(terminal.complete_ms, 25_000);
  assertEquals(
    detectAriQualitySignals({
      userId: "fixture-user",
      conversationId: "fixture-conversation",
      userText: "Please help",
      assistantText: "Ari couldn't finish that turn. Try again.",
      attemptStatus: terminal.attempt_status,
    }).includes("turn_failed"),
    true,
  );
});

Deno.test("turn meter remembers durable answer-work pacing independently", () => {
  const meter = new AriTurnMeter();
  assertEquals(meter.hasPaceAnswerStep(), false);
  meter.markPaceAnswerStep();
  assertEquals(meter.hasPaceAnswerStep(), true);
});

Deno.test("runtime repair signals are explicit and request-scoped", async () => {
  const signals = detectAriQualitySignals({
    userId: "fixture-user",
    conversationId: "fixture-conversation",
    userText: "Please check this",
    assistantText: "Here is the checked answer.",
    runtimeSignals: [
      "stream_correction",
      "action_continuation_failed",
      "routing_capped",
      "answer_shape_repaired",
    ],
  });
  assertEquals(signals, [
    "stream_correction",
    "action_continuation_failed",
    "routing_capped",
    "answer_shape_repaired",
  ]);

  const [first, second] = await Promise.all([
    runWithAriRequest({}, async () => {
      noteAriRuntimeQualitySignal("routing_capped");
      await Promise.resolve();
      return currentAriRuntimeQualitySignals();
    }),
    runWithAriRequest({}, async () => {
      noteAriRuntimeQualitySignal("answer_shape_repaired");
      await Promise.resolve();
      return currentAriRuntimeQualitySignals();
    }),
  ]);
  assertEquals(first, ["routing_capped"]);
  assertEquals(second, ["answer_shape_repaired"]);
});

Deno.test("routine routing and answer-shape repairs open low-severity cases", async () => {
  const inserted: Record<string, Record<string, unknown>> = {};
  const client = {
    from(table: string) {
      return {
        insert(payload: Record<string, unknown>) {
          inserted[table] = payload;
          return {
            select() {
              return {
                maybeSingle: () =>
                  Promise.resolve({
                    data: { id: `${table}-fixture-id` },
                    error: null,
                  }),
              };
            },
          };
        },
      };
    },
  };
  await recordAriTrainingTurn(client as never, {
    userId: "fixture-user",
    conversationId: "fixture-conversation",
    userText: "Show the result",
    assistantText: "Here is the result.",
    runtimeSignals: ["routing_capped", "answer_shape_repaired"],
  });
  assertEquals(inserted.ari_quality_cases.severity, "low");
});

Deno.test("training archive persists every metering field on a failed turn", async () => {
  const inserted: Record<string, unknown> = {};
  const client = {
    from(table: string) {
      return {
        insert(payload: Record<string, unknown>) {
          inserted[table] = payload;
          return {
            select() {
              return {
                maybeSingle: () =>
                  Promise.resolve({
                    data: { id: `${table}-fixture-id` },
                    error: null,
                  }),
              };
            },
          };
        },
      };
    },
  };

  await recordAriTrainingTurn(client as never, {
    userId: "fixture-user",
    conversationId: "fixture-conversation",
    userText: "Please help",
    assistantText: "The turn ended.",
    promptVersion: "ari-system-v43",
    modelVersion: "gemini-fixture",
    latencyMs: 890,
    inputTokens: 120,
    outputTokens: 30,
    cachedInputTokens: 40,
    thinkingTokens: 7,
    modelCalls: 3,
    estimatedCostMicros: 321,
    routeTier: "quick",
    streamMode: "none",
    runtimeKeys: ["loop_off"],
    phaseMs: { pre_model: 10, main_call: 500, commit: 25 },
    firstProgressMs: 15,
    firstTextMs: 700,
    completeMs: 890,
    pricingVersion: GEMINI_PRICING_VERSION,
    attemptStatus: "failed",
    answerReadyMs: 700,
    firstWordShownMs: 725,
    paceTier: "natural",
    heldMs: 25,
  });

  assertObjectMatch(
    inserted.ari_training_turns as Record<string, unknown>,
    {
      prompt_version: "ari-system-v43",
      input_tokens: 120,
      output_tokens: 30,
      cached_input_tokens: 40,
      thinking_tokens: 7,
      model_calls: 3,
      estimated_cost_micros: 321,
      route_tier: "quick",
      stream_mode: "none",
      runtime_keys: ["loop_off"],
      phase_ms: { pre_model: 10, main_call: 500, commit: 25 },
      first_progress_ms: 15,
      first_text_ms: 700,
      complete_ms: 890,
      pricing_version: GEMINI_PRICING_VERSION,
      attempt_status: "failed",
      answer_ready_ms: 700,
      first_word_shown_ms: 725,
      pace_tier: "natural",
      held_ms: 25,
    },
  );
  assert(inserted.ari_quality_cases, "failed turn must open a quality case");
});

Deno.test("agent-chat wires every current answer call through metering and deadlines", async () => {
  const chat = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  // #4637 adds one direct-read and one parallel-read answer path. All eight
  // current answer calls must remain wrapped by the same meter and deadline.
  // #4599 (P1): plus the follow-up that explains a failed first read.
  assertEquals(chat.match(/await meteredAnswerCall\(\{/g)?.length, 9);
  assertEquals(chat.match(/await callGemini\(\{/g)?.length, 9);
  assertEquals(chat.match(/\bsignal,\s*\n\s*canRetry,/g)?.length, 9);
  // #4599 R2: the rewrite of a flagged reply is the third structured call,
  // metered the same way (meteredModelCall) with its own deadline.
  assertEquals(chat.match(/callGeminiStructured\(\{/g)?.length, 3);
  assertStringIncludes(chat, 'errorCode: "MODEL_TIMEOUT"');
  assertEquals(
    chat.match(/^\s+"ACCEPTED_RESPONSE_FAILED",$/gm)?.length,
    3,
  );
  assertStringIncludes(chat, 'attemptStatus: "stopped"');
  assertStringIncludes(chat, "promptVersion: turnPromptVersion");
  assertStringIncludes(
    chat,
    'turnMeter.markRuntimeKey(useAgentLoop ? "loop_on" : "loop_off")',
  );
  for (
    const signal of [
      "stream_correction",
      "action_continuation_failed",
      "routing_capped",
      "answer_shape_repaired",
    ]
  ) {
    assertStringIncludes(chat, `"${signal}"`);
  }
  assertStringIncludes(chat, "currentAriRuntimeQualitySignals()");
  assertStringIncludes(chat, "runtimeSignals: [...runtimeSignals]");
  const loopRepair = chat.slice(
    chat.indexOf("validateFinalText:"),
    chat.indexOf(
      "memoryClaimWithoutSave({",
      chat.indexOf("validateFinalText:"),
    ),
  );
  assertStringIncludes(
    loopRepair,
    'noteAriRuntimeQualitySignal("answer_shape_repaired")',
  );
  const singleRepair = chat.slice(
    chat.indexOf("const shapeIssue = checkAnswerShape"),
    chat.indexOf(
      "const answer = await guardReplyClaims",
      chat.indexOf("const shapeIssue = checkAnswerShape"),
    ),
  );
  assertStringIncludes(
    singleRepair,
    'noteAriRuntimeQualitySignal("answer_shape_repaired")',
  );
});

Deno.test("post-approval continuation failures persist on the originating turn", async () => {
  const confirm = await Deno.readTextFile(
    new URL("../../agent-confirm-action/index.ts", import.meta.url),
  );
  const failure = confirm.slice(
    confirm.indexOf('event: "ari_post_approval_continuation_failed"'),
    confirm.indexOf(
      "continuation = null",
      confirm.indexOf('event: "ari_post_approval_continuation_failed"'),
    ),
  );
  assertStringIncludes(failure, "recordPostApprovalQualitySignal");
  assertStringIncludes(
    confirm,
    'p_signal_code: "action_continuation_failed"',
  );
  assertStringIncludes(confirm, '"ari_mark_pending_action_quality_signal"');
});

Deno.test("post-approval continuations add every model and tool phase to the originating turn", async () => {
  const [confirm, continuation, legacy] = await Promise.all([
    Deno.readTextFile(
      new URL("../../agent-confirm-action/index.ts", import.meta.url),
    ),
    Deno.readTextFile(new URL("../agentPostApproval.ts", import.meta.url)),
    Deno.readTextFile(
      new URL("../agentPostApprovalLegacy.ts", import.meta.url),
    ),
  ]);
  assertStringIncludes(
    confirm,
    '"add_ari_pending_action_turn_metering"',
  );
  assertStringIncludes(
    confirm,
    "origin_client_turn_id: pending.origin_client_turn_id",
  );
  assertStringIncludes(continuation, '"followup_call"');
  assertStringIncludes(continuation, '"claim_check"');
  assertStringIncludes(continuation, 'startPhase("tools")');
  assertStringIncludes(continuation, "meter?.addModelUsage(response.usage)");
  assertStringIncludes(legacy, '"followup_call"');
  assertStringIncludes(legacy, 'startPhase("tools")');
  assertStringIncludes(legacy, "meter?.addModelUsage(response.usage)");
});
