// MINGLA-INVARIANT: I-ARI-W1-BOUNDED-RELEVANT-TOOLS | issue #4637 | Every registered Ari tool belongs to a selectable toolset, and a normal turn offers at most twelve domain tools plus request_tools while preserving the requested target and its required companion reads.
// MINGLA-INVARIANT: I-ARI-W1-USEFUL-ANSWER | issue #4637 | A successful read may not end in empty or filler-only prose; an action that stopped after a read is repaired or falls back to a specific truthful result.
// MINGLA-INVARIANT: I-ARI-W1-HEDGES-STAY-HEDGED | issue #4637 | A requirement whose value was marked uncertain is excluded from firm requirements, so words such as probably or proposed cannot become confirmed facts or actions.
// MINGLA-INVARIANT: I-ARI-W1-MODEL-SELECTED-FLOW | issue #4637 | A structured intent-model decision naming a registered setup starts that setup directly; keyword hints alone never start one and instead require the bounded model loop.
// MINGLA-INVARIANT: I-ARI-EMPTY-READ-SAYS-NONE | issue #4599 | A successful read that returned no rows is answered with an absence sentence the claim check cannot drop, never with an offer question alone or a card claiming a find.

import {
  assert,
  assertEquals,
  assertFalse,
  assertMatch,
  assertNotMatch,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { AGENT_TOOLS } from "../agentTools.ts";
import { inferAriToolsets, selectAriTools } from "../agentToolsets.ts";
import {
  checkAnswerShape,
  deterministicEventSettingsAnswer,
  deterministicReadAnswer,
  eventSettingsInitialRead,
  eventSettingsReadAfterList,
  isAriFillerOnly,
  isAriFillerOrOfferOnly,
  isDirectEventSettingsRequest,
  isEventSettingsRequest,
  preserveOwnerUncertainty,
  previousEventSettingsSelection,
  repairReadReply,
  splitBackedAbsence,
} from "../ariAnswerShape.ts";
import { runAgentLoop } from "../agentLoop.ts";
import { reconcileClaims } from "../ariClaimCheck.ts";
import {
  composeAriCapabilitiesAnswer,
  composeAriCapabilityGap,
} from "../ariCapabilitiesAnswer.ts";
import { groundedDiscountProposalArgs } from "../ariDiscountArgs.ts";
import {
  ariGuideGroundedAnswer,
  ariLoopStopRecovery,
} from "../ariGuideKnowledge.ts";
import {
  buildAriConversationBrief,
  selectAriHistoryWindow,
} from "../ariConversationBrief.ts";
import {
  collectAriIntentHints,
  parseAriIntentRead,
  routeAriTurn,
} from "../ariIntentRead.ts";
import {
  ariProposalLeadWithRequirements,
  ariRequirementsFromProposalArgs,
  blockingAriRequirement,
  reconcileAriRequirements,
} from "../ariRequirements.ts";
import { extractStatedSlots } from "../ariTruthGuards.ts";
import {
  selectTurnTools,
  unreachableAriToolNames,
} from "../ariTurnToolSelection.ts";
import { classifyFlowText, textChoiceFor } from "../ariFlows/runner.ts";
import { readFlowRequest } from "../ariFlows/requestRead.ts";
import { hoursWords, parseVenueHours } from "../ariFlows/offerings/venue.ts";

Deno.test("#4637 W1 all registered tools are reachable and a turn stays bounded", () => {
  assertEquals(unreachableAriToolNames(AGENT_TOOLS), []);
  const selected = selectTurnTools({
    all: AGENT_TOOLS,
    toolsets: ["core", "listings"],
    text: "Show Sunday Rooftop Sessions settings",
    maxTools: 12,
    activeBrand: { default_currency: "NGN" },
    targetToolName: "list_events",
  });
  assert(selected.some((tool) => tool.name === "list_events"));
  assert(selected.some((tool) => tool.name === "get_event_settings"));
  assertEquals(selected.at(-1)?.name, "request_tools");
  assert(selected.filter((tool) => tool.name !== "request_tools").length <= 12);
  assertEquals(
    new Set(selected.map((tool) => tool.name)).size,
    selected.length,
  );

  const crowded = selectTurnTools({
    all: AGENT_TOOLS,
    toolsets: ["core", "listings", "marketing"],
    text: "Create a discount after checking the event settings",
    maxTools: 12,
    activeBrand: { default_currency: "NGN" },
    targetToolName: "create_discount",
  });
  for (
    const required of [
      "create_discount",
      "list_events",
      "get_event_settings",
      "request_tools",
    ]
  ) {
    assert(crowded.some((tool) => tool.name === required), required);
  }
  assertEquals(crowded[0].name, "create_discount");
  for (
    const stale of [
      "search_capabilities",
      "search_mingla_guide",
      "get_capability_inventory",
    ]
  ) {
    assertEquals(crowded.some((tool) => tool.name === stale), false, stale);
  }
  assert(crowded.filter((tool) => tool.name !== "request_tools").length <= 12);

  for (const neutral of ["Hello", "Show event sales", "Check my website"]) {
    const names = selectAriTools(
      AGENT_TOOLS,
      inferAriToolsets(neutral),
      12,
      neutral,
    ).map((tool) => tool.name);
    assertEquals(names.includes("request_account_deletion"), false, neutral);
    assertEquals(names.includes("manage_support_inbox"), false, neutral);
  }
  assert(
    selectAriTools(
      AGENT_TOOLS,
      inferAriToolsets("Delete my account"),
      12,
      "Delete my account",
    ).some((tool) => tool.name === "request_account_deletion"),
  );
  assert(
    selectAriTools(
      AGENT_TOOLS,
      inferAriToolsets("Open my support ticket"),
      12,
      "Open my support ticket",
    ).some((tool) => tool.name === "manage_support_inbox"),
  );
});

Deno.test("#4637 loop selector and expansion are rollout-gated and bounded", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  const initial = source.slice(
    source.indexOf("if (w1ToolSelection.on) {"),
    source.indexOf(
      "if (truthReadLane)",
      source.indexOf("if (w1ToolSelection.on) {"),
    ),
  );
  assertStringIncludes(initial, "selectTurnTools({");
  assertStringIncludes(initial, "? 16 : 12");
  const expansion = source.slice(
    source.indexOf('if (call.name === "request_tools")'),
    source.indexOf(
      "append_agent_chat_tool_result",
      source.indexOf('if (call.name === "request_tools")'),
    ),
  );
  assertStringIncludes(expansion, "w1ToolSelection.on");
  assertStringIncludes(expansion, "selectTurnTools({");
  assertStringIncludes(expansion, "? 16 : 12");
  assertStringIncludes(expansion, "selectAriTools(");

  const expanded = selectTurnTools({
    all: AGENT_TOOLS,
    toolsets: ["core", "listings", "marketing", "money"],
    text: "Show the latest event settings",
    maxTools: 12,
    activeBrand: { default_currency: "NGN" },
  });
  assert(expanded.some((tool) => tool.name === "list_events"));
  assert(expanded.some((tool) => tool.name === "get_event_settings"));
  assert(expanded.filter((tool) => tool.name !== "request_tools").length <= 12);
});

