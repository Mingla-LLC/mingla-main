import type { SendMessageArgs } from "../../agentChatService";
import {
  ariNextStreamWord,
  ariStreamDraftKey,
  ariStreamFloorAfterActivity,
  parseAriSseFrames,
  reduceAriStreamDrafts,
  sendAriStreamTurnWithFetch,
  type AriStreamEvent,
} from "../ariStreamTransport";

const TURN = "11111111-1111-4111-8111-111111111111";
const CONVERSATION = "22222222-2222-4222-8222-222222222222";

const request: SendMessageArgs = {
  conversation_id: CONVERSATION,
  message: "Tell me about my next event",
  client_turn_id: TURN,
  client_timezone: "Europe/London",
  locale: "en-GB",
};

function envelope(text = "Here is the answer."): Record<string, unknown> {
  return {
    protocol_version: 1,
    kind: "success",
    code: "PROPOSAL_READY",
    user_message: text,
    retryability: "never",
    safe_to_retry: false,
    operation_state: "pending",
    request_id: "33333333-3333-4333-8333-333333333333",
    client_turn_id: TURN,
    execution_id: null,
    release_sha: "a".repeat(40),
    function_version: "test-version",
    data: {
      kind: "text",
      text,
      conversation_id: CONVERSATION,
      message_id: "44444444-4444-4444-8444-444444444444",
      task_state_revision: 1,
      client_turn_id: TURN,
      attempt_status: "completed",
      conversation_title: "Plan with Ari",
    },
  };
}

function sseResponse(frames: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const frame of frames) controller.enqueue(encoder.encode(frame));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

describe("#4637 Ari stream transport", () => {
  test("parses frames across network chunk boundaries and returns final", async () => {
    const final = JSON.stringify({
      response: envelope(),
      replaces_streamed: false,
    });
    const seen: AriStreamEvent[] = [];
    const result = await sendAriStreamTurnWithFetch(
      request,
      { onEvent: (event) => seen.push(event) },
      {
        fetchImpl: async () =>
          sseResponse([
            `event: meta\ndata: {"v":1,"client_turn_id":"${TURN}",`,
            `"attempt_number":1,"conversation_id":"${CONVERSATION}","mode":"text"}\n\n`,
            'event: text_delta\ndata: {"attempt_number":1,"index":1,"text":"Here is "}\n\n',
            `event: final\ndata: ${final}\n\n`,
          ]),
        functionsUrl: "https://example.test/functions/v1",
        anonKey: "anon",
        accessToken: async () => "token",
      },
    );
    expect(result.transport).toBe("sse");
    expect(result.response.kind).toBe("text");
    expect(seen.map((event) => event.event)).toEqual([
      "meta",
      "text_delta",
      "final",
    ]);
  });

  test("uses the unchanged JSON envelope when rollout or server is old", async () => {
    const result = await sendAriStreamTurnWithFetch(
      request,
      {},
      {
        fetchImpl: async () =>
          new Response(JSON.stringify(envelope()), {
            headers: { "content-type": "application/json" },
          }),
        functionsUrl: "https://example.test/functions/v1",
        anonKey: "anon",
        accessToken: async () => "token",
      },
    );
    expect(result.transport).toBe("json");
    expect(result.response.kind).toBe("text");
  });

  test("refreshes the session once after a 401", async () => {
    let calls = 0;
    const refreshes: boolean[] = [];
    const result = await sendAriStreamTurnWithFetch(
      request,
      {},
      {
        fetchImpl: async () => {
          calls += 1;
          return calls === 1
            ? new Response("", { status: 401 })
            : new Response(JSON.stringify(envelope()), {
                headers: { "content-type": "application/json" },
              });
        },
        functionsUrl: "https://example.test/functions/v1",
        anonKey: "anon",
        accessToken: async (refresh) => {
          refreshes.push(refresh);
          return refresh ? "new-token" : "old-token";
        },
      },
    );
    expect(result.response.kind).toBe("text");
    expect(refreshes).toEqual([false, true]);
  });

  test("drafts are attempt-keyed and text_reset discards only that attempt", () => {
    const meta: AriStreamEvent = {
      event: "meta",
      data: {
        v: 1,
        client_turn_id: TURN,
        attempt_number: 2,
        conversation_id: CONVERSATION,
        mode: "text",
      },
    };
    let drafts = reduceAriStreamDrafts({}, meta);
    drafts = reduceAriStreamDrafts(drafts, {
      event: "text_delta",
      data: { attempt_number: 2, index: 1, text: "Hello." },
    });
    drafts = reduceAriStreamDrafts(drafts, {
      event: "hold",
      data: { attempt_number: 2, reason_key: "checking_facts" },
    });
    const key = ariStreamDraftKey(TURN, 2);
    expect(drafts[key]).toMatchObject({ text: "Hello.", held: true });
    drafts = reduceAriStreamDrafts(drafts, {
      event: "text_reset",
      data: { attempt_number: 2, reason: "retry" },
    });
    expect(drafts[key]).toMatchObject({ text: "", held: false });
  });

  test("SSE comments are heartbeats, never display events", () => {
    expect(
      parseAriSseFrames(
        ': hb\n\nevent: hold\ndata: {"attempt_number":1,"reason_key":"checking_facts"}\n\n',
      ).events,
    ).toHaveLength(1);
  });

  test("checked work selects the full floor while conversational context stays short", () => {
    expect(
      ariStreamFloorAfterActivity({
        currentFloorMs: 2_000,
        answerFloorMs: 5_700,
        eventType: "workspace_read_started",
        stepKey: "context",
      }),
    ).toBe(2_000);
    expect(
      ariStreamFloorAfterActivity({
        currentFloorMs: 2_000,
        answerFloorMs: 5_700,
        eventType: "workspace_read_started",
        stepKey: "read",
      }),
    ).toBe(5_700);
    expect(
      ariStreamFloorAfterActivity({
        currentFloorMs: 2_000,
        answerFloorMs: 5_700,
        eventType: "research_started",
      }),
    ).toBe(5_700);
  });

  test("the smoothing step releases one word and accelerates with backlog", () => {
    const first = ariNextStreamWord("", "One two three four.");
    expect(first.text).toBe("One ");
    expect(first.done).toBe(false);
    const second = ariNextStreamWord(first.text, "One two three four.");
    expect(second.text).toBe("One two ");
    expect(second.delayMs).toBeGreaterThanOrEqual(first.delayMs);
    expect(ariNextStreamWord("Complete.", "Complete.")).toEqual({
      text: "Complete.",
      delayMs: 0,
      done: true,
    });
  });
});
