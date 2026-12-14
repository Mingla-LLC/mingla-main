// MINGLA-INVARIANT: I-ARI-READ-FAILURE-REACHES-MODEL | issue #4599 | On the single-read path the first read's own typed ToolError (other than a stop) is stored as a failed tool row {outcome: "failed", code, user_reason} and answered by a follow-up model call, floored by buildAriFailureReply for the real code; it never ends the turn as a bare error response, and an error that escapes the turn is stored under its real code (err.code, MODEL_UNAVAILABLE), not TURN_ABORTED.
// MINGLA-INVARIANT: I-ARI-ANSWER-SHAPE-ALWAYS-ON | issue #4599 | The one-question and known-slot answer-shape repair, the discount-limit clarification and the ANSWER SHAPE prompt block run on every turn with every rollout switched off; a numbered or bulleted form-style list counts as several questions, and the known slots come from the server's own parse of the host's words.
// MINGLA-INVARIANT: I-ARI-VISIBILITY-WORDS-NEVER-REASKED | issue #4599 | When the host's words already pick who can find an event ("guest list only", "anyone can find it", "only people with the link" and natural variants), Ari never asks about it; the prompt names only the three phrases and asks "Who should be able to find it?" only when it is missing and needed.
// MINGLA-INVARIANT: I-ARI-READ-ANSWERS-IN-WORDS | issue #4599 | Every read tool's deterministic answer is one sentence stating what the read returned (a count, a state, or that it found none); it never only points at the card ("The details are in the card below.").
// MINGLA-INVARIANT: I-ARI-FAILURE-REPLY-REPLAYS | issue #4599 | A server-written failure reply (content.structured.failure v1, committed by commit_agent_chat_failure_turn under the turn's prompt version) is replayed into the model's history alongside tenant-v1 rows, so the next turn knows its last turn failed; any other non-tenant-v1 row still never crosses the model boundary.
// MINGLA-INVARIANT: I-ARI-NEAR-MATCH-ASKS | issue #4599 | When an event-scoped read names no event of the brand, the one brand event whose title the host's words nearly match (token overlap at least 0.8, typos within one letter, at least two title words and one distinctive word) is offered as "Did you mean <name>?" before the read runs; a tie or a weak match never asks.
// MINGLA-INVARIANT: I-ARI-SCOPE-CLAIM-MATCHES-READS | issue #4599 | A reply sentence that speaks for the host's brands as a group ("your brands", "any of your brands", "all your brands", "none of your brands") stands only when this turn's reads cover every accessible brand; otherwise it is rewritten to name the brand or brands that were read, whatever the host asked.
// MINGLA-INVARIANT: I-ARI-KNOWN-SLOTS-FROM-HOST-WORDS | issue #4599 | The answer-shape check's known slots include what the host's own recent words state (name, date, time, time zone, who can find it), parsed by the server (ariHostStatedSlots), not only the model intent read; a reply asking for one of them is repaired as KNOWN_SLOT_ASKED.
//
// FAILS-ON-REVERT: each group below fails on origin/main eb53a61fa3 /
// 8006f182fe: the near-match asks nothing; the six-item form returns null;
// deterministicReadAnswer points at the card; the scope claim stands; the
// failure reply never replays; the read error returns errorResponse.

import {
  assert,
  assertEquals,
  assertFalse,
  assertMatch,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ariHostStatedSlots,
  ariHostStatedVisibility,
  asksForKnown,
  checkAnswerShape,
  deterministicReadAnswer,
  firstMissingSlotQuestion,
  repairReadReply,
} from "../ariAnswerShape.ts";
import {
  ariNearMatchEvent,
  verifyAriEventScopedRead,
} from "../ariNamedEventBinding.ts";
import {
  ariFailedReadReply,
  ariFailedReadRow,
  ariFailureReplyReplays,
  ariHistoryRowReplays,
  ariReadErrorReachesModel,
  ariThrownTurnCode,
} from "../ariReadFailure.ts";
import { buildAriFailureReply } from "../ariFailureCopy.ts";
import { ToolError } from "../agentToolHelpers.ts";
import {
  AGENT_TOOLS,
  isReadOnlyAgentToolCall,
} from "../agentTools.ts";
import {
  ARI_READ_ANSWER_FORMATTERS,
  ariReadAnswerSentence,
} from "../ariReadAnswers.ts";
import { ariScopeClaimFix } from "../ariReplyRevise.ts";
import { buildSystemPrompt, PROMPT_VERSION } from "../agentSystemPrompt.ts";