Deno.test("#4637 production regression: settings reads cannot collapse to filler or empty output", () => {
  assert(isAriFillerOnly("Here's what I found."));
  assertEquals(
    checkAnswerShape({ text: "Here's what I found." }),
    "FILLER_ONLY",
  );
  assertEquals(checkAnswerShape({ text: "" }), "EMPTY_TEXT");
  assertEquals(
    checkAnswerShape({
      text: "I found Sunday Rooftop Sessions.",
      lastStepWasRead: true,
      hostAskedAction: true,
    }),
    "ACTION_ENDED_ON_READ",
  );
  const fallback = deterministicReadAnswer("get_event_settings", {
    rows: [{ event_id: "event-1" }],
  });
  assertMatch(fallback, /event settings/i);
  assertEquals(isAriFillerOnly(fallback), false);
});

// The live production follow-up (2026-11-30), verbatim.
const LIVE_REFERENTIAL_FOLLOW_UP =
  "Which exact event did you inspect, and what evidence supports each setting: door sales, transfers, refunds, deposits or instalments, and payouts? If a setting is not in the records, say that plainly. Do not change anything.";

Deno.test("#4599 referential settings follow-ups keep the inspected event identity", () => {
  const previous = previousEventSettingsSelection([{
    role: "tool",
    tool_results: {
      tool_name: "get_event_settings",
      result: { event: { id: "event-2", title: "Sunday Rooftop Sessions" } },
    },
  }]);
  assertEquals(previous, {
    eventId: "event-2",
    title: "Sunday Rooftop Sessions",
  });
  const planned = eventSettingsReadAfterList(
    LIVE_REFERENTIAL_FOLLOW_UP,
    {
      events: [
        { id: "event-1", title: "Untitled draft" },
        { id: "event-2", title: "Sunday Rooftop Sessions" },
      ],
    },
    previous,
  );
  assertEquals(planned, {
    kind: "read",
    eventId: "event-2",
    title: "Sunday Rooftop Sessions",
  });

  const removed = eventSettingsReadAfterList(
    LIVE_REFERENTIAL_FOLLOW_UP,
    { events: [{ id: "event-1", title: "Untitled draft" }] },
    previous,
  );
  assertEquals(removed?.kind, "clarify");
});

function realisticSettingsRows() {
  const tiers = ["Early bird", "General", "VIP table", "Group of four"].map((
    name,
    index,
  ) => ({
    id: `tier-${index + 1}-0b7f3c5e-6a1d-4d8e-9f2a-3c4b5d6e7f80`,
    name,
    price_cents: 1_200_000 + index * 300_000,
    currency: "NGN",
    is_free: false,
    quantity_total: 15,
    is_unlimited: false,
    sale_start_at: "2026-11-01T09:00:00Z",
    sale_end_at: "2026-12-06T17:00:00Z",
    sells_online: true,
    sells_at_door: index === 1,
    allow_transfers: false,
    requires_approval: index === 2,
    hidden: false,
    disabled: false,
    payment_plan: null,
  }));
  return [
    {
      role: "user",
      content: { text: "What are the settings for Sunday Rooftop Sessions?" },
      created_at: "2026-11-30T13:00:00Z",
    },
    {
      role: "tool",
      tool_results: {
        tool_name: "get_event_settings",
        outcome: "executed",
        result: {
          event: {
            id: "event-2",
            brand_id: "brand-1",
            title: "Sunday Rooftop Sessions",
            type: "event",
            status: "live",
            starts_at: "2026-12-06T18:00:00Z",
            ends_at: "2026-12-06T22:00:00Z",
            timezone: "Africa/Lagos",
          },
          refund_policy: {
            mode: "until_days_before",
            days_before: 3,
            note:
              "Full refunds until three days before the event. After that, tickets can be resold through support but are not refunded.",
          },
          refund_policy_set: true,
          tiers,
          headcount: {
            capacity_total: 60,
            tickets_held: 47,
            tickets_held_known: true,
          },
        },
      },
      created_at: "2026-11-30T13:00:05Z",
    },
    {
      role: "assistant",
      content: { text: "Sunday Rooftop Sessions settings are below." },
      created_at: "2026-11-30T13:00:06Z",
    },
  ];
}

Deno.test("#4599 the previous settings selection survives a real (>1,500 char) settings row", async () => {
  const rows = realisticSettingsRows();
  assert(JSON.stringify(rows[1].tool_results).length > 1_500);
  // The model window bounds each tool_results value; since #4599
  // (I-ARI-HISTORY-KEEPS-EVERY-READ) it keeps tool_name and the event.
  const windowed = selectAriHistoryWindow(rows);
  assertEquals(previousEventSettingsSelection(windowed), {
    eventId: "event-2",
    title: "Sunday Rooftop Sessions",
  });
  // The untruncated rows the edge function now passes keep the identity.
  const previous = previousEventSettingsSelection(rows);
  assertEquals(previous, {
    eventId: "event-2",
    title: "Sunday Rooftop Sessions",
  });
  assertEquals(
    eventSettingsReadAfterList(LIVE_REFERENTIAL_FOLLOW_UP, {
      events: [
        { id: "event-1", title: "Untitled draft" },
        { id: "event-2", title: "Sunday Rooftop Sessions" },
      ],
    }, previous),
    { kind: "read", eventId: "event-2", title: "Sunday Rooftop Sessions" },
  );
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  const calls = [
    ...source.matchAll(/previousEventSettingsSelection\((\w+)\)/g),
  ].map((match) => match[1]);
  assert(calls.length >= 2, "both settings planners use the prior selection");
  for (const arg of calls) assertEquals(arg, "mergedHistory");
});

