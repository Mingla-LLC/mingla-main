import {
  assert,
  assertEquals,
  assertMatch,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { ariSseRequested, AriSseSession } from "../../_shared/ariSse.ts";

function envelope(text: string): Response {
  return new Response(
    JSON.stringify({
      protocol_version: 1,
      code: "PROPOSAL_READY",
      data: { kind: "text", text },
    }),
    {
      status: 200,
      headers: { "content-type": "application/json" },
    },
  );
}

async function readAll(response: Response): Promise<string> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let output = "";
  while (true) {
    const next = await reader.read();
    if (next.done) return output + decoder.decode();
    output += decoder.decode(next.value, { stream: true });
  }
}

Deno.test("#4637 SSE starts with meta and ends with exactly one final", async () => {
  const session = new AriSseSession();
  session.setIdentity({
    clientTurnId: "turn",
    attemptNumber: 2,
    conversationId: "conversation",
  });
  session.enableTransport(true);
  session.begin({ mode: "text" });
  const output = readAll(session.response);
  session.emitActivity({ sequence: 3, event_type: "model_started" });
  session.pushTextChunk("Here is the answer. ");
  await session.complete(envelope("Here is the answer. Done."));
  const wire = await output;
  assert(wire.startsWith("event: meta\n"));
  assert(wire.includes("event: activity\n"));
  assert(wire.indexOf("event: text_delta") < wire.indexOf("event: final"));
  assertEquals(wire.match(/event: final/g)?.length, 1);
  assertEquals(wire.includes("event: error"), false);
});

Deno.test("#4637 buffered SSE emits activity and final but no delta", async () => {
  const session = new AriSseSession();
  session.setIdentity({
    clientTurnId: "turn",
    attemptNumber: 1,
    conversationId: "conversation",
  });
  session.enableTransport(true);
  session.begin({ mode: "buffered" });
  const output = readAll(session.response);
  session.pushTextChunk("This must stay buffered. ");
  await session.complete(envelope("This must stay buffered."));
  const wire = await output;
  assertEquals(wire.includes("event: text_delta"), false);
  assert(wire.includes('"mode":"buffered"'));
  assert(wire.includes("event: final"));
});

Deno.test("#4637 provider retry retracts the old attempt before new text", async () => {
  const session = new AriSseSession();
  session.setIdentity({
    clientTurnId: "turn",
    attemptNumber: 1,
    conversationId: "conversation",
  });
  session.enableTransport(true);
  session.begin({ mode: "text" });
  const output = readAll(session.response);
  session.pushTextChunk("First draft. ");
  session.reset("retry");
  session.pushTextChunk("Second draft. ");
  await session.complete(envelope("Second draft."));
  const wire = await output;
  assertEquals(wire.match(/event: text_reset/g)?.length, 1);
  assert(
    wire.indexOf("event: text_reset") < wire.lastIndexOf("event: text_delta"),
  );
});

Deno.test("#4637 detector-gap correction is known before commit and remains explicit on final", async () => {
  const session = new AriSseSession();
  session.setIdentity({
    clientTurnId: "turn",
    attemptNumber: 1,
    conversationId: "conversation",
  });
  session.enableTransport(true);
  session.begin({ mode: "text" });
  const output = readAll(session.response);
  session.pushTextChunk("Draft answer. ");
  assertEquals(session.willReplaceText("Checked answer."), true);
  await session.complete(envelope("Checked answer."));
  const wire = await output;
  assertStringIncludes(wire, '"replaces_streamed":true');

  const source = await Deno.readTextFile(
    new URL("../index.ts", import.meta.url),
  );
  assertStringIncludes(source, "willReplaceText(publicText)");
  assertStringIncludes(
    source,
    'stream: { mode: "streamed", corrected: true }',
  );
});

Deno.test("#4637 post-release failure keeps the safe prefix and emits the durable failure reply", async () => {
  const session = new AriSseSession();
  session.setIdentity({
    clientTurnId: "turn",
    attemptNumber: 1,
    conversationId: "conversation",
  });
  session.enableTransport(true);
  session.begin({ mode: "text" });
  const output = readAll(session.response);
  session.pushTextChunk("Safe prefix. ");
  session.setFailureReply("I couldn't finish that just now. Try again.");
  await session.complete(
    new Response(
      JSON.stringify({
        kind: "error",
        code: "ACCEPTED_RESPONSE_FAILED",
        message: "provider detail",
      }),
      { status: 502 },
    ),
  );
  const wire = await output;
  assert(wire.includes('"text":"Safe prefix."'));
  assertStringIncludes(
    wire,
    "I couldn't finish that just now. Try again.",
  );
  assertEquals(wire.includes("provider detail"), false);
});