const chat = await Deno.readTextFile(
  new URL("../../agent-chat/index.ts", import.meta.url),
);

function between(start: string, end: string): string {
  const from = chat.indexOf(start);
  assert(from >= 0, `missing ${start}`);
  const to = chat.indexOf(end, from + start.length);
  assert(to > from, `missing ${end}`);
  return chat.slice(from, to);
}

const HARMATTAN_EVENTS = [
  { id: "e1", title: "Afrobeats Live at Harmattan Hall" },
  { id: "e2", title: "Afrobeats Live at Lantern Room" },
  { id: "e3", title: "Detty December Weekend" },
];

// ── P1: a failed read is explained, with its real reason ────────────────────

Deno.test("#4599 P1: a misspelt event name asks 'Did you mean' before the read fails", () => {
  for (
    const ownerText of [
      "How many tickets has Afrobeats Live at Harmattan Hal sold?",
      "How many tickets did Afrobeat Live at Harmatan Hall sell?",
    ]
  ) {
    const verdict = verifyAriEventScopedRead({
      toolName: "get_event_order_reconciliation",
      // The model passed an id that is not one of the brand's events.
      args: { event_id: "not-an-event" },
      ownerText,
      brandEvents: HARMATTAN_EVENTS,
      brandName: "Harmattan Club",
    });
    assertEquals(verdict.kind, "ask", ownerText);
    if (verdict.kind === "ask") {
      assertEquals(verdict.text, "Did you mean Afrobeats Live at Harmattan Hall?");
    }
  }
});

Deno.test("#4599 P1: near-match never asks on a tie, a weak match or a valid read", () => {
  // Both titles fully named: a tie, no guess.
  assertEquals(
    ariNearMatchEvent(
      "Compare Afrobeats Live at Harmattan Hall and Afrobeats Live at Lantern Room",
      HARMATTAN_EVENTS,
    ),
    null,
  );
  // One shared word is not a name.
  assertEquals(ariNearMatchEvent("How is Afrobeats doing?", HARMATTAN_EVENTS), null);
  // A read on a real event runs as asked.
  const verdict = verifyAriEventScopedRead({
    toolName: "get_event_order_reconciliation",
    args: { event_id: "e3" },
    ownerText: "How many tickets has Detty December Weekend sold?",
    brandEvents: HARMATTAN_EVENTS,
    brandName: "Harmattan Club",
  });
  assertEquals(verdict.kind, "run");
});

Deno.test("#4599 P1: the failed tool row and the floor use the real code", () => {
  const error = new ToolError("INVALID_ARGS", "event_id is not an event");
  const row = ariFailedReadRow("get_event_order_reconciliation", error);
  assertEquals(row.outcome, "failed");
  assertEquals(row.code, "INVALID_ARGS");
  assertEquals(row.user_reason, "A detail in the request was missing or not valid.");
  assert(ariReadErrorReachesModel(error));
  assertFalse(ariReadErrorReachesModel(new ToolError("TURN_STOPPED", "stop")));
  assertFalse(ariReadErrorReachesModel(new Error("plain")));
  const internal = buildAriFailureReply({ errorCode: "TURN_ABORTED" }).text;
  const floor = ariFailedReadReply({
    followupText: "",
    errorCode: "INVALID_ARGS",
    toolName: "get_event_order_reconciliation",
  });
  assert(floor !== internal, "a known code never gets the generic copy");
  assertStringIncludes(floor, "Nothing was changed");
  assertEquals(
    ariFailedReadReply({
      followupText: "I couldn't find that event. Did you mean Afrobeats Live at Harmattan Hall?",
      errorCode: "INVALID_ARGS",
      toolName: "get_event_order_reconciliation",
    }),
    "I couldn't find that event. Did you mean Afrobeats Live at Harmattan Hall?",
  );
});

Deno.test("#4599 P1: a thrown error is stored under its real code", () => {
  assertEquals(
    ariThrownTurnCode(new ToolError("BRAND_ACCESS_DENIED", "no")),
    "BRAND_ACCESS_DENIED",
  );
  const provider = Object.assign(new Error("Gemini HTTP 400"), {
    kind: "http",
    status: 400,
  });
  assertEquals(ariThrownTurnCode(provider), "MODEL_UNAVAILABLE");
  assertEquals(
    ariThrownTurnCode(new DOMException("t", "TimeoutError")),
    "MODEL_TIMEOUT",
  );
  assertEquals(ariThrownTurnCode(new TypeError("x")), null);
});