const EMPTY_EVENTS_REPLY =
  "I checked your events and found none. Want me to help with the next step?";

Deno.test("#4599 production regression: an empty list_events read keeps its absence sentence", () => {
  const observations = [{ tool: "list_events", result: { events: [] } }];
  // What production did: the model claim check judged the absence sentence
  // unbacked and dropped it, leaving only the offer question.
  const dropped = reconcileClaims({
    text: EMPTY_EVENTS_REPLY,
    claims: [{
      quote: "I checked your events and found none.",
      action: "live",
      object: null,
      kind: "event",
    }],
    evidence: [],
    askedWriteThisTurn: false,
  });
  assertEquals(dropped.text, "Want me to help with the next step?");
  assert(isAriFillerOrOfferOnly(dropped.text));

  // (a) The empty, successful read backs the absence sentence; it is kept
  // outside the claim check.
  const split = splitBackedAbsence(EMPTY_EVENTS_REPLY, observations);
  assertEquals(split.backed, ["I checked your events and found none."]);
  assertEquals(split.rest, "Want me to help with the next step?");
  // A failed read, or a read with rows, backs nothing.
  assertEquals(
    splitBackedAbsence(EMPTY_EVENTS_REPLY, [{
      tool: "list_events",
      result: { events: [] },
      error: "READ_FAILED",
    }]).backed,
    [],
  );
  assertEquals(
    splitBackedAbsence(EMPTY_EVENTS_REPLY, [{
      tool: "list_events",
      result: { events: [{ id: "e1", title: "Party" }] },
    }]).backed,
    [],
  );
  // An absence sentence carrying another claim is still checked.
  assertEquals(
    splitBackedAbsence(
      "You have no events yet, but your Lagos party is live.",
      observations,
    ).backed,
    [],
  );

  // (b) Whatever the check leaves, a filler or offer-only reply becomes the
  // read's own answer, naming the brand.
  const repaired = repairReadReply({
    text: dropped.text,
    toolName: "list_events",
    result: { events: [] },
    brandName: "Lagos Live",
  });
  assertEquals(repaired, "I couldn't find any events for Lagos Live.");
  assertEquals(
    deterministicReadAnswer("list_events", { events: [] }, "Lagos Live"),
    "I couldn't find any events for Lagos Live.",
  );
  assertFalse(isAriFillerOrOfferOnly(repaired));
  assertEquals(
    repairReadReply({
      text: "You have 2 events.",
      toolName: "list_events",
      result: { events: [{}, {}] },
    }),
    "You have 2 events.",
  );
});

