// MINGLA-INVARIANT: I-ARI-STREAM-TRUTH-GATED | issue #4637 | A streamed unit passes owner-copy and deterministic claim-risk gates before release; a released prefix is never silently rewritten by the canonical reply.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { stub } from "https://deno.land/std@0.224.0/testing/mock.ts";
import { callGemini, readGeminiSseResponse } from "../agentGemini.ts";
import {
  ariStreamClaimRisk,
  AriStreamTruthGate,
  splitAriStreamUnits,
} from "../ariStream.ts";

Deno.test("#4637 stream units survive arbitrary provider chunk boundaries", () => {
  const first = splitAriStreamUnits("Here is one. Here is");
  assertEquals(first.units, ["Here is one. "]);
  assertEquals(first.remainder, "Here is");
  const second = splitAriStreamUnits(`${first.remainder} two.\n- Third item\n`);
  assertEquals(second.units, ["Here is two.\n", "- Third item\n"]);
  assertEquals(second.remainder, "");
});

Deno.test("#4637 status, money, percentage, and business counts are held", () => {
  for (
    const text of [
      "Your code SAVE20 is live.",
      "Sales reached $450.",
      "Conversion rose 18%.",
      "You have 22 tickets left.",
      "Power is unavailable.",
    ]
  ) assert(ariStreamClaimRisk(text), text);
  assert(ariStreamClaimRisk("About Rooftop Nights.", ["Rooftop Nights"]));
  assertEquals(ariStreamClaimRisk("I can help you check that."), false);
});

Deno.test("#4637 uncertainty and known-value questions never become a durable streamed prefix", () => {
  const uncertainDeltas: string[] = [];
  let uncertainHeld = false;
  const uncertain = new AriStreamTruthGate({
    ownerText: "Power is probably unavailable.",
    onDelta: (_index, text) => uncertainDeltas.push(text),
    onHold: () => uncertainHeld = true,
  });
  uncertain.push("Power is unavailable. ");
  assertEquals(uncertainDeltas, []);
  assert(uncertainHeld);

  const knownDeltas: string[] = [];
  const known = new AriStreamTruthGate({
    ownerText: "Check Sunday Rooftop Sessions.",
    knownSlots: { event: "Sunday Rooftop Sessions" },
    onDelta: (_index, text) => knownDeltas.push(text),
    onHold: () => undefined,
  });
  known.push("Which event should I use? ");
  assertEquals(knownDeltas, []);
});

Deno.test("#4637 a held suffix is released only in canonical checked form", () => {
  const deltas: string[] = [];
  let holds = 0;
  const gate = new AriStreamTruthGate({
    onDelta: (_index, text) => deltas.push(text),
    onHold: () => holds++,
  });
  gate.push("I found your discount. Your code SAVE20 is live. More follows.");
  assertEquals(deltas.join(""), "I found your discount.");
  assertEquals(holds, 1);
  const final = gate.finish(
    "I found your discount. Your code SAVE20 is ready for review.",
  );
  assertEquals(final.replacesStreamed, false);
  assertEquals(
    deltas.join(""),
    "I found your discount. Your code SAVE20 is ready for review.",
  );
});

Deno.test("#4637 detector gaps explicitly replace instead of mutating", () => {
  const deltas: string[] = [];
  const gate = new AriStreamTruthGate({
    onDelta: (_index, text) => deltas.push(text),
    onHold: () => undefined,
  });
  gate.push("Hello. ");
  const final = gate.finish("Hi.");
  assertEquals(deltas, ["Hello."]);
  assertEquals(final.replacesStreamed, true);
});

Deno.test("#4637 owner-unsafe provider prose never reaches a delta", () => {
  const deltas: string[] = [];
  let held = false;
  const gate = new AriStreamTruthGate({
    onDelta: (_index, text) => deltas.push(text),
    onHold: () => held = true,
  });
  gate.push("Call create_discount now. ");
  assertEquals(deltas, []);
  assertEquals(held, true);
});

