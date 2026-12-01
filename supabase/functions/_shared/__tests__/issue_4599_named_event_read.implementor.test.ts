// MINGLA-INVARIANT: I-ARI-EVENT-READ-MATCHES-NAMED-EVENT | issue #4599 | When the host names an event strongly (whole title, two meaningful title words, or one word only that title has; never the brand name or a common word), an event-scoped read runs only on that brand event, several strong matches get a which-event question, a correction binds the last named event, weak or no evidence keeps the model's id, and the reply names the event the data came from.

import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  ARI_EVENT_CHOICE_REQUIRED,
  type AriBrandEvent,
  ariReplyNamesEvent,
  bindAriEventScopedRead,
  wrapAriEventScopedTool,
} from "../ariNamedEventBinding.ts";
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

function wrapped(ownerText: string, calls: string[]): AgentTool {
  const tool = wrapAriEventScopedTool(salesTool(calls), {
    ownerText,
    loadBrandEvents: () =>
      Promise.resolve({ brandName: BRAND, events: HARMATTAN_EVENTS }),
  });
  assert(tool);
  return tool;
}

Deno.test("#4599 production shape: Detty December Weekend is read, never Live payment test's numbers", async () => {
  const calls: string[] = [];
  const tool = wrapped(
    "How many tickets has Detty December Weekend sold?",
    calls,
  );
  // The model passed Live payment test's id, exactly as in production.
  const result = await tool.executor(
    { event_id: LIVE_PAYMENT_TEST },
    CLIENT,
    "user-1",
    { operationId: null },
  ) as { event_id: string; sold_count: number; event_title: string };
  assertEquals(calls, [DETTY]);
  assertEquals(result.event_id, DETTY);
  assertEquals(result.event_title, "Detty December Weekend");
  assertEquals(result.sold_count, 2);
  // The reply names the event the numbers came from.
  assertEquals(
    deterministicReadAnswer("get_event_order_reconciliation", result),
    "Detty December Weekend has sold 2 tickets, from its orders.",
  );
  assertEquals(
    repairReadReply({
      text: "It has sold 2 tickets so far.",
      toolName: "get_event_order_reconciliation",
      result,
    }),
    "Detty December Weekend: It has sold 2 tickets so far.",
  );
  assertEquals(
    repairReadReply({
      text: "",
      toolName: "get_event_order_reconciliation",
      result,
    }),
    "Detty December Weekend has sold 2 tickets, from its orders.",
  );
});

Deno.test("#4599 a partial, lower-case name still binds the named event", async () => {
  const calls: string[] = [];
  const tool = wrapped("how many tickets has detty december sold", calls);
  const result = await tool.executor(
    { event_id: LIVE_PAYMENT_TEST },
    CLIENT,
    "user-1",
  ) as { event_title: string; sold_count: number };
  assertEquals(calls, [DETTY]);
  assertEquals(result.event_title, "Detty December Weekend");
});