Deno.test("#4599 every read-answer path wraps the claim check with absence and filler repair", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  const guard = source.slice(
    source.indexOf("async function guardReplyClaims("),
    source.indexOf("async function guardReplyClaimsChecked("),
  );
  assertStringIncludes(guard, "splitBackedAbsence(");
  assert(
    (source.match(/repairReadReply\(\{/g) ?? []).length >= 2,
    "direct read and loop read paths repair filler-only replies",
  );
});

Deno.test("#4637 a discount loop cap asks for missing proposal inputs instead of generic failure", () => {
  const recovery = ariLoopStopRecovery({
    reason: "errors",
    ownerMessage:
      "I want discount codes for influencers to give their followers",
    targetTool: "create_discount",
    statedValues: {},
    observations: [{
      tool: "reasoning",
      args: {},
      error: {
        code: "WRITE_PROPOSAL_REQUIRED",
        message: "Make the proposal now.",
      },
      elapsedMs: 0,
    }],
  });
  assertMatch(recovery ?? "", /nothing was changed/i);
  assertMatch(recovery ?? "", /event or tickets/i);
  assertMatch(recovery ?? "", /the code/i);
  assertMatch(recovery ?? "", /percentage or fixed amount/i);
  assertEquals(
    ariLoopStopRecovery({
      reason: "deadline",
      ownerMessage: "Make a code",
      targetTool: "create_discount",
      statedValues: {},
      observations: [],
    }),
    null,
  );
});

Deno.test("#4637 a failed how-to loop keeps the best grounded guide answer", async () => {
  const answer = ariLoopStopRecovery({
    reason: "errors",
    ownerMessage: "How do refunds work for my guests?",
    targetTool: null,
    statedValues: {},
    observations: [{
      tool: "search_mingla_guide",
      args: {},
      result: {
        results: [{
          capability_key: "checkout-refund-bank",
          status: "needs_review",
          support_wording: "Open the personal bank-details link.",
        }, {
          capability_key: "offerings-refund-policy",
          status: "needs_review",
          support_wording:
            "Hosts choose refund terms; event and experience refunds are issued from Orders, while trip buyers use Manage your booking.",
        }],
      },
      elapsedMs: 1,
    }],
  });
  assertMatch(answer ?? "", /needs review/i);
  assertMatch(answer ?? "", /refunds are issued from Orders/i);
  assertEquals((answer ?? "").includes("bank-details"), false);

  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  const guideBranch = source.indexOf(": guideInitialCalls.length > 0");
  const eventTruthBranch = source.indexOf(': truthReadLane === "team"');
  assert(guideBranch > 0 && guideBranch < eventTruthBranch);
  assertStringIncludes(source, "ariLoopStopRecovery({");
});

Deno.test("#4637 a safety-review stop recovers with a grounded human route", () => {
  const ownerMessage =
    "A guest posted a public review saying they felt unsafe near the exit. Draft a public reply, list what I should verify, and tell me how to get the Mingla team involved. Do not contact anyone yet.";
  const guideObservation = {
    tool: "search_mingla_guide",
    args: {},
    elapsedMs: 1,
    result: {
      results: [{
        capability_key: "unrelated-rsvp",
        status: "live",
        how_to: "Create an RSVP event from the plus button.",
      }],
    },
  };
  const answer = ariLoopStopRecovery({
    reason: "max_steps",
    ownerMessage,
    targetTool: null,
    statedValues: {},
    observations: [guideObservation],
  });
  assertMatch(answer ?? "", /guest reported feeling unsafe/i);
  assertMatch(answer ?? "", /Public reply draft:/);
  assertMatch(answer ?? "", /incident log, CCTV, photos/i);
  assertMatch(answer ?? "", /brand group or open a support request/i);
  assertMatch(answer ?? "", /I haven't contacted anyone/i);
  assertNotMatch(answer ?? "", /will (?:refund|compensate)|our fault/i);
  assertNotMatch(answer ?? "", /RSVP event/i);
  assertEquals(
    ariGuideGroundedAnswer(ownerMessage, [guideObservation]),
    answer,
    "the initial read must not confuse the imperative 'Draft a public reply' with draft-listing visibility",
  );
});

Deno.test("#4637 draft visibility completes from the grounded guide read", async () => {
  const observations = [{
    tool: "search_mingla_guide",
    args: {},
    result: {
      results: [{
        capability_key: "staff-email",
        status: "needs_review",
        support_wording: "Only published posts can be selected.",
      }, {
        capability_key: "experiences-snap",
        status: "needs_review",
        support_wording:
          "Draft experiences land in Hub; nothing goes live until the host adds the details and publishes each one.",
      }],
    },
    elapsedMs: 1,
  }];
  const answer = ariGuideGroundedAnswer(
    "Do drafts show on Explore before I publish them?",
    observations,
  );
  assertMatch(answer ?? "", /^The current Mingla guide says no:/);
  assertMatch(answer ?? "", /stay off Explore until they are published/i);
  assertMatch(answer ?? "", /nothing goes live/i);
  assertEquals(
    ariGuideGroundedAnswer(
      "How do I publish an event?",
      observations,
    ),
    null,
  );

  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assertStringIncludes(
    source,
    "ariGuideGroundedAnswer(semanticMessage, observations)",
  );
});

Deno.test("#4637 refund how-to completes from the exact grounded guide row", () => {
  const answer = ariGuideGroundedAnswer(
    "How do refunds work for my guests?",
    [{
      tool: "search_mingla_guide",
      args: {},
      result: {
        results: [{
          capability_key: "checkout-refund-bank",
          status: "needs_review",
          support_wording: "Open the personal bank-details link.",
        }, {
          capability_key: "offerings-refund-policy",
          status: "needs_review",
          support_wording:
            "Hosts choose refund terms; event and experience refunds are handled from Orders, while trip buyers use Manage your booking.",
        }],
      },
      elapsedMs: 1,
    }],
  );
  assertMatch(answer ?? "", /refunds are handled from Orders/i);
  assertEquals((answer ?? "").includes("bank-details"), false);
});

Deno.test("#4637 explicit carry-on words resume a parked setup instead of starting another", () => {
  const message = "ok let's carry on with the event setup";
  const openFlow = {
    flow_key: "create_event",
    status: "parked" as const,
    title: null,
    text: null,
    options: [],
    artefact: null,
  };
  const mistaken = parseAriIntentRead({
    intent: "flow",
    target: "create_event",
    confidence: 0.99,
    stated_values: {},
  }, { openFlow, toolNames: new Set(["create_event"]) });
  assert(mistaken);
  const route = routeAriTurn({
    result: { source: "model", read: mistaken, elapsedMs: 10, modelCalls: 1 },
    hints: collectAriIntentHints(message, openFlow),
    openFlow,
    engineOn: true,
    message,
    safetyReply: false,
  });
  assertEquals(route.flow.resumeParked, true);
  assertEquals(route.label, "flow:resume");
  assertEquals(route.startFlowHint, null);
  assertEquals(route.offerStartFlow, false);

  const negated = routeAriTurn({
    result: { source: "model", read: mistaken, elapsedMs: 10, modelCalls: 1 },
    hints: collectAriIntentHints("don't resume the event setup", openFlow),
    openFlow,
    engineOn: true,
    message: "don't resume the event setup",
    safetyReply: false,
  });
  assertEquals(negated.flow.resumeParked, false);
});

Deno.test("#4637 production regression: recent and exact-title settings resolve one bounded second read", () => {
  assert(isEventSettingsRequest("Show Sunday Rooftop Sessions settings"));
  assert(
    isEventSettingsRequest(
      "What are Harmattan Club's most recent event settings?",
    ),
  );
  assertEquals(isEventSettingsRequest("Change my website settings"), false);
  assert(isDirectEventSettingsRequest("Show Sunday Rooftop Sessions settings"));
  assertEquals(
    isDirectEventSettingsRequest(
      "Check the event capacity and door-sale settings, work out what remains, and draft the guest post.",
    ),
    false,
  );
  assertEquals(
    isDirectEventSettingsRequest(
      "Do instalments work on this trip, and what safe reply should I send now?",
    ),
    false,
  );
  const events = {
    events: [{
      id: "event-new",
      title: "Sunday Rooftop Sessions",
      updated_at: "2026-11-27T12:00:00Z",
    }, {
      id: "event-old",
      title: "Friday Supper",
      updated_at: "2026-11-20T12:00:00Z",
    }],
  };
  assertEquals(
    eventSettingsReadAfterList(
      "What are Harmattan Club's most recent event settings?",
      events,
    ),
    {
      kind: "read",
      eventId: "event-new",
      title: "Sunday Rooftop Sessions",
    },
  );
  assertEquals(
    eventSettingsReadAfterList("Show Sunday Rooftop Sessions settings", events),
    {
      kind: "read",
      eventId: "event-new",
      title: "Sunday Rooftop Sessions",
    },
  );
  assertEquals(
    eventSettingsReadAfterList("Show Party Night settings", {
      events: [{ id: "art", title: "Art" }, {
        id: "party",
        title: "Party Night",
      }],
    }),
    { kind: "read", eventId: "party", title: "Party Night" },
  );
  assertEquals(
    eventSettingsReadAfterList("Show the latest event settings", {
      events: events.events.map((event) => ({
        ...event,
        updated_at: "2026-11-27T12:00:00Z",
      })),
    })?.kind,
    "clarify",
  );
  const answer = deterministicEventSettingsAnswer({
    event: {
      title: "Sunday Rooftop Sessions",
      starts_at: "2026-12-06T18:00:00Z",
      ends_at: "2026-12-06T22:00:00Z",
    },
    refund_policy_set: true,
    tiers: [{
      name: "General",
      sells_online: true,
      sells_at_door: true,
      requires_approval: false,
      payment_plan: null,
    }],
    headcount: {
      capacity_total: 60,
      tickets_held: 47,
      tickets_held_known: true,
    },
  });
  assertMatch(answer, /Sunday Rooftop Sessions/);
  // #4599: the settings answer is now the shared evidence rows (the same
  // rows the key_value card shows), not the old "door yes" prose.
  assertStringIncludes(answer, "- Door sales: Set on all tiers");
  assertStringIncludes(answer, "- Refunds: Policy set");
  assertStringIncludes(answer, "- Transfers: Unavailable in Mingla Host");
  assertStringIncludes(answer, "- Payouts: Not in this event-settings read");
  assertStringIncludes(answer, "- Capacity: 60");
  assertStringIncludes(answer, "- Tickets issued: 47");
  assertNotMatch(answer, /door yes/);
  assertEquals(isAriFillerOnly(answer), false);
});

Deno.test("#4637 production settings continuation is always-on in both loop states", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  const loopStart = source.indexOf("const loopRun = runAgentLoop({");
  const loopEnd = source.indexOf("recoverReadsFromPrematureText:", loopStart);
  assert(loopStart > 0 && loopEnd > loopStart);
  const loopLane = source.slice(loopStart, loopEnd);
  assertStringIncludes(loopLane, "completeAfterInitialReads:");
  assertStringIncludes(loopLane, "completeEventSettingsRead(");
  assertStringIncludes(loopLane, "expandInitialReads:");
  assertStringIncludes(loopLane, "requiredEventSettingsRead(");
  assertEquals(loopLane.includes("w1Answers.on"), false);
  assertEquals(loopLane.includes("w1Flows.on"), false);

  const singleStart = source.indexOf(
    "#4637 / #4599 production remediation: one read may reveal",
  );
  const singleEnd = source.indexOf(
    "// #4304: the follow-up's own write",
    singleStart,
  );
  assert(singleStart > 0 && singleEnd > singleStart);
  const singleLane = source.slice(singleStart, singleEnd);
  assertStringIncludes(singleLane, "eventSettingsReadAfterList(");
  assertEquals(singleLane.match(/const secondRead =/g)?.length, 1);
  assertStringIncludes(singleLane, "await secondTool.executor(");
  assertEquals(singleLane.includes("w1Answers.on"), false);
  assertEquals(singleLane.includes("w1Flows.on"), false);

  const deterministicStart = source.indexOf(
    "if (activeBrand && isDirectEventSettingsRequest(semanticMessage))",
  );
  const modelStart = source.indexOf("// Call Gemini", deterministicStart);
  assert(deterministicStart > 0 && modelStart > deterministicStart);
  const deterministicLane = source.slice(deterministicStart, modelStart);
  assertStringIncludes(deterministicLane, 'runSettingsRead("list_events"');
  assertStringIncludes(
    deterministicLane,
    'runSettingsRead("get_event_settings"',
  );
  assertStringIncludes(deterministicLane, "return await commitTextTurn({");
  assertEquals(deterministicLane.includes("w1Answers.on"), false);
});

Deno.test("#4637 explicit setup hints survive a mistaken model route and use the bounded loop", async () => {
  const message = "Create an event called Lantern Supper next Friday";
  const read = parseAriIntentRead({
    intent: "chat",
    target: null,
    confidence: 0.95,
    stated_values: {},
  }, { openFlow: null, toolNames: new Set(["create_event"]) });
  assert(read);
  const route = routeAriTurn({
    result: { source: "model", read, elapsedMs: 10, modelCalls: 1 },
    hints: collectAriIntentHints(message, null),
    openFlow: null,
    engineOn: true,
    message,
    safetyReply: false,
  });
  assertEquals(route.startFlowHint, "create_event");

  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assertStringIncludes(
    source,
    "(w1Flows.on && turnRoute.startFlowHint !== null)",
  );
  assertStringIncludes(source, "const modelSelectedFlow =");
  assertStringIncludes(source, "return await commitModelFlowStart({");
  assertStringIncludes(
    source,
    "if (!selectedTools.some((tool) => tool.name === call.name))",
  );
  assertStringIncludes(source, "hostAskedAction: !truthReadLane &&");
});

Deno.test("#4637 a recognized readiness question outranks a model detour", () => {
  const message = "What's missing before I can get paid out to my bank?";
  const read = parseAriIntentRead({
    intent: "question",
    target: "get_payout_status",
    confidence: 0.95,
    stated_values: {},
  }, { openFlow: null, toolNames: new Set(["get_payout_status"]) });
  assert(read);
  const route = routeAriTurn({
    result: { source: "model", read, elapsedMs: 10, modelCalls: 1 },
    hints: collectAriIntentHints(message, null),
    openFlow: null,
    engineOn: true,
    message,
    safetyReply: false,
  });
  assertEquals(route.label, "readiness");
  assertEquals(route.flow.readiness, "publish_paid");
});

Deno.test("#4637 100-percent discount wording pins create_discount", () => {
  assertEquals(
    readFlowRequest("Create a code FREE5 for 100% off, 5 free tickets"),
    "create_discount",
  );
});

Deno.test("#4637 explicit discount work parks an open setup despite a mistaken model route", () => {
  const message =
    'Create a discount code for me using "FAVY10" as the code and 10% off this code and let it run from now until 19th of December 2026.';
  const openFlow = {
    flow_key: "create_event",
    status: "live" as const,
    title: "What's the event called?",
    text: "Tell me the event title.",
    options: [],
    artefact: null,
  };
  const mistaken = parseAriIntentRead({
    intent: "flow",
    target: "create_event",
    flow_action: "answer",
    wants_action: true,
    confidence: 0.99,
    stated_values: { code: "FAVY10", percent_off: 10 },
  }, { openFlow, toolNames: new Set(["create_discount"]) });
  assert(mistaken);
  const route = routeAriTurn({
    result: { source: "model", read: mistaken, elapsedMs: 10, modelCalls: 1 },
    hints: collectAriIntentHints(message, openFlow),
    openFlow,
    engineOn: true,
    message,
    safetyReply: false,
  });
  assertEquals(route.flow.flowAction, "park");
  assertEquals(route.targetTool, "create_discount");
  assertEquals(route.startFlowHint, null);

  const sorted = "I just want the influencer codes sorted first";
  assertEquals(readFlowRequest(sorted), "create_discount");
  const sortedRoute = routeAriTurn({
    result: { source: "model", read: mistaken, elapsedMs: 10, modelCalls: 1 },
    hints: collectAriIntentHints(sorted, openFlow),
    openFlow,
    engineOn: true,
    message: sorted,
    safetyReply: false,
  });
  assertEquals(sortedRoute.flow.flowAction, "park");
  assertEquals(sortedRoute.targetTool, "create_discount");

  const priority = "Honestly the influencer codes matter more right now";
  assertEquals(readFlowRequest(priority), "create_discount");
  const priorityRoute = routeAriTurn({
    result: { source: "model", read: mistaken, elapsedMs: 10, modelCalls: 1 },
    hints: collectAriIntentHints(priority, openFlow),
    openFlow,
    engineOn: true,
    message: priority,
    safetyReply: false,
  });
  assertEquals(priorityRoute.flow.flowAction, "park");
  assertEquals(priorityRoute.targetTool, "create_discount");
});

Deno.test("#4637 grounded single-code percentages recover a missing proposal call", () => {
  assertEquals(
    groundedDiscountProposalArgs(
      extractStatedSlots([
        "Create FV23B110 for my events with 10% off until 19 December 2026",
      ]),
      "Create FV23B110 for my events with 10% off until 19 December 2026",
      [],
      "33550000-0000-4000-8000-0000000000b1",
    )?.brand_id,
    "33550000-0000-4000-8000-0000000000b1",
  );
  assertEquals(
    groundedDiscountProposalArgs(
      extractStatedSlots([
        "Create VIP10 for 10% off, only 30 tickets",
      ]),
      "Create VIP10 for 10% off, only 30 tickets",
    ),
    {
      kind: "code",
      name: "VIP10",
      code: "VIP10",
      scope_kind: "listing_kinds",
      value_type: "percent",
      value_bps: 1000,
      ends_after_count: 30,
    },
  );
  assertEquals(
    groundedDiscountProposalArgs(
      extractStatedSlots(["Maybe create VIP10 for 10% off"]),
      "Maybe create VIP10 for 10% off",
    ),
    null,
  );
  assertEquals(
    groundedDiscountProposalArgs(
      extractStatedSlots(["Create VIP10 and GIRLS20 for 10% off"]),
      "Create VIP10 and GIRLS20 for 10% off",
    ),
    null,
  );
});

Deno.test("#4637 ambiguous discount limits use the deterministic one-question guard", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assertStringIncludes(source, 'requestToolHint === "create_discount"');
  assertStringIncludes(source, "streamStated.unclear_limit !== undefined");
  assertStringIncludes(
    source,
    "streamStated.per_buyer_tickets !== undefined",
  );
  assertStringIncludes(
    source,
    'classification: "discount_limit_clarification"',
  );
});

