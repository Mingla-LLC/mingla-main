// MINGLA-INVARIANT: I-ARI-EVENT-READ-MATCHES-NAMED-EVENT | issue #4599 | An event-scoped read never silently moves to another event: it runs as the model asked unless its event is not referred to and exactly one other event is clearly named (whole title or two meaningful title words), when Ari asks "Did you mean X?" and only the host's "yes" reads X; the model's prompt lists every event the host's words refer to with its id, and the reply names the event the data came from.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  ARI_EVENT_CHOICE_REQUIRED,
  type AriBrandEvent,
  ariConfirmedEventChoice,
  type AriEventChoicePayload,
  ariOfferingsWithNamedEvents,
  ariReplyNamesEvent,
  verifyAriEventScopedRead,
  wrapAriEventScopedTool,
} from "../ariNamedEventBinding.ts";
import {
  buildSystemPrompt,
  type OfferingSummary,
} from "../agentSystemPrompt.ts";
import { type AgentTool, ToolError } from "../agentToolHelpers.ts";
import { deterministicReadAnswer, repairReadReply } from "../ariAnswerShape.ts";
import { selectAriHistoryWindow } from "../ariConversationBrief.ts";

// Harmattan Club's non-deleted events on 30 Nov 2026 (production, read-only).
const LIVE_PAYMENT_TEST = "62135e70-9d1d-4fb9-a5b3-2827f703c9fb";
const DETTY = "97150470-b078-49b9-b724-6d294b2c7aea";
const SUNDAY = "4ee0d573-27d1-4e2f-8819-1194facf7631";
const NIGHTS = "fdd47441-2d30-427a-bc1f-e033d44b588d";
const AMAPIANO = "f9f40b42-51e2-4ea0-bf20-244e22b9edbe";
const HIGHLIFE = "206b4682-939e-4cf3-bc62-131848e35164";
const MEMBERS = "6efa617e-d4bd-4389-909d-be9db1763a75";
const MEMBERS_NOV = "a0b5a694-287d-4400-b3e1-c2891dab1600";
const UNTITLED_1 = "2d59859c-5a2f-4939-93d0-a46f25b010c6";
const CAPTURE_TRIP = "6aeec0af-4798-46c6-be5f-5d032119d670";
const BUNNY = "4dc996c8-47f8-4d13-a491-c661c53b94da";
const BRAND = "Harmattan Club";
const HARMATTAN_EVENTS: AriBrandEvent[] = [
  { id: LIVE_PAYMENT_TEST, title: "Live payment test (team only)" },
  { id: CAPTURE_TRIP, title: "4420 capture trip" },
  { id: "74ba4bb2-5186-4753-ae16-ecfc9dadec66", title: "4420 capture ex" },
  { id: "18a114f4-bdd1-4388-8b92-bbea88eb9b38", title: "4420 capture rsvp" },
  { id: "764ac965-460d-43b1-9f3f-5527a69bcf2a", title: "4420 capture event" },
  { id: UNTITLED_1, title: "Untitled draft" },
  { id: "0eb45f4c-ffde-4348-86b8-aba56c52be06", title: "Untitled draft" },
  {
    id: "97a63673-3b6f-4780-a01d-c4a71d040d3e",
    title: "ISSUE 3040 Fresh 60s Upload — 2026-10-19",
  },
  {
    id: "8ed7eb66-be37-4426-9925-4f06811406e8",
    title: "ISSUE 3040 Fresh 30s Upload — 2026-10-19",
  },
  {
    id: "43228da3-cc9a-43d0-8cc4-d75ef070ce85",
    title: "ISSUE 3040 Fresh Upload Matrix — 2026-10-19",
  },
  { id: BUNNY, title: "ISSUE 3040 Bunny Certification — 2026-10-18" },
  { id: SUNDAY, title: "Sunday Rooftop Sessions" },
  { id: MEMBERS_NOV, title: "Members' Table: November" },
  { id: HIGHLIFE, title: "Highlife Live: Room + Stream" },
  { id: MEMBERS, title: "Members’ Table" },
  { id: AMAPIANO, title: "Amapiano Live" },
  { id: DETTY, title: "Detty December Weekend" },
  { id: NIGHTS, title: "Harmattan Nights vol. 1" },
];

