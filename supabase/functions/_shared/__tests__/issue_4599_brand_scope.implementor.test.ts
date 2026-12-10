// MINGLA-INVARIANT: I-ARI-BRAND-READ-MATCHES-ACTIVE-BRAND | issue #4599 | A brand-scoped Ari call naming a brand other than the chat's runs on that brand only when the host's words name it; otherwise a read-only call runs on the chat's brand and is logged, and a proposal or any call that is not read-only asks "Did you mean <this brand>?" and nothing runs; a missing brand_id is still filled with the chat's brand and scope never widens.
// MINGLA-INVARIANT: I-ARI-ACTIVE-BRAND-AUTHORITATIVE | issue #4599 | While a conversation has a selected brand, no model's reply asks which brand or says the brand is not set (the prompt says so and a server guard removes any such sentence), and a write's missing or unreachable brand_id is filled from the selected brand.

import {
  assert,
  assertEquals,
  assertMatch,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  ARI_EVENT_CHOICE_REQUIRED,
  type AriBrandChoicePayload,
  ariBrandScopeDetail,
  ariConfirmedBrandChoice,
  ariHostNamesBrand,
  verifyAriBrandScopedCall,
  wrapAriBrandScopedTool,
} from "../ariNamedEventBinding.ts";
import { type AgentTool, ToolError } from "../agentToolHelpers.ts";

// Production shape (G12-G17, paraphrased, ids invented): the chat was on
// one brand, the host belongs to many, and list_discounts / list_events came
// back empty because the read ran on another brand.
const ACTIVE = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  name: "Tinoe's Yard",
};
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER_NAME = "Kolanut Gallery";

function discountsTool(calls: Array<Record<string, unknown>>): AgentTool {
  return {
    name: "list_discounts",
    description: "List discounts.",
    parameters: { type: "object", properties: {} },
    executor: (args: Record<string, unknown>) => {
      calls.push(args);
      return Promise.resolve({ discounts: [{ code: "TOPZY" }] });
    },
  } as unknown as AgentTool;
}

const client = {} as SupabaseClient;

function wrapped(
  calls: Array<Record<string, unknown>>,
  ownerText: string,
  extra: {
    confirmedActive?: boolean;
    choices?: AriBrandChoicePayload[];
    checks?: Array<Record<string, unknown>>;
    /** Default: the call is a read, as agent-chat reports for list_discounts. */
    readOnly?: boolean;
  } = {},
): AgentTool {
  const tool = wrapAriBrandScopedTool(discountsTool(calls), {
    ownerText,
    activeBrand: ACTIVE,
    confirmedActive: extra.confirmedActive,
    loadBrandName: (id) => Promise.resolve(id === OTHER ? OTHER_NAME : null),
    isReadOnly: () => extra.readOnly ?? true,
    onChoice: (choice) => extra.choices?.push(choice),
    onCheck: (check) => extra.checks?.push(check),
  });
  assert(tool);
  return tool;
}

// Production (Harmattan Club, 3 Dec 2026): "List my events" on a chat bound
// to Harmattan Club. The model passed another of the account's 55 brand ids,
// and Ari asked "Did you mean Harmattan Club?" instead of listing its events.
Deno.test("#4599 B3: a read with another brand's id and no brand named runs on the chat's brand", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const choices: AriBrandChoicePayload[] = [];
  const checks: Array<Record<string, unknown>> = [];
  const tool = wrapped(calls, "List my events", { choices, checks });
  const result = await tool.executor(
    { brand_id: OTHER, filter: "live" },
    client,
    "u",
    { operationId: null },
  );
  assertEquals(result, { discounts: [{ code: "TOPZY" }] });
  // The read ran once, on the chat's brand, with its other args intact.
  assertEquals(calls, [{ brand_id: ACTIVE.id, filter: "live" }]);
  assertEquals(choices, []);
  // The move is logged with brand ids only.
  assertEquals(checks, [{
    tool_name: "list_discounts",
    active_brand_id: ACTIVE.id,
    requested_brand_id: OTHER,
    outcome: "run_rescoped",
  }]);
  assertEquals(
    verifyAriBrandScopedCall({
      toolName: "list_discounts",
      args: { brand_id: OTHER },
      ownerText: "List my events",
      activeBrand: ACTIVE,
      requestedBrandName: OTHER_NAME,
      readOnly: true,
    }),
    {
      kind: "run",
      args: { brand_id: ACTIVE.id },
      matchesActive: true,
      rescoped: true,
    },
  );
});