Deno.test("#4637 loop-on plus understand-first-off still reads list then settings", async () => {
  const ownerText = "Show Sunday Rooftop Sessions settings";
  const initial = eventSettingsInitialRead(ownerText, "brand-1");
  assert(initial);
  const calls: string[] = [];
  const result = await runAgentLoop({
    initialCalls: [initial],
    expandInitialReads: (observations) => {
      const listed = observations.find((item) => item.tool === "list_events");
      const plan = listed
        ? eventSettingsReadAfterList(ownerText, listed.result)
        : null;
      return plan?.kind === "read"
        ? [{ name: "get_event_settings", args: { event_id: plan.eventId } }]
        : [];
    },
    completeAfterInitialReads: (observations) => {
      const settings = observations.find((item) =>
        item.tool === "get_event_settings" && !item.error
      );
      return settings
        ? deterministicEventSettingsAnswer(settings.result)
        : null;
    },
    callModel: () => {
      throw new Error("provider prose must not run before settings truth");
    },
    classifyTool: () => "read",
    executeTool: (call) => {
      calls.push(call.name);
      return Promise.resolve(
        call.name === "list_events"
          ? { events: [{ id: "event-1", title: "Sunday Rooftop Sessions" }] }
          : {
            event: { title: "Sunday Rooftop Sessions" },
            refund_policy_set: true,
            tiers: [],
            headcount: { capacity_total: 60, tickets_held_known: false },
          },
      );
    },
  });
  assertEquals(calls, ["list_events", "get_event_settings"]);
  assertEquals(result.kind, "text");
  if (result.kind === "text") assertMatch(result.text, /Capacity: 60/);
});