/** Orders per event, as get_event_order_reconciliation would read them. */
const SALES: Record<string, { sold_count: number; net: number }> = {
  [LIVE_PAYMENT_TEST]: { sold_count: 4, net: 30000 },
  [DETTY]: { sold_count: 2, net: 1_000_000 },
  [SUNDAY]: { sold_count: 2, net: 500_000 },
};

function salesTool(calls: string[]): AgentTool {
  return {
    name: "get_event_order_reconciliation",
    description: "test",
    parameters: {},
    requiredRole: "finance_manager",
    resource: "event",
    executor: (args) => {
      const id = String(args.event_id);
      calls.push(id);
      const sales = SALES[id] ?? { sold_count: 0, net: 0 };
      return Promise.resolve({
        event_id: id,
        sold_count: sales.sold_count,
        net_revenue_cents_by_currency: { NGN: sales.net },
      });
    },
  } as AgentTool;
}

const CLIENT = {} as SupabaseClient;

function wrapped(
  ownerText: string,
  calls: string[],
  options: {
    confirmedEventId?: string | null;
    onChoice?: (choice: AriEventChoicePayload) => void;
  } = {},
): AgentTool {
  const tool = wrapAriEventScopedTool(salesTool(calls), {
    ownerText,
    confirmedEventId: options.confirmedEventId ?? null,
    onChoice: options.onChoice,
    loadBrandEvents: () =>
      Promise.resolve({ brandName: BRAND, events: HARMATTAN_EVENTS }),
  });
  assert(tool);
  return tool;
}

Deno.test("#4599 production shape: the wrong event is never read; Ari asks, and the host's yes reads Detty", async () => {
  const calls: string[] = [];
  let stored: AriEventChoicePayload | null = null;
  const ask = wrapped(
    "How many tickets has Detty December Weekend sold?",
    calls,
    { onChoice: (choice) => (stored = choice) },
  );
  // The model passed Live payment test's id, exactly as in production.
  const error = await assertRejects(
    () => ask.executor({ event_id: LIVE_PAYMENT_TEST }, CLIENT, "user-1"),
    ToolError,
  );
  assertEquals((error as ToolError).code, ARI_EVENT_CHOICE_REQUIRED);
  assertEquals(
    (error as ToolError).message,
    "Did you mean Detty December Weekend?",
  );
  assertEquals(calls, [], "no read runs before the host confirms");
  assertEquals(stored, {
    v: 1,
    event_id: DETTY,
    title: "Detty December Weekend",
    tool_name: "get_event_order_reconciliation",
  });

  // Next turn: the stored choice rides on Ari's question; the host says yes.
  const history = [
    { role: "user", content: { text: "How many tickets has Detty…" } },
    {
      role: "assistant",
      content: {
        text: "Did you mean Detty December Weekend?",
        structured: { ari_event_choice: stored },
      },
    },
  ];
  for (
    const yes of ["yes", "Yep!", "correct", "yes please", "That's the one"]
  ) {
    assertEquals(ariConfirmedEventChoice(yes, history)?.event_id, DETTY, yes);
  }
  for (const other of ["no", "No, Amapiano Live", "yes and Amapiano too"]) {
    assertEquals(ariConfirmedEventChoice(other, history), null, other);
  }
  const confirmed = ariConfirmedEventChoice("yes", history);
  const yesTool = wrapped("yes", calls, {
    confirmedEventId: confirmed?.event_id,
  });
  // The model passes Live payment test's id again: the server reads Detty.
  const result = await yesTool.executor(
    { event_id: LIVE_PAYMENT_TEST },
    CLIENT,
    "user-1",
  ) as { event_id: string; sold_count: number; event_title: string };
  assertEquals(calls, [DETTY]);
  assertEquals(result.event_title, "Detty December Weekend");
  assertEquals(
    deterministicReadAnswer("get_event_order_reconciliation", result),
    "Detty December Weekend has sold 2 tickets (₦10,000 net), from its orders.",
  );
  assertEquals(
    repairReadReply({
      text: "It has sold 2 tickets so far.",
      toolName: "get_event_order_reconciliation",
      result,
    }),
    "Detty December Weekend: It has sold 2 tickets so far.",
  );
  // "yes" with no stored choice binds nothing.
  assertEquals(ariConfirmedEventChoice("yes", history.slice(0, 1)), null);
});