Deno.test("#4637 strict opt-in preserves JSON fallback", async () => {
  const body = JSON.stringify({ ari_ui: { features: { stream: 1 } } });
  assertEquals(
    await ariSseRequested(
      new Request("https://example.test", {
        method: "POST",
        headers: { accept: "text/event-stream" },
        body,
      }),
    ),
    true,
  );
  assertEquals(
    await ariSseRequested(
      new Request("https://example.test", {
        method: "POST",
        headers: { accept: "application/json" },
        body,
      }),
    ),
    false,
  );
});

Deno.test("#4637 rollout off keeps Gemini blocking and writes no correction metadata", async () => {
  const session = new AriSseSession();
  session.setIdentity({
    clientTurnId: "turn",
    attemptNumber: 1,
    conversationId: "conversation",
  });
  session.enableTransport(false);
  session.begin({ mode: "text" });
  session.pushTextChunk("Draft answer. ");
  assertEquals(session.transportEnabled, false);
  assertEquals(session.releasedText, "");
  assertEquals(session.willReplaceText("Checked answer."), false);

  const source = await Deno.readTextFile(
    new URL("../index.ts", import.meta.url),
  );
  assertStringIncludes(
    source,
    'if (!stream?.transportEnabled || stream.mode !== "text") return {};',
  );
  assertStringIncludes(
    source,
    "currentAriSseSession()?.willReplaceText(publicText)",
  );
});

Deno.test("#4637 disconnect never aborts canonical completion", async () => {
  const session = new AriSseSession();
  session.setIdentity({
    clientTurnId: "turn",
    attemptNumber: 1,
    conversationId: "conversation",
  });
  session.enableTransport(true);
  session.begin({ mode: "text" });
  const reader = session.response.body!.getReader();
  await reader.cancel();
  session.pushTextChunk("Still commits. ");
  await session.complete(envelope("Still commits."));
  assertEquals(session.releasedText, "Still commits.");
});

Deno.test("#4637 streaming boundary persists only the stopped safe prefix", async () => {
  const source = await Deno.readTextFile(
    new URL("../index.ts", import.meta.url),
  );
  assertStringIncludes(source, "!hostAsksForWrite(semanticMessage)");
  assertStringIncludes(source, '"commit_agent_chat_stopped_stream"');
  assertStringIncludes(source, 'state: "stopped"');
  assertStringIncludes(source, 'stream: { mode: "streamed", state: "failed" }');
  assertStringIncludes(source, "writeObjects: streamWriteObjects");
  assertStringIncludes(source, "resetBeforeCall: _step > 0 || forceQuick");
  assertStringIncludes(source, "resetBeforeCall: true");
  assertStringIncludes(source, "shouldFallbackToBlocking");
  assertStringIncludes(source, "void commitStoppedStreamPrefixForTurn()");
  assertStringIncludes(source, "await commitStoppedStreamPrefixForTurn()");
  assertMatch(
    source,
    /if \(!text\.trim\(\)\) return Promise\.resolve\(false\);[\s\S]+?stoppedStreamFinalizationStarted = true;[\s\S]+?stoppedStreamCommit = \(async \(\) => \{[\s\S]+?void commitStoppedStreamPrefixForTurn\(\);[\s\S]+?\} finally \{[\s\S]+?stoppedStreamFinalizationStarted\s+\? await commitStoppedStreamPrefixForTurn\(\)/,
  );
  assertStringIncludes(
    source,
    'terminalAttempt?.status === "stopped" && !stoppedPrefixCommitted',
  );
  assertEquals(source.includes("structuredData: w2StreamOn"), false);
  assertEquals(source.includes("streamMode: w2StreamOn"), false);
});

Deno.test("#4637 retry control returns an already-accepted higher attempt without a second read", async () => {
  const control = await Deno.readTextFile(
    new URL("../../agent-turn-control/index.ts", import.meta.url),
  );
  assertStringIncludes(
    control,
    'body.action === "retry" && attempt.status === "accepted"',
  );
  assertStringIncludes(control, "resumed: true");
  assertStringIncludes(control, "const retried = {");
  assertStringIncludes(control, "attempt_number: nextAttemptNumber");
  assertEquals(control.includes("retryReadError"), false);
});