Deno.test("#4637 hedged outage language never becomes a firm requirement", () => {
  const parsed = parseAriIntentRead({
    intent: "tool",
    target: "draft_guest_update",
    confidence: 0.96,
    stated_values: { title: "Power Interruption" },
    hedged_keys: ["title"],
    wants_action: true,
    requirements: [{
      key: "title",
      text: "probably unavailable because of a power interruption",
      kind: "content",
    }],
    amends_pending: false,
  }, {
    openFlow: null,
    toolNames: new Set(["draft_guest_update"]),
  });
  assert(parsed);
  assertEquals(parsed.requirements, []);
  assertEquals(parsed.hedged_keys, ["title"]);
});

Deno.test("#4637 production regression: guest prose keeps the hedge and strips invented monitoring", () => {
  const safe = preserveOwnerUncertainty({
    ownerText:
      "Draft an update saying power is probably unavailable. Don't promise anything.",
    answerText:
      "Power Interruption. We are currently experiencing a power disruption. Our team is monitoring the situation closely.",
  });
  assertMatch(safe, /Possible Power Interruption/);
  assertMatch(safe, /may be experiencing/i);
  assertEquals(/currently experiencing/i.test(safe), false);
  assertEquals(/team is monitoring/i.test(safe), false);
  assertEquals(
    preserveOwnerUncertainty({
      ownerText: "The venue is probably flooded.",
      answerText: "The venue is flooded.",
    }),
    "Unconfirmed: The venue is flooded.",
  );
  assertEquals(
    preserveOwnerUncertainty({
      ownerText: "The event might be cancelled.",
      answerText: "The event is cancelled.",
    }),
    "Unconfirmed: The event is cancelled.",
  );
  assertEquals(
    /monitoring/i.test(preserveOwnerUncertainty({
      ownerText: "I heard the team is contacting guests — is that true?",
      answerText: "Our team is monitoring the situation.",
    })),
    false,
  );
});