Deno.test("#4599 root fix: the prompt lists Detty December Weekend with its id in the production shape", () => {
  // The prompt's 12 newest offerings on 30 Nov (production order).
  const newest12 = [
    LIVE_PAYMENT_TEST,
    CAPTURE_TRIP,
    "74ba4bb2-5186-4753-ae16-ecfc9dadec66",
    "18a114f4-bdd1-4388-8b92-bbea88eb9b38",
    "764ac965-460d-43b1-9f3f-5527a69bcf2a",
    UNTITLED_1,
    "0eb45f4c-ffde-4348-86b8-aba56c52be06",
    "97a63673-3b6f-4780-a01d-c4a71d040d3e",
    "8ed7eb66-be37-4426-9925-4f06811406e8",
    "43228da3-cc9a-43d0-8cc4-d75ef070ce85",
    BUNNY,
    SUNDAY,
  ].map((id): OfferingSummary => {
    const event = HARMATTAN_EVENTS.find((row) => row.id === id);
    assert(event);
    return { id, title: event.title, kind: "event", status: "scheduled" };
  });
  assert(HARMATTAN_EVENTS.length >= 13);
  assert(!newest12.some((offering) => offering.id === DETTY));
  const offerings = ariOfferingsWithNamedEvents({
    offerings: newest12,
    brandEvents: HARMATTAN_EVENTS,
    ownerText: "How many tickets has Detty December Weekend sold?",
    brandName: BRAND,
    toOffering: (event): OfferingSummary => ({
      id: event.id,
      title: event.title,
      kind: "event",
      status: "scheduled",
    }),
  });
  const prompt = buildSystemPrompt(null, [], {
    injectStrictReminder: false,
    business: {
      brands: [],
      offerings,
      payoutReady: true,
      roleHint: "owner",
      conversationSummary: null,
    },
  });
  assertStringIncludes(prompt, `- ${DETTY} : "Detty December Weekend"`);
  // A one-word mention also gives the model the id (the guard does not act
  // on one word; the model must be able to).
  const oneWord = ariOfferingsWithNamedEvents({
    offerings: newest12,
    brandEvents: HARMATTAN_EVENTS,
    ownerText: "how many tickets has detty sold",
    brandName: BRAND,
    toOffering: (event): OfferingSummary => ({
      id: event.id,
      title: event.title,
      kind: "event",
      status: "scheduled",
    }),
  });
  assert(oneWord.some((offering) => offering.id === DETTY));
  // No event named: the list is unchanged.
  assertEquals(
    ariOfferingsWithNamedEvents({
      offerings: newest12,
      brandEvents: HARMATTAN_EVENTS,
      ownerText: "How are sales at Harmattan Club overall?",
      brandName: BRAND,
      toOffering: (event): OfferingSummary => ({
        id: event.id,
        title: event.title,
        kind: "event",
        status: "scheduled",
      }),
    }).length,
    12,
  );
});

Deno.test("#4599 no named event keeps the model's read and names its event", async () => {
  const calls: string[] = [];
  const tool = wrapped("How many tickets has my next event sold?", calls);
  const result = await tool.executor(
    { event_id: SUNDAY },
    CLIENT,
    "user-1",
  ) as { event_title: string };
  assertEquals(calls, [SUNDAY]);
  assertEquals(result.event_title, "Sunday Rooftop Sessions");
});

Deno.test("#4599 a read that is not event-scoped is untouched", () => {
  const tool = {
    ...salesTool([]),
    name: "list_events",
  } as AgentTool;
  assertEquals(
    wrapAriEventScopedTool(tool, {
      ownerText: "Detty December Weekend",
      loadBrandEvents: () =>
        Promise.resolve({ brandName: BRAND, events: HARMATTAN_EVENTS }),
    }),
    tool,
  );
});

/**
 * Retests 14–16 under verify-only. "run" = the model's id is read unchanged;
 * "ask:<id>" = no read, Ari asks "Did you mean <that event>?". Nothing ever
 * moves silently.
 */