Deno.test("#4599 B3: a call that is not read-only is never moved: Ari asks and nothing runs", async () => {
  for (const readOnly of [false, undefined]) {
    const calls: Array<Record<string, unknown>> = [];
    const choices: AriBrandChoicePayload[] = [];
    const checks: Array<Record<string, unknown>> = [];
    const tool = readOnly === undefined
      // No read-only verdict supplied at all: fail closed to the question.
      ? wrapAriBrandScopedTool(discountsTool(calls), {
        ownerText: "Switch off discounts for every ticket class except regular",
        activeBrand: ACTIVE,
        loadBrandName: () => Promise.resolve(OTHER_NAME),
        onChoice: (choice) => choices.push(choice),
        onCheck: (check) => checks.push(check),
      })!
      : wrapped(
        calls,
        "Switch off discounts for every ticket class except regular",
        { choices, checks, readOnly },
      );
    const error = await assertRejects(
      () =>
        tool.executor({ brand_id: OTHER, filter: "live" }, client, "u", {
          operationId: null,
        }),
      ToolError,
    );
    assertEquals(error.code, ARI_EVENT_CHOICE_REQUIRED);
    assertMatch(error.message, /^Did you mean Tinoe's Yard\?/);
    assertEquals(calls.length, 0);
    assertEquals(choices, [{
      v: 1,
      brand_id: ACTIVE.id,
      tool_name: "list_discounts",
    }]);
    assertEquals(checks, [{
      tool_name: "list_discounts",
      active_brand_id: ACTIVE.id,
      requested_brand_id: OTHER,
      outcome: "ask",
    }]);
  }
});

Deno.test("#4599 B3: an explicit host-named brand switch still runs", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const checks: Array<Record<string, unknown>> = [];
  const tool = wrapped(
    calls,
    "Show me the live discounts on Kolanut Gallery",
    { checks },
  );
  await tool.executor({ brand_id: OTHER }, client, "u", { operationId: null });
  // The named brand is read as asked; the read is not moved.
  assertEquals(calls, [{ brand_id: OTHER }]);
  assertEquals(checks.map((check) => check.outcome), ["run_named"]);
});

Deno.test("#4599 B3: the chat's own brand or a filled-in brand runs unchanged", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const tool = wrapped(calls, "Which discounts are live?");
  await tool.executor({ brand_id: ACTIVE.id }, client, "u", {
    operationId: null,
  });
  await tool.executor({}, client, "u", { operationId: null });
  assertEquals(calls, [{ brand_id: ACTIVE.id }, {}]);
});

Deno.test("#4599 B3: a plain yes to the question reads the chat's brand", async () => {
  const history = [
    { role: "user", content: { text: "Which discounts are live?" } },
    {
      role: "assistant",
      content: {
        text: "Did you mean Tinoe's Yard?",
        structured: {
          ari_brand_choice: {
            v: 1,
            brand_id: ACTIVE.id,
            tool_name: "list_discounts",
          },
        },
      },
    },
  ];
  assertEquals(ariConfirmedBrandChoice("yes", history)?.brand_id, ACTIVE.id);
  assertEquals(ariConfirmedBrandChoice("Kolanut Gallery", history), null);
  const calls: Array<Record<string, unknown>> = [];
  const tool = wrapped(calls, "yes", { confirmedActive: true });
  await tool.executor({ brand_id: OTHER }, client, "u", { operationId: null });
  assertEquals(calls, [{ brand_id: ACTIVE.id }]);
});

Deno.test("#4599 B3: brand naming needs the brand's own words, not the chat brand's or generic ones", () => {
  assertEquals(ariHostNamesBrand("check kolanut please", OTHER_NAME), true);
  assertEquals(
    ariHostNamesBrand("list my events", "The Events Club", ACTIVE.name),
    false,
  );
  assertEquals(
    ariHostNamesBrand("Tinoe's events", "Tinoe's Lounge", ACTIVE.name),
    false,
  );
});

Deno.test("#4599 B3: the read's activity records whether its brand was the chat's (ids only)", () => {
  assertEquals(
    ariBrandScopeDetail("list_events", { brand_id: OTHER }, ACTIVE.id),
    { brand_matches_active: false },
  );
  assertEquals(
    ariBrandScopeDetail("list_events", {}, ACTIVE.id),
    { brand_matches_active: true },
  );
  assertEquals(ariBrandScopeDetail("get_event_settings", {}, ACTIVE.id), {});
});