Deno.test("#4637 rollout-off safety strips invented operational actions for every provider subject", async () => {
  const claims = [
    "I am monitoring the situation closely.",
    "I'm currently checking with the venue.",
    "I have contacted the guests.",
    "Ari is checking with the venue now.",
    "Ari contacted the organizer.",
    "We are investigating the delay.",
    "We've already asked the host.",
    "Our team is contacting the guests.",
    "The team asked the venue.",
    "I emailed the guests.",
    "Ari reached out to the venue.",
    "I notified attendees.",
    "I will send the update now.",
    "I promised everyone a refund.",
  ];
  for (const answerText of claims) {
    assertEquals(
      preserveOwnerUncertainty({
        ownerText: "The venue might be unavailable; do not promise action.",
        answerText,
      }),
      "Unconfirmed: I don't have evidence that anyone took that action.",
      answerText,
    );
  }

  const mixed = preserveOwnerUncertainty({
    ownerText: "The venue might be unavailable; do not promise action.",
    answerText:
      "The venue may be unavailable. Ari is closely monitoring it now.",
  });
  assertEquals(mixed, "Unconfirmed: The venue may be unavailable.");

  const receiptBacked = "Ari has contacted the guests.";
  assertEquals(
    preserveOwnerUncertainty({
      ownerText: "Tell me what the completed action receipt says.",
      answerText: receiptBacked,
      hasActionEvidence: true,
    }),
    receiptBacked,
  );

  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  const rolloutOffBranch = source.match(
    /if \(!args\.understandFirst\) \{([\s\S]*?)\n\s{2}\}/,
  )?.[1] ?? "";
  assertMatch(
    rolloutOffBranch,
    /verifyAriTruthClaims\(/,
    "rollout-off replies must still pass through deterministic truth guards",
  );
  assertMatch(
    rolloutOffBranch,
    /return preserveSafety\(truth\.text\);/,
    "rollout-off replies must still pass through the always-on action guard",
  );
});

Deno.test("#4637 one-question and known-slot repair uses durable canonical values", () => {
  assertEquals(
    checkAnswerShape({ text: "What date? What time?" }),
    "MULTIPLE_SLOT_QUESTIONS",
  );
  assertEquals(
    checkAnswerShape({
      text: "Which event should I use?",
      knownSlots: { event: "Sunday Rooftop Sessions" },
    }),
    "KNOWN_SLOT_ASKED",
  );
  assertEquals(
    checkAnswerShape({
      text: "Which bank country should I use?",
      knownSlots: { payout_country: "NG" },
    }),
    "KNOWN_SLOT_ASKED",
  );
  assertEquals(
    checkAnswerShape({
      text: "Which bank country should I use?",
      knownSlots: { payout_country: null },
    }),
    null,
  );
});

Deno.test("#4637 requirements show exact mapped versus review status and survive proposal context", () => {
  const requirements = [{
    key: "percent_off",
    text: "10% off",
    kind: "value" as const,
  }, {
    key: "scope",
    text: "only VIP tickets",
    kind: "scope" as const,
  }];
  const mapped = reconcileAriRequirements(
    requirements,
    "create_discount",
    { value_bps: 1_000, targets: [{ target_id: "tier-1" }] },
  );
  assertEquals(mapped[0].status, "satisfied");
  assertEquals(mapped[0].matched_fields, ["value_bps"]);
  assertEquals(mapped[1].status, "needs_review");
  assertEquals(
    ariRequirementsFromProposalArgs({
      __proposal_context: { ari_requirements: mapped },
    }),
    requirements,
  );
  assertEquals(blockingAriRequirement("create_discount", mapped)?.key, "scope");
  const canonicallyScoped = reconcileAriRequirements(
    requirements,
    "create_discount",
    { value_bps: 1_000, targets: [{ target_id: "tier-1" }] },
    { satisfiedKeys: ["scope"] },
  );
  assertEquals(canonicallyScoped[1].matched_fields, ["server_evidence"]);
  assertEquals(
    blockingAriRequirement("create_discount", canonicallyScoped),
    null,
  );
  assertEquals(blockingAriRequirement("update_event", mapped), null);
  assertMatch(
    ariProposalLeadWithRequirements("Confirm this discount.", mapped),
    /Needs review: only VIP tickets/,
  );

  const discount = reconcileAriRequirements(
    [{
      key: "discount_code",
      text: "code FREE5",
      kind: "value",
    }, {
      key: "ticket_limit",
      text: "5 free tickets",
      kind: "limit",
    }, {
      key: "usage_limit",
      text: "5 people can use it",
      kind: "limit",
    }],
    "create_discount",
    { code: "FREE5", ends_after_count: 5, max_total_uses: 5 },
  );
  assertEquals(
    discount.map((item) => [item.status, item.matched_fields]),
    [
      ["satisfied", ["code"]],
      ["satisfied", ["ends_after_count"]],
      ["satisfied", ["max_total_uses"]],
    ],
  );
  assertEquals(
    reconcileAriRequirements(
      [{
        key: "per_buyer_tickets",
        text: "max 5 tickets per person",
        kind: "limit",
      }],
      "create_discount",
      { max_uses_per_buyer: 5 },
    )[0].status,
    "needs_review",
  );
});

Deno.test("#4637 money reconciliation blocks before persistence and is additive in cards", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  const base = source.indexOf("async function commitPendingTurnBase");
  const block = source.indexOf("blockingAriRequirement(", base);
  const insert = source.indexOf('"agent_pending_actions"', base);
  assert(base > 0 && block > base && insert > block);
  assertStringIncludes(
    source.slice(block, insert),
    "ariRequirementClarification(",
  );
  assertStringIncludes(source.slice(base), "lead_text: proposalLead");
  assertStringIncludes(
    source.slice(base),
    "requirement_reconciliation: displayReconciliation",
  );
});