const VERIFY_CASES: Array<[string, string, string]> = [
  // Production and its spellings.
  [
    "How many tickets has Detty December Weekend sold?",
    LIVE_PAYMENT_TEST,
    `ask:${DETTY}`,
  ],
  [
    "how many tickets has detty december sold",
    LIVE_PAYMENT_TEST,
    `ask:${DETTY}`,
  ],
  ["sales for Detty Dec?", LIVE_PAYMENT_TEST, `ask:${DETTY}`],
  ["HOW IS DETTY-DECEMBER WEEKEND DOING", SUNDAY, `ask:${DETTY}`],
  ["how many tickets has detty sold", LIVE_PAYMENT_TEST, "run"],
  ["How many tickets has Detty December Weekend sold?", DETTY, "run"],
  ["Harmattan Nights vol. 1 sales", LIVE_PAYMENT_TEST, `ask:${NIGHTS}`],
  ["Members' Table: November sales", MEMBERS, `ask:${MEMBERS_NOV}`],
  ["How did the bunny certification go?", SUNDAY, `ask:${BUNNY}`],
  ["Sunday rooftop sales?", AMAPIANO, `ask:${SUNDAY}`],
  // Retest 14: the brand name and one common word are never evidence.
  ["How are sales at Harmattan Club overall?", SUNDAY, "run"],
  ["Who's on the guest list at Harmattan Club tonight?", AMAPIANO, "run"],
  ["How is Harmattan doing?", SUNDAY, "run"],
  ["Xmas do sales? Only count paid tickets.", SUNDAY, "run"],
  ["How is the team social doing?", SUNDAY, "run"],
  ["Any payment issues on the staff party?", SUNDAY, "run"],
  ["Give me fresh numbers for the brunch", SUNDAY, "run"],
  ["Is the live stream selling?", SUNDAY, "run"],
  ["How many uploads did the test get?", SUNDAY, "run"],
  ["Is there an issue with the 30s video?", SUNDAY, "run"],
  ["how did the December weekend do?", AMAPIANO, "run"],
  ["How many tickets did we sell in December?", SUNDAY, "run"],
  ["4420 sales", CAPTURE_TRIP, "run"],
  ["How many tickets have we sold?", SUNDAY, "run"],
  ["How many has it sold?", DETTY, "run"],
  ["Book a table for the members night", SUNDAY, "run"],
  ["Harmattan Club rooftop sales?", SUNDAY, "run"],
  ["Check payment status for my rooftop event", SUNDAY, "run"],
  ["How is Members' Table selling?", MEMBERS, "run"],
  ["settings for Untitled draft", UNTITLED_1, "run"],
  ["settings for Untitled draft", SUNDAY, "run"],
  [
    "A guest wrote 'is Detty December Weekend sold out?' How is Amapiano Live selling?",
    AMAPIANO,
    "run",
  ],
  ["Compare Highlife and Amapiano ticket sales", SUNDAY, "run"],
  // Retest 15: corrections and one-word mentions.
  [
    "Sales for Amapiano Live, sorry I mean Detty December Weekend",
    AMAPIANO,
    "run",
  ],
  ["Not Amapiano Live, Detty December Weekend sales", AMAPIANO, "run"],
  ["How's Amapiano doing? Actually, Detty", AMAPIANO, "run"],
  [
    "How is Amapiano Live doing? It's actually bigger than Detty December Weekend.",
    AMAPIANO,
    "run",
  ],
  ["Rather than Detty, check Amapiano Live", AMAPIANO, "run"],
  ["The rooftop is wet tonight, how are sales?", AMAPIANO, "run"],
  ["Is the rooftop bar open tonight? How many tickets sold?", AMAPIANO, "run"],
  ["Highlife sales?", LIVE_PAYMENT_TEST, "run"],
  ["how is amapiano", LIVE_PAYMENT_TEST, "run"],
  ["rooftop sales for Amapiano", AMAPIANO, "run"],
  // Retest 16. "rooftop" refers to the read's own event, so it runs.
  [
    "Is Detty December Weekend sold out? No, I mean overall for Amapiano.",
    AMAPIANO,
    "run",
  ],
  ["Detty December Weekend has no sales yet, and Amapiano?", AMAPIANO, "run"],
  [
    "Actually, it's bigger than Detty December Weekend.",
    AMAPIANO,
    `ask:${DETTY}`,
  ],
  [
    "Sales for Amapiano Live. Actually, Detty December Weekend.",
    AMAPIANO,
    "run",
  ],
  ["No, Detty December Weekend.", AMAPIANO, `ask:${DETTY}`],
  ["The rooftop is wet. Detty December Weekend sales?", SUNDAY, "run"],
  [
    "Highlife was fun; how many tickets has Detty December Weekend sold?",
    LIVE_PAYMENT_TEST,
    `ask:${DETTY}`,
  ],
  ["No, I haven't checked. How is Amapiano Live?", AMAPIANO, "run"],
  ["I'd rather know Amapiano Live numbers", AMAPIANO, "run"],
];

