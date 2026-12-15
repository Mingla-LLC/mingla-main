// MINGLA-INVARIANT: I-ARI-CONTINUATION-ONE-WRITE | issue #4599 | The forced-write action continuation offers exactly one callable write (the route's target, the setup's create tool or the hint's tool); when no single write can be named the forced call is skipped and Ari starts the guided setup or asks one plain question, so Gemini's "too many states" 400 can never dead-end a create request.
//
// Live failure (12-12 and 12-13): "Create ... event" turns that read first
// reached the forced-write continuation with allowedFunctionNames spanning
// every write schema; Gemini answered HTTP 400 INVALID_ARGUMENT "too many
// states" every time and the host got "I couldn't draft that yet" instead of
// a card.
//
// FAILS-ON-REVERT: the unit test fails if continuationToolSet allows more
// than one write again; the harness test fails because the fake Gemini 400s
// on more than one allowed name, so no proposal comes back.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  CONTINUATION_QUESTION,
  continuationToolSet,
} from "../agentCreateEssentials.ts";
import {
  AGENT_TOOLS,
  findTool,
  isAgentStateToolCall,
  isReadOnlyAgentToolCall,
} from "../agentTools.ts";
import { followupProposal } from "../agentFollowupProposal.ts";
import {
  ariContinuationCandidates,
  collectAriIntentHints,
  readAriIntent,
  routeAriTurn,
} from "../ariIntentRead.ts";

const isWrite = (name: string) =>
  name !== "request_tools" && !isReadOnlyAgentToolCall(name, {}) &&
  !isAgentStateToolCall(name);

/** Every write the registry has: the widest set a turn can carry. */
const ALL_WRITES = AGENT_TOOLS.filter((tool) => isWrite(tool.name));

const READ_HISTORY = [
  { role: "user", parts: [{ text: "Create an event" }] },
  {
    role: "model",
    parts: [{ functionCall: { name: "list_events", args: {} } }],
  },
  {
    role: "user",
    parts: [{ functionResponse: { name: "list_events", response: {} } }],
  },
];

const CREATE_MESSAGE =
  "Create a free event for Saturday 19 December called Rooftop";

Deno.test("#4599 P3: continuationToolSet allows at most one write, even across the whole registry", () => {
  assert(ALL_WRITES.length > 5, `${ALL_WRITES.length} writes`);
  // No named target across many writes: no forced call at all.
  assertEquals(continuationToolSet(ALL_WRITES, READ_HISTORY, findTool), null);
  for (
    const candidates of [
      ["create_event"],
      ["create_rsvp"],
      ["create_discount"],
      [null, "create_event", "create_rsvp"],
      ["not_a_tool", "create_trip"],
    ]
  ) {
    const set = continuationToolSet(ALL_WRITES, READ_HISTORY, findTool, {
      candidates,
      isWrite,
    });
    assert(set, JSON.stringify(candidates));
    assertEquals(set.allowedFunctionNames.length, 1);
    const callableWrites = set.tools.filter((tool) =>
      isWrite(tool.name) && set.allowedFunctionNames.includes(tool.name)
    );
    assertEquals(callableWrites.length, 1);
    // The read already in the history stays declared (valid history).
    assert(set.tools.some((tool) => tool.name === "list_events"));
  }
  // A read is never the one write, even when it is named first.
  const set = continuationToolSet(ALL_WRITES, READ_HISTORY, findTool, {
    candidates: ["list_events", "create_event"],
    isWrite,
  });
  assertEquals(set?.allowedFunctionNames, ["create_event"]);
  // A named write outside the turn's set still counts when it is a write.
  const outside = continuationToolSet(
    ALL_WRITES.filter((tool) => tool.name !== "create_rsvp").slice(0, 3),
    READ_HISTORY,
    findTool,
    { candidates: ["create_rsvp"], isWrite },
  );
  assertEquals(outside?.allowedFunctionNames, ["create_rsvp"]);
  assertEquals(CONTINUATION_QUESTION.endsWith("?"), true);
});

/** A fake Gemini that behaves like production on a wide forced call. */
function fakeGemini(request: {
  allowedFunctionNames: readonly string[];
  tools: ReadonlyArray<{ name: string }>;
}) {
  if (request.allowedFunctionNames.length > 1) {
    const error = new Error("Gemini HTTP 400") as Error & {
      status: number;
      detail: string;
    };
    error.status = 400;
    error.detail = JSON.stringify({
      error: {
        status: "INVALID_ARGUMENT",
        message:
          "The specified schema produces a constraint that has too many states for serving",
      },
    });
    throw error;
  }
  const name = request.allowedFunctionNames[0];
  assert(request.tools.some((tool) => tool.name === name));
  return {
    toolCall: {
      name,
      args: { title: "Rooftop", start_date: "2026-12-19" },
    },
  };
}

for (const engineOn of [true, false]) {
  Deno.test(`#4599 P3 harness: "${CREATE_MESSAGE}" ends in a create proposal (engine ${engineOn ? "on" : "off"}, intent read failed)`, async () => {
    const hints = collectAriIntentHints(CREATE_MESSAGE, null);
    // 0c: most production turns route on the hints, so the harness does too.
    const intent = await readAriIntent({
      input: {
        message: CREATE_MESSAGE,
        snapshotText: null,
        openFlow: null,
        recentOwnerTurns: [],
        hints,
        toolNames: AGENT_TOOLS.map((tool) => tool.name),
      },
      call: () => Promise.reject(new Error("provider down")),
    });
    assertEquals(intent.source, "hints");
    const route = routeAriTurn({
      result: intent,
      hints,
      openFlow: null,
      engineOn,
      message: CREATE_MESSAGE,
      safetyReply: false,
      isReadTool: (name) => isReadOnlyAgentToolCall(name, {}),
    });
    // The turn carries every write (the widest toolset the 400 came from).
    const set = continuationToolSet(ALL_WRITES, READ_HISTORY, findTool, {
      candidates: ariContinuationCandidates({ route, hints }),
      isWrite,
    });
    assert(set, "a create request names one write");
    const reply = fakeGemini(set);
    const proposal = followupProposal(
      reply,
      findTool,
      isReadOnlyAgentToolCall,
      false,
    );
    assert(proposal, "the continuation proposes");
    assert(
      ["create_event", "create_rsvp"].includes(proposal.tool.name),
      proposal.tool.name,
    );
  });
}

Deno.test("#4599 P3 harness: the old every-write continuation is exactly what the fake 400s on", () => {
  let status: number | null = null;
  try {
    fakeGemini({
      allowedFunctionNames: ALL_WRITES.map((tool) => tool.name),
      tools: ALL_WRITES,
    });
  } catch (error) {
    status = (error as { status: number }).status;
  }
  assertEquals(status, 400);
});