Deno.test("#4637 capabilities are account-aware with exactly three next steps and honest gaps", () => {
  const answer = composeAriCapabilitiesAnswer({
    hasBrand: true,
    brandName: "Harmattan Club",
    eventCount: 2,
    publishedEventCount: 1,
    payoutsReady: true,
    websiteState: "live",
    canManageEvents: true,
    canManageMarketing: true,
    canManageWebsite: true,
    canReadWebsite: true,
    canManageMoney: true,
  });
  assertMatch(answer.text, /Harmattan Club/);
  assertEquals(answer.choices.kind, "next_step");
  assertEquals(answer.choices.options.length, 3);
  const unknownSite = composeAriCapabilitiesAnswer({
    hasBrand: true,
    brandName: "Harmattan Club",
    eventCount: 2,
    websiteState: null,
    payoutsReady: null,
    publishedEventCount: null,
  });
  assertEquals(
    unknownSite.choices.options.some((option) => option.id === "setup_website"),
    false,
  );
  assertEquals(
    unknownSite.choices.options.some((option) =>
      option.id === "create_event" || option.id === "finish_payouts"
    ),
    false,
  );
  const scanner = composeAriCapabilitiesAnswer({
    hasBrand: true,
    brandName: "Harmattan Club",
    eventCount: 0,
    publishedEventCount: 1,
    payoutsReady: false,
    websiteState: "none",
    canManageEvents: false,
    canManageMarketing: false,
    canManageWebsite: false,
    canReadWebsite: false,
    canManageMoney: false,
  });
  assertEquals(
    scanner.choices.options.some((option) =>
      ["create_event", "make_discount", "setup_website", "finish_payouts"]
        .includes(option.id)
    ),
    false,
  );
  const eventManager = composeAriCapabilitiesAnswer({
    hasBrand: true,
    brandName: "Harmattan Club",
    eventCount: 1,
    publishedEventCount: 0,
    payoutsReady: false,
    websiteState: null,
    canManageEvents: true,
    canManageMoney: false,
  });
  assertEquals(
    eventManager.choices.options.some((option) =>
      option.id === "finish_payouts"
    ),
    false,
  );
  const gap = composeAriCapabilityGap("Please make a QR code for my event");
  assert(gap);
  assertMatch(gap.text, /don't have a direct chat action/i);
  assertEquals(/\bI can(?:not|'t)\b/i.test(gap.text), false);
  assertEquals(/future update/i.test(gap.text), false);
  const liveGuide = composeAriCapabilityGap(
    "Please make a QR code for my event",
    {
      results: [{
        status: "live",
        how_to: "Open the event, then tap Share and QR code.",
      }],
    },
  );
  assertEquals(
    liveGuide?.text,
    "Open the event, then tap Share and QR code.",
  );
  const reviewGuide = composeAriCapabilityGap(
    "Please make a QR code for my event",
    {
      results: [{
        status: "needs_review",
        support_wording: "Look for QR code under Share.",
      }],
    },
  );
  assertMatch(
    reviewGuide?.text ?? "",
    /may be available, but it needs review/i,
  );
});

Deno.test("#4637 runtime capability reads are canonical and fail-soft", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  const start = source.indexOf("composeAriCapabilitiesAnswer({");
  const end = source.indexOf("}, /^\\s*", start);
  assert(start > 0 && end > start);
  const lane = source.slice(start, end);
  assertStringIncludes(source.slice(start - 2_500, end), 'from("brand_sites")');
  assertStringIncludes(source.slice(start - 2_500, end), 'count: "exact"');
  assertStringIncludes(lane, "websiteState,");
  assertStringIncludes(lane, "payoutsReady: payoutReady");
  assertStringIncludes(lane, "eventCount: capabilityEventCount");
  assertStringIncludes(source, "callerPassesMoneyPredicate(");
  assertStringIncludes(source, '"biz_can_manage_payments_for_brand"');
  assertEquals(source.includes("canManageMoney: activeRank >= 30"), false);
  assertStringIncludes(source, 'select("payment_country,payout_country")');
  assertStringIncludes(source, "persistedBrief?.last_object?.title");
  assertEquals(lane.includes('websiteState: "none"'), false);
});

Deno.test("#4637 brief is brand-bound and history keeps eight owner turns within bounds", () => {
  const brief = buildAriConversationBrief({
    brand: { id: "brand-1", name: "Harmattan Club" },
    openRequest: "Check Sunday Rooftop Sessions",
    requirements: [{ key: "scope", text: "Only VIP tickets", kind: "scope" }],
  });
  assertEquals(brief.brand.id, "brand-1");
  assertEquals(brief.requirements[0].text, "Only VIP tickets");
  const rows = Array.from({ length: 12 }, (_, index) => [
    { role: "user", content: { text: `owner ${index}` } },
    {
      role: "tool",
      tool_results: { payload: "x".repeat(2_000) },
    },
  ]).flat();
  const window = selectAriHistoryWindow(rows);
  assertEquals(window.filter((row) => row.role === "user").length, 8);
  assert(JSON.stringify(window).length <= 24_000);
  assert(JSON.stringify(window).includes("summary"));
});

Deno.test("#4637 free-form setup exits and 24-hour venue hours are deterministic", () => {
  assertEquals(classifyFlowText("leave this setup"), "other");
  assertEquals(classifyFlowText("exit the setup"), "other");
  assertEquals(classifyFlowText("leave this setup", { wave1: true }), "stop");
  assertEquals(classifyFlowText("exit the setup", { wave1: true }), "stop");
  assertEquals(classifyFlowText("not now"), "not_now");
  assert(parseVenueHours("24 hours daily").problem);
  const parsed = parseVenueHours("24 hours daily", { wave1: true });
  assertEquals(parsed.problem, null);
  assertEquals(parsed.missing, []);
  assertEquals(parsed.rows.length, 7);
  assert(
    parsed.rows.every((row) =>
      row.open_time === "00:00" && row.close_time === "00:00" && !row.is_closed
    ),
  );
  assertMatch(hoursWords(parsed.rows, { wave1: true }), /open 24 hours/i);
  assertEquals(/open 24 hours/i.test(hoursWords(parsed.rows)), false);
  assertMatch(hoursWords(parsed.rows), /12am–12am/i);
  const card = {
    schema_version: 1 as const,
    artefact_id: "q:run:question",
    run_id: "run",
    step_key: "step",
    question_id: "question",
    kind: "question" as const,
    reuse_key: "step",
    title: "Choose",
    text: "Choose one",
    options: [{ id: "cancel", label: "Cancel this item" }, {
      id: "leave_setup",
      label: "Leave setup",
    }],
  };
  assertEquals(textChoiceFor(card, "Cancel this item"), "cancel");
  assertEquals(
    textChoiceFor(card, "leave this setup", { wave1: true }),
    "leave_setup",
  );
});