Deno.test("#4599 B3: agent-chat wraps every turn tool and checks proposals for another brand", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assertMatch(source, /wrapAriBrandScopedTool\(\s*wrapAriEventScopedTool\(/);
  const base = source.slice(
    source.indexOf("async function commitPendingTurnBase("),
  );
  // Only a read is moved onto the chat's brand, and agent-chat says which
  // calls are reads.
  assertMatch(source, /isReadOnly: isReadOnlyAgentToolCall,/);
  // A proposal for another brand the host didn't name still asks.
  assert(
    base.includes("so I haven't set up a change for another brand."),
  );
  assert(base.indexOf("ariHostNamesBrand(") > 0);
  assert(
    base.indexOf("ariHostNamesBrand(") <
      base.indexOf("await bindDiscountTicketScope("),
  );
});

// ── #4599 W3 (spec §3): the active brand is authoritative ───────────────────

import { buildSystemPrompt } from "../agentSystemPrompt.ts";
import { guardActiveBrandQuestion } from "../ariOwnerCopy.ts";
import { bindActiveBrandArg } from "../agentAri10xTools.ts";
import { AGENT_TOOLS } from "../agentTools.ts";

Deno.test("#4599 W3: the prompt makes the active brand authoritative in its stable rules", () => {
  for (const answerShapes of [true, false]) {
    const prompt = buildSystemPrompt(null, [], {
      injectStrictReminder: false,
      stablePrefix: true,
      answerShapes,
    });
    assertEquals(prompt.includes("Do not infer a missing brand"), false);
    const authority = prompt.indexOf(
      "An ACTIVE BRAND in the per-turn context is the conversation's brand. Never say it is not set and never ask which brand while it is present.",
    );
    const perTurn = prompt.indexOf("PER-TURN CONTEXT");
    assert(authority > 0);
    assert(perTurn < 0 || authority < perTurn, "in the stable section");
    assert(prompt.includes("ask which brand only when no active brand is set"));
  }
});

Deno.test("#4599 W3: the guard removes which-brand questions while a brand is set", () => {
  const harmattan = { name: "Harmattan Club" };
  const both = guardActiveBrandQuestion(
    "The active brand isn't set in this chat. Which brand should I list events for?",
    harmattan,
  );
  assert(both.repaired);
  assertEquals(
    both.text,
    "I'll use Harmattan Club. What would you like to do next?",
  );
  assertEquals(
    guardActiveBrandQuestion(
      "Which brand is this for?",
      harmattan,
      "What's the event called?",
    ).text,
    "I'll use Harmattan Club. What's the event called?",
  );
  const mixed = guardActiveBrandQuestion(
    "Sure, let's set it up. Which brand should this event be for? What's it called?",
    harmattan,
  );
  assertEquals(mixed.text, "Sure, let's set it up. What's it called?");
  // No brand selected, or no brand question: untouched.
  for (
    const [text, brand] of [
      ["Which brand should I use?", null],
      ["Which brands do you want to approach for sponsorship?", harmattan],
      ["What brand experience do you want guests to have?", harmattan],
      ["Here are your events.", harmattan],
    ] as const
  ) {
    const out = guardActiveBrandQuestion(text, brand);
    assertEquals(out, { text, repaired: false }, text);
  }
});

Deno.test("#4599 W3: a write's brand defaults to the active brand", () => {
  const create = AGENT_TOOLS.find((tool) => tool.name === "create_event");
  assert(create);
  const required = (create.parameters as { required?: string[] }).required ??
    [];
  assertEquals(required.includes("brand_id"), false);
  assertEquals(required.includes("timezone"), false);
  const reachable = [ACTIVE.id, OTHER];
  assertEquals(
    bindActiveBrandArg(
      create.parameters,
      { title: "Rooftop" },
      ACTIVE.id,
      reachable,
    )
      .brand_id,
    ACTIVE.id,
  );
  // #4599 rework (gate P3): an unreachable brand id is refused in the
  // owner's words, never silently swapped.
  let refused = "";
  try {
    bindActiveBrandArg(
      create.parameters,
      { brand_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
      ACTIVE.id,
      reachable,
    );
  } catch (error) {
    refused = error instanceof ToolError ? `${error.code}` : "other";
  }
  assertEquals(refused, "OWNERSHIP_DENIED");
  // A name instead of an id is filled from the active brand.
  assertEquals(
    bindActiveBrandArg(
      create.parameters,
      { brand_id: "Harmattan Club" },
      ACTIVE.id,
      reachable,
    ).brand_id,
    ACTIVE.id,
  );
  // Another brand the caller can reach is kept; no active brand: unchanged.
  assertEquals(
    bindActiveBrandArg(
      create.parameters,
      { brand_id: OTHER },
      ACTIVE.id,
      reachable,
    )
      .brand_id,
    OTHER,
  );
  assertEquals(
    bindActiveBrandArg(create.parameters, { title: "x" }, null, reachable),
    { title: "x" },
  );
  // A tool with no brand_id in its schema is never given one.
  assertEquals(
    bindActiveBrandArg(
      { properties: { title: {} } },
      { title: "x" },
      ACTIVE.id,
      reachable,
    ),
    { title: "x" },
  );
});

Deno.test("#4599 W3: agent-chat guards every text turn and fills the brand on every write path", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assert(source.includes("guardActiveBrandQuestion("));
  assert(
    source.includes('noteAriRuntimeQualitySignal("brand_scope_repaired")'),
  );
  assertEquals(source.match(/bindActiveBrandArg\(/g)?.length, 4);
});