Deno.test("#4599 P1 wiring: the first read's typed error goes to the model, not errorResponse", () => {
  const region = between(
    "let firstReadError: unknown = null;",
    "if (readInterruption) {\n            const resumedState",
  );
  assertStringIncludes(region, "firstReadError = readError;");
  const branch = region.slice(
    region.indexOf("if (err === firstReadError && ariReadErrorReachesModel(err))"),
  );
  assert(branch.length > 0, "missing the failed-read branch");
  assertStringIncludes(branch, "ariFailedReadRow(tool.name, err)");
  assertStringIncludes(branch, "p_tool_results: failedRow");
  assertStringIncludes(branch, "await meteredAnswerCall({");
  assertStringIncludes(branch, "ariFailedReadReply({");
  assertStringIncludes(branch, 'classification: "read_failed"');
  // The branch ends in a committed turn before the old error response.
  assert(
    branch.indexOf("return await commitTextTurn({") <
      branch.indexOf("return errorResponse(\n              err.code ==="),
  );
  const guard = between("if (executionOwned) {", "if (!failed) {");
  assertStringIncludes(guard, "turnThrownCode");
  assertStringIncludes(chat, "turnThrownCode = ariThrownTurnCode(turnError);");
});

Deno.test("#4599 P1: a failure reply replays into history; other foreign rows never do", () => {
  const failure = buildAriFailureReply({ errorCode: "INVALID_ARGS" });
  assert(ariHistoryRowReplays({
    role: "assistant",
    prompt_version: "v44",
    content: failure,
  }, "tenant-v1"));
  assertFalse(ariHistoryRowReplays({
    role: "assistant",
    prompt_version: "v44",
    content: { text: "Plain old reply" },
  }, "tenant-v1"));
  assertFalse(ariHistoryRowReplays({
    role: "tool",
    prompt_version: "v44",
    content: failure,
  }, "tenant-v1"));
  assertFalse(ariHistoryRowReplays({
    role: "assistant",
    prompt_version: null,
    content: failure,
  }, "tenant-v1"));

  // The real serializer in agent-chat, executed.
  const start = chat.indexOf("const contents: GeminiContentMessage[] = [];");
  const end = chat.indexOf("// Append the new user message", start);
  assert(start >= 0 && end > start);
  const executable = chat.slice(start, end)
    .replace("const contents: GeminiContentMessage[] = [];", "const contents = [];")
    .replaceAll(" as any", "") + "\nreturn contents;";
  const serialize = (history: unknown[]) =>
    new Function("history", "ariFailureReplyReplays", executable)(
      history,
      ariFailureReplyReplays,
    ) as unknown[];
  const encoded = JSON.stringify(serialize([
    {
      role: "user",
      prompt_version: "tenant-v1",
      content: { text: "How many tickets has Afrobeats Live sold?" },
    },
    { role: "assistant", prompt_version: "v44", content: failure },
    {
      role: "tool",
      prompt_version: "v4",
      tool_results: { tool_name: "list_events", result: { title: "legacy poison" } },
    },
  ]));
  assertStringIncludes(encoded, failure.text);
  assertFalse(encoded.includes("legacy poison"));
});

// ── P4 + choice 4: one question, never a form, never re-asked ───────────────

const SIX_ITEM_FORM =
  "To create your event I need:\n1. Which brand\n2. Title\n3. Date\n4. Time\n5. Time Zone (e.g., Africa/Lagos)\n6. Visibility (public, unlisted, or private)";

Deno.test("#4599 P4: the six-item form list counts as several questions", () => {
  assertEquals(checkAnswerShape({ text: SIX_ITEM_FORM }), "MULTIPLE_SLOT_QUESTIONS");
  assertEquals(
    checkAnswerShape({ text: "What should it be called? And what date is it on?" }),
    "MULTIPLE_SLOT_QUESTIONS",
  );
  // A list of results is an answer, not a form.
  assertEquals(
    checkAnswerShape({
      text: "You have 2 upcoming events:\n- Afrobeats Live at Harmattan Hall\n- Detty December Weekend",
    }),
    null,
  );
  // One question with its choices listed is one question.
  assertEquals(
    checkAnswerShape({
      text: "Who should be able to find it?\n• Anyone can find it: on your brand page and open to anyone\n• Only people with the link: off your brand page\n• Guest list only: only guests you add can get in",
    }),
    null,
  );
});