Deno.test("#4599 verify-only: a read runs as asked or Ari asks; it never moves silently", () => {
  const failures: string[] = [];
  for (const [ownerText, modelId, expected] of VERIFY_CASES) {
    const verdict = verifyAriEventScopedRead({
      toolName: "get_event_order_reconciliation",
      args: { event_id: modelId },
      ownerText,
      brandEvents: HARMATTAN_EVENTS,
      brandName: BRAND,
    });
    const got = verdict.kind === "ask"
      ? `ask:${verdict.candidate.id}`
      : verdict.kind === "run"
      ? "run"
      : `moved:${String(verdict.args.event_id)}`;
    if (got !== expected) {
      failures.push(`${ownerText} -> ${got} (want ${expected})`);
    }
  }
  assertEquals(failures, []);
});

Deno.test("#4599 the history window keeps an earlier list_events read's ids and titles", () => {
  const listRow = {
    role: "tool",
    prompt_version: "tenant-v1",
    tool_results: {
      tool_name: "list_events",
      result: {
        // The six rows the production "List my events" read returned.
        events: HARMATTAN_EVENTS.filter((event) =>
          [UNTITLED_1, SUNDAY, LIVE_PAYMENT_TEST, DETTY, CAPTURE_TRIP].includes(
            event.id,
          ) || event.title === "4420 capture event"
        ).map((event) => ({
          ...event,
          city: "Lagos",
          status: "scheduled",
          location_text:
            "Harmattan Club · Ozumba Mbadiwe Rd 12, Lagos, Nigeria",
          cover: { url: "https://example.invalid/cover.jpg", type: "image" },
          tickets: { tickets_sold: 2, total_capacity: 255 },
        })),
      },
    },
  };
  assert(JSON.stringify(listRow.tool_results).length > 1_500);
  const [, windowed] = selectAriHistoryWindow([
    { role: "user", content: { text: "List my events" } },
    listRow,
  ]);
  const kept = windowed.tool_results as {
    tool_name?: string;
    result?: { events?: Array<{ id: string; title: string }> };
  };
  // Before #4599 this became { summary } with no tool_name, so the whole read
  // was dropped from the model's history.
  assertEquals(kept.tool_name, "list_events");
  assert(
    kept.result?.events?.some((event) =>
      event.id === DETTY && event.title === "Detty December Weekend"
    ),
  );
  assert(JSON.stringify(kept).length <= 1_500);
});

Deno.test("#4599 the reply names the event once and never glues onto a list or heading", () => {
  const result = { event_title: "Detty December Weekend", sold_count: 2 };
  assertEquals(
    ariReplyNamesEvent("* Sold: 2\n* Revenue: NGN 0", result),
    "Detty December Weekend\n\n* Sold: 2\n* Revenue: NGN 0",
  );
  assertEquals(
    ariReplyNamesEvent("## Ticket sales\nSold: 2", result),
    "Detty December Weekend\n\n## Ticket sales\nSold: 2",
  );
  assertEquals(
    ariReplyNamesEvent("1. Sold: 2", result),
    "Detty December Weekend\n\n1. Sold: 2",
  );
  for (
    const named of [
      "Detty December has sold 2 tickets.",
      "detty december weekend: 2 sold.",
      "**Detty** has sold 2 tickets.",
    ]
  ) assertEquals(ariReplyNamesEvent(named, result), named);
  assertEquals(
    ariReplyNamesEvent("You've sold 2 tickets so far.", result),
    "Detty December Weekend: You've sold 2 tickets so far.",
  );
});