Deno.test("#4599 two strongly named events ask which one and read nothing", async () => {
  const calls: string[] = [];
  const tool = wrapped("Compare Highlife and Amapiano ticket sales", calls);
  const error = await assertRejects(
    () => tool.executor({ event_id: SUNDAY }, CLIENT, "user-1"),
    ToolError,
  );
  assertEquals((error as ToolError).code, ARI_EVENT_CHOICE_REQUIRED);
  assertEquals(
    (error as ToolError).message,
    "Which event do you mean: Highlife Live: Room + Stream or Amapiano Live?",
  );
  assertEquals(calls, []);
  // If the model already picked one of the named events, that read stands.
  const kept = bindAriEventScopedRead({
    toolName: "get_event_order_reconciliation",
    args: { event_id: AMAPIANO },
    ownerText: "Compare Highlife and Amapiano ticket sales",
    brandEvents: HARMATTAN_EVENTS,
    brandName: BRAND,
  });
  assertEquals(kept.kind === "bound" && kept.event.id, AMAPIANO);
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
  // A month or other generic word never names an event on its own.
  assertEquals(
    bindAriEventScopedRead({
      toolName: "get_event_order_reconciliation",
      args: { event_id: SUNDAY },
      ownerText: "How many tickets did we sell in December?",
      brandEvents: HARMATTAN_EVENTS,
      brandName: BRAND,
    }).kind,
    "pass",
  );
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

type Expect = "keep" | "ask" | string;

/**
 * Retest 14 (comment 7300279939) plus near-misses. "keep" = the model's valid
 * id is used unchanged; an id = the read is moved to that event; "ask".
 */
const BINDING_CASES: Array<[string, string, Expect]> = [
  // The named event still wins over a wrong guess.
  [
    "How many tickets has Detty December Weekend sold?",
    LIVE_PAYMENT_TEST,
    DETTY,
  ],
  // Retest 15 decision: one title word alone confirms first, never moves.
  ["how many tickets has detty sold", LIVE_PAYMENT_TEST, "ask"],
  ["sales for Detty Dec?", LIVE_PAYMENT_TEST, DETTY],
  ["HOW IS DETTY-DECEMBER WEEKEND DOING", SUNDAY, DETTY],
  ["Harmattan Nights vol. 1 sales", LIVE_PAYMENT_TEST, NIGHTS],
  ["Members' Table: November sales", MEMBERS, MEMBERS_NOV],
  ["How did the bunny certification go?", SUNDAY, BUNNY],
  // The brand's own name is never evidence.
  ["How are sales at Harmattan Club overall?", SUNDAY, "keep"],
  ["Who's on the guest list at Harmattan Club tonight?", AMAPIANO, "keep"],
  ["How is Harmattan doing?", SUNDAY, "keep"],
  // One common word is never evidence.
  ["Xmas do sales? Only count paid tickets.", SUNDAY, "keep"],
  ["How is the team social doing?", SUNDAY, "keep"],
  ["Any payment issues on the staff party?", SUNDAY, "keep"],
  ["Give me fresh numbers for the brunch", SUNDAY, "keep"],
  ["Is the live stream selling?", SUNDAY, "keep"],
  ["How many uploads did the test get?", SUNDAY, "keep"],
  ["Is there an issue with the 30s video?", SUNDAY, "keep"],
  ["how did the December weekend do?", AMAPIANO, "keep"],
  ["How many tickets did we sell in December?", SUNDAY, "keep"],
  ["4420 sales", CAPTURE_TRIP, "keep"],
  ["How many tickets have we sold?", SUNDAY, "keep"],
  ["How many has it sold?", DETTY, "keep"],
  ["Book a table for the members night", SUNDAY, "keep"],
  // The model's pick is among the named events.
  ["Harmattan Club rooftop sales?", SUNDAY, "keep"],
  ["Check payment status for my rooftop event", SUNDAY, "keep"],
  ["How is Members' Table selling?", MEMBERS, "keep"],
  ["settings for Untitled draft", UNTITLED_1, "keep"],
  [
    "A guest wrote 'is Detty December Weekend sold out?' How is Amapiano Live selling?",
    AMAPIANO,
    "keep",
  ],
  // Self-correction binds the last named event.
  [
    "Sales for Amapiano Live, sorry I mean Detty December Weekend",
    AMAPIANO,
    DETTY,
  ],
  ["Not Amapiano Live, Detty December Weekend sales", AMAPIANO, DETTY],
  ["How's Amapiano doing? Actually, Detty", AMAPIANO, DETTY],
  ["Amapiano Live, no, Sunday Rooftop Sessions", AMAPIANO, SUNDAY],
  // Retest 15 P1: a mid-sentence "actually" is not a correction.
  [
    "How is Amapiano Live doing? It's actually bigger than Detty December Weekend.",
    AMAPIANO,
    "keep",
  ],
  [
    "Amapiano Live is actually selling better than Detty December Weekend",
    AMAPIANO,
    "keep",
  ],
  [
    "Actually, how does Amapiano Live compare with Detty December Weekend?",
    AMAPIANO,
    "keep",
  ],
  ["Rather than Detty, check Amapiano Live", AMAPIANO, "keep"],
  ["Sales for Amapiano Live, actually Detty December Weekend", AMAPIANO, DETTY],
  ["Amapiano Live? Actually it's Detty December Weekend", AMAPIANO, DETTY],
  // Retest 15 P2: one title word alone asks "Did you mean…?" and reads nothing.
  ["The rooftop is wet tonight, how are sales?", AMAPIANO, "ask"],
  ["Is the rooftop bar open tonight? How many tickets sold?", AMAPIANO, "ask"],
  ["Highlife sales?", LIVE_PAYMENT_TEST, "ask"],
  ["how is amapiano", LIVE_PAYMENT_TEST, "ask"],
  ["Sunday rooftop sales?", AMAPIANO, SUNDAY],
  ["rooftop sales for Amapiano", AMAPIANO, "keep"],
  // Several strongly named events and a model pick outside them: ask.
  ["settings for Untitled draft", SUNDAY, "ask"],
  ["Compare Highlife and Amapiano ticket sales", SUNDAY, "ask"],
];

Deno.test("#4599 retest 14: only strong evidence moves a read; weak words keep the model's valid id", () => {
  const failures: string[] = [];
  for (const [ownerText, modelId, expected] of BINDING_CASES) {
    const binding = bindAriEventScopedRead({
      toolName: "get_event_order_reconciliation",
      args: { event_id: modelId },
      ownerText,
      brandEvents: HARMATTAN_EVENTS,
      brandName: BRAND,
    });
    const readId = binding.kind === "ask"
      ? "ask"
      : binding.kind === "bound"
      ? String(binding.args.event_id)
      : modelId;
    const want = expected === "keep" ? modelId : expected;
    if (readId !== want) {
      failures.push(`${ownerText} -> ${readId} (want ${want})`);
    }
  }
  assertEquals(failures, []);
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

Deno.test("#4599 retest 15: one title word alone asks to confirm and reads nothing", async () => {
  const calls: string[] = [];
  const tool = wrapped("The rooftop is wet tonight, how are sales?", calls);
  const error = await assertRejects(
    () => tool.executor({ event_id: AMAPIANO }, CLIENT, "user-1"),
    ToolError,
  );
  assertEquals((error as ToolError).code, ARI_EVENT_CHOICE_REQUIRED);
  assertEquals(
    (error as ToolError).message,
    "Did you mean Sunday Rooftop Sessions?",
  );
  assertEquals(calls, []);
});
