// MINGLA-INVARIANT: I-ARI-EVENT-READ-MATCHES-NAMED-EVENT | issue #4599 | When the host names an event, an event-scoped read (sales, settings, orders) runs only on the brand event that name resolves to, never on a model-guessed id for another event; an ambiguous name gets a which-event question, and the reply names the event the data came from.

import {
  assert,
  assertEquals,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  ARI_EVENT_CHOICE_REQUIRED,
  type AriBrandEvent,
  bindAriEventScopedRead,
  wrapAriEventScopedTool,
} from "../ariNamedEventBinding.ts";
import { type AgentTool, ToolError } from "../agentToolHelpers.ts";
import { deterministicReadAnswer, repairReadReply } from "../ariAnswerShape.ts";
import { selectAriHistoryWindow } from "../ariConversationBrief.ts";

// Harmattan Club's live events on 30 Nov 2026 (production, read-only).
const LIVE_PAYMENT_TEST = "62135e70-9d1d-4fb9-a5b3-2827f703c9fb";
const DETTY = "97150470-b078-49b9-b724-6d294b2c7aea";
const SUNDAY = "4ee0d573-27d1-4e2f-8819-1194facf7631";
const NIGHTS = "fdd47441-2d30-427a-bc1f-e033d44b588d";
const CRUISE = "fcd8c0a6-cf68-41eb-aeac-82c72f0d7fd8";
const HARMATTAN_EVENTS: AriBrandEvent[] = [
  { id: "2d59859c-5a2f-4939-93d0-a46f25b010c6", title: "Untitled draft" },
  { id: SUNDAY, title: "Sunday Rooftop Sessions" },
  { id: LIVE_PAYMENT_TEST, title: "Live payment test (team only)" },
  { id: DETTY, title: "Detty December Weekend" },
  { id: "6aeec0af-4798-46c6-be5f-5d032119d670", title: "4420 capture trip" },
  { id: "764ac965-460d-43b1-9f3f-5527a69bcf2a", title: "4420 capture event" },
  { id: NIGHTS, title: "Harmattan Nights vol. 1" },
  { id: CRUISE, title: "Harmattan Lagoon Sunset Cruise" },
];

/** Orders per event, as get_event_order_reconciliation would read them. */
const SALES: Record<string, { sold_count: number; net: number }> = {
  [LIVE_PAYMENT_TEST]: { sold_count: 4, net: 30000 },
  [DETTY]: { sold_count: 2, net: 1_000_000 },
  [SUNDAY]: { sold_count: 2, net: 500_000 },
  [NIGHTS]: { sold_count: 0, net: 0 },
  [CRUISE]: { sold_count: 0, net: 0 },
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
      const sales = SALES[id];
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
    loadBrandEvents: () => Promise.resolve(HARMATTAN_EVENTS),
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

Deno.test("#4599 an ambiguous name asks which event and reads nothing", async () => {
  const calls: string[] = [];
  const tool = wrapped("How many tickets has Harmattan sold?", calls);
  const error = await assertRejects(
    () => tool.executor({ event_id: SUNDAY }, CLIENT, "user-1"),
    ToolError,
  );
  assertEquals((error as ToolError).code, ARI_EVENT_CHOICE_REQUIRED);
  assertEquals(
    (error as ToolError).message,
    "Which event do you mean: Harmattan Nights vol. 1 or Harmattan Lagoon Sunset Cruise?",
  );
  assertEquals(calls, []);
  // If the model already picked one of the named events, that read stands.
  const kept = bindAriEventScopedRead({
    toolName: "get_event_order_reconciliation",
    args: { event_id: CRUISE },
    ownerText: "How many tickets has Harmattan sold?",
    brandEvents: HARMATTAN_EVENTS,
  });
  assertEquals(kept.kind, "bound");
  assertEquals(kept.kind === "bound" && kept.event.id, CRUISE);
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
      loadBrandEvents: () => Promise.resolve(HARMATTAN_EVENTS),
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
        events: HARMATTAN_EVENTS.map((event) => ({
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