Deno.test("#4599 P4: the repair asks only the first detail the host has not given", () => {
  assertEquals(
    firstMissingSlotQuestion(SIX_ITEM_FORM, {
      brand: "Harmattan Club",
    }),
    "What should it be called?",
  );
  assertEquals(
    firstMissingSlotQuestion(SIX_ITEM_FORM, {
      brand: "Harmattan Club",
      title: "Rooftop",
      date: "19 December",
      time: "7pm",
      timezone: "Lagos time",
    }),
    "Who should be able to find it?",
  );
});

Deno.test("#4599 P4: known slots come from the server's own parse of the host's words", () => {
  const slots = ariHostStatedSlots(
    'Create a draft event called "Wording check" on 29 December, 7–11pm in Lagos, guest list only.',
  );
  assertEquals(slots.title, "Wording check");
  assertEquals(slots.date, "29 December");
  assertEquals(slots.time, "7–11pm");
  assertEquals(slots.visibility, "Guest list only");
  // Ari asked again in database words: caught as a known slot.
  const reply =
    "Guest list only: should the event be private (invite-only, not listed publicly), or unlisted (anyone with the link can view it)?";
  assertEquals(checkAnswerShape({ text: reply, knownSlots: slots }), "KNOWN_SLOT_ASKED");
  assertEquals(asksForKnown(reply, slots)?.slot, "visibility");
  // Said nothing about it: never invented.
  assertEquals(
    ariHostStatedSlots("Set up a draft for our New Year brunch on 1 January, 11am–3pm.")
      .visibility,
    undefined,
  );
});

Deno.test("#4599 choice 1: the three phrases and their natural variants match one choice", () => {
  for (
    const [words, choice] of [
      ["guest list only", "Guest list only"],
      ["make it invite-only please", "Guest list only"],
      ["only people with the link", "Only people with the link"],
      ["keep it link only", "Only people with the link"],
      ["anyone can find it", "Anyone can find it"],
      ["open to everyone", "Anyone can find it"],
    ] as const
  ) {
    assertEquals(ariHostStatedVisibility(words), choice, words);
  }
  assertEquals(ariHostStatedVisibility("a private dinner on the 20th"), null);
  assertEquals(ariHostStatedVisibility("public holiday brunch"), null);
});

Deno.test("#4599 P4 wiring: the repair and the discount clarification run with every rollout at draft", () => {
  const single = between(
    "// #4599 (P4, choice 4, I-ARI-ANSWER-SHAPE-ALWAYS-ON)",
    "// #3355 rework 1 (tester P1-4",
  );
  assertFalse(single.includes("w1Answers"));
  assertStringIncludes(single, "knownSlots = turnKnownSlots");
  assertStringIncludes(single, "firstMissingSlotQuestion(");
  assertFalse(chat.includes("w1Answers.on && !answerShapeBounced"));
  assertFalse(chat.includes("const discountLimitClarification = w1Answers.on"));
  assertMatch(chat, /\.\.\.ariHostStatedSlots\(text\)/);
  assertFalse(/brandIds\.length > 0 && w1Answers\.on\s*\? userClient\.from\("brands"\)/.test(chat));
});

Deno.test("#4599 v48: the answer shape and visibility rules are in every prompt; no 'future update'", () => {
  assertEquals(PROMPT_VERSION, "v48");
  for (const answerShapes of [true, false]) {
    const prompt = buildSystemPrompt(null, [], {
      injectStrictReminder: false,
      includeWebsiteRules: true,
      answerShapes,
    });
    assertStringIncludes(prompt, "ANSWER SHAPE — use this for every reply:");
    assertStringIncludes(prompt, 'Ask "Who should be able to find it?" only when');
    assertStringIncludes(prompt, '"Anyone can find it"');
    assertStringIncludes(prompt, '"Only people with the link"');
    assertStringIncludes(prompt, '"Guest list only"');
    assertFalse(prompt.includes("coming in a future update"));
  }
});

// ── P2: every read answers in words ─────────────────────────────────────────