Deno.test("#4637 a stopped idle stream cancels the provider reader within one second", async () => {
  let cancelled = false;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start: () => undefined,
      cancel: () => {
        cancelled = true;
      },
    }),
  );
  const started = Date.now();
  await assertRejects(
    () =>
      readGeminiSseResponse(
        response,
        () => undefined,
        () => {
          throw new Error("stopped");
        },
      ),
    Error,
    "stopped",
  );
  assert(cancelled, "provider reader was not cancelled");
  assert(Date.now() - started < 1_000, "stop exceeded the one-second bound");
});

Deno.test("#4637 a stream failure before release retries once through buffered JSON", async () => {
  const priorKey = Deno.env.get("GEMINI_API_KEY_ARI");
  const priorLocal = Deno.env.get("ARI_LOCAL_MODEL_ENABLED");
  Deno.env.set("GEMINI_API_KEY_ARI", "issue-4637-stream-test-key");
  Deno.env.delete("ARI_LOCAL_MODEL_ENABLED");
  const urls: string[] = [];
  const fetchStub = stub(
    globalThis,
    "fetch",
    (input: string | URL | Request) => {
      const url = String(input);
      if (!url.includes("generativelanguage.googleapis.com")) {
        return Promise.resolve(Response.json({}));
      }
      urls.push(url);
      if (urls.length === 1) {
        return Promise.resolve(
          new Response("stream unavailable", { status: 503 }),
        );
      }
      return Promise.resolve(Response.json({
        candidates: [{
          content: { parts: [{ text: "Buffered answer." }] },
          finishReason: "STOP",
        }],
      }));
    },
  );
  try {
    const answer = await callGemini({
      systemPrompt: "Answer plainly.",
      contents: [{ role: "user", parts: [{ text: "hello" }] }],
      tools: [],
      onTextChunk: () => undefined,
      shouldFallbackToBlocking: () => true,
    });
    assertEquals(answer.textResponse, "Buffered answer.");
    assertEquals(urls.length, 2);
    assertStringIncludes(urls[0], "alt=sse");
    assertEquals(urls[1].includes("alt=sse"), false);
  } finally {
    fetchStub.restore();
    if (priorKey === undefined) Deno.env.delete("GEMINI_API_KEY_ARI");
    else Deno.env.set("GEMINI_API_KEY_ARI", priorKey);
    if (priorLocal === undefined) Deno.env.delete("ARI_LOCAL_MODEL_ENABLED");
    else Deno.env.set("ARI_LOCAL_MODEL_ENABLED", priorLocal);
  }
});

Deno.test("#4637 a stream failure after release never retries or rewrites the shown prefix", async () => {
  const priorKey = Deno.env.get("GEMINI_API_KEY_ARI");
  const priorLocal = Deno.env.get("ARI_LOCAL_MODEL_ENABLED");
  Deno.env.set("GEMINI_API_KEY_ARI", "issue-4637-stream-test-key");
  Deno.env.delete("ARI_LOCAL_MODEL_ENABLED");
  let requests = 0;
  let released = false;
  const encoder = new TextEncoder();
  const fetchStub = stub(
    globalThis,
    "fetch",
    (input: string | URL | Request) => {
      if (!String(input).includes("generativelanguage.googleapis.com")) {
        return Promise.resolve(Response.json({}));
      }
      requests += 1;
      return Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(encoder.encode(
                'data: {"candidates":[{"content":{"parts":[{"text":"Safe prefix. "}]}}]}\n\n',
              ));
              setTimeout(
                () => controller.error(new Error("provider disconnected")),
                0,
              );
            },
          }),
        ),
      );
    },
  );
  try {
    await assertRejects(
      () =>
        callGemini({
          systemPrompt: "Answer plainly.",
          contents: [{ role: "user", parts: [{ text: "hello" }] }],
          tools: [],
          onTextChunk: () => {
            released = true;
          },
          shouldFallbackToBlocking: () => !released,
        }),
      Error,
      "provider disconnected",
    );
    assert(released);
    assertEquals(requests, 1);
  } finally {
    fetchStub.restore();
    if (priorKey === undefined) Deno.env.delete("GEMINI_API_KEY_ARI");
    else Deno.env.set("GEMINI_API_KEY_ARI", priorKey);
    if (priorLocal === undefined) Deno.env.delete("ARI_LOCAL_MODEL_ENABLED");
    else Deno.env.set("ARI_LOCAL_MODEL_ENABLED", priorLocal);
  }
});