Deno.test("#4599 P2: a website read answers in words, not 'in the card below'", () => {
  const answer = deterministicReadAnswer(
    "get_brand_site",
    { pages: [{ id: "p1" }, { id: "p2" }, { id: "p3" }] },
    "Harmattan Club",
  );
  assertFalse(/card below/i.test(answer), answer);
  assertMatch(answer, /3 pages/);
  assertEquals(
    deterministicReadAnswer("get_brand_site", { website_state: "not_set_up" }, "Lantern Room"),
    "Lantern Room doesn't have a Mingla website yet.",
  );
  assertFalse(/card below/i.test(deterministicReadAnswer("get_onboarding_plan", { ready: true })));
});

Deno.test("#4599 P2 registry: every read tool in agentTools.ts has an answer formatter", () => {
  const readActions = [
    "get",
    "list",
    "get_state",
    "list_messages",
    "list_participants",
  ];
  const reads = AGENT_TOOLS.map((tool) => tool.name).filter((name) =>
    isReadOnlyAgentToolCall(name, {}) ||
    readActions.some((action) => isReadOnlyAgentToolCall(name, { action }))
  );
  assert(reads.length > 60, `expected the full read registry, saw ${reads.length}`);
  const missing = reads.filter((name) => !ARI_READ_ANSWER_FORMATTERS[name]);
  assertEquals(missing, []);
  for (const name of reads) {
    for (const result of [{}, { items: [1, 2] }, { items: [] }, null]) {
      const sentence = ariReadAnswerSentence(name, result, {
        brandName: "Harmattan Club",
      });
      assert(sentence.trim().length > 0, name);
      assertFalse(/card below/i.test(sentence), `${name}: ${sentence}`);
    }
  }
});

Deno.test("#4599 P2: a reply that only points at the card is POINTER_ONLY and repaired", () => {
  for (
    const text of [
      "The details are in the card below.",
      "Here's what I found. See the card below.",
      "You can see the details in the card below. Want me to do anything else?",
    ]
  ) {
    assertEquals(checkAnswerShape({ text }), "POINTER_ONLY", text);
  }
  assertEquals(
    checkAnswerShape({
      text: "Harmattan Club's website is live with 3 pages. The details are in the card below.",
    }),
    null,
  );
  const repaired = repairReadReply({
    text: "See the card below.",
    toolName: "get_brand_site",
    result: { website_state: "draft", pages: [{}, {}] },
    brandName: "Harmattan Club",
  });
  assertEquals(
    repaired,
    "Harmattan Club's website is still being built and isn't live yet, with 2 pages.",
  );
});

// ── P8: brand scope ─────────────────────────────────────────────────────────

const BRANDS = [
  { id: "brand-hc", name: "Harmattan Club" },
  { id: "brand-lr", name: "Lantern Room" },
];

Deno.test("#4599 P8: 'None of your brands' after reading one brand names that brand", () => {
  const fixed = ariScopeClaimFix({
    text: "None of your brands have events this weekend.",
    readBrandIds: new Set(["brand-hc"]),
    brands: BRANDS,
  });
  assertEquals(fixed.text, "Harmattan Club has no events this weekend.");
  assertEquals(fixed.rewritten.length, 1);
  assertEquals(
    ariScopeClaimFix({
      text: "I couldn't find events for any of your brands this weekend.",
      readBrandIds: new Set(["brand-hc"]),
      brands: BRANDS,
    }).text,
    "I couldn't find events for Harmattan Club this weekend.",
  );
});

Deno.test("#4599 P8: the claim stands when every brand was read, and honest notes are kept", () => {
  const all = ariScopeClaimFix({
    text: "None of your brands have events this weekend.",
    readBrandIds: new Set(["brand-hc", "brand-lr"]),
    brands: BRANDS,
  });
  assertEquals(all.text, "None of your brands have events this weekend.");
  for (
    const text of [
      "I only checked Harmattan Club, not your other brands.",
      "Want me to check all your brands?",
    ]
  ) {
    assertEquals(
      ariScopeClaimFix({ text, readBrandIds: new Set(["brand-hc"]), brands: BRANDS })
        .text,
      text,
    );
  }
});

Deno.test("#4599 P8 wiring: every guarded reply passes the scope claim check", () => {
  const guard = between(
    "async function guardReplyClaims(args: GuardReplyClaimsArgs)",
    "async function guardReplyClaimsOnce(",
  );
  assertStringIncludes(guard, "return await replyScopeClaimFix(args, result.text);");
  assertStringIncludes(chat, "ariScopeClaimFix({ text, readBrandIds, brands })");
});
