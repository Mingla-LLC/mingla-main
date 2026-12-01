// MINGLA-INVARIANT: I-ARI-BRAND-READ-MATCHES-ACTIVE-BRAND | issue #4599 | A brand-scoped Ari read or proposal naming a brand other than the chat's runs only when the host's words name that brand; otherwise Ari asks "Did you mean <this brand>?" and nothing is read or proposed; a missing brand_id is still filled with the chat's brand and scope never widens.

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
  } = {},
): AgentTool {
  const tool = wrapAriBrandScopedTool(discountsTool(calls), {
    ownerText,
    activeBrand: ACTIVE,
    confirmedActive: extra.confirmedActive,
    loadBrandName: (id) => Promise.resolve(id === OTHER ? OTHER_NAME : null),
    onChoice: (choice) => extra.choices?.push(choice),
    onCheck: (check) => extra.checks?.push(check),
  });
  assert(tool);
  return tool;
}

Deno.test("#4599 B3: another brand's id with no brand named asks and reads nothing", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const choices: AriBrandChoicePayload[] = [];
  const checks: Array<Record<string, unknown>> = [];
  const tool = wrapped(
    calls,
    "Switch off discounts for every ticket class except regular",
    { choices, checks },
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
  // The log carries brand ids only.
  assertEquals(checks, [{
    tool_name: "list_discounts",
    active_brand_id: ACTIVE.id,
    requested_brand_id: OTHER,
    outcome: "ask",
  }]);
});

Deno.test("#4599 B3: an explicit host-named brand switch still runs", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const tool = wrapped(calls, "Show me the live discounts on Kolanut Gallery");
  await tool.executor({ brand_id: OTHER }, client, "u", { operationId: null });
  assertEquals(calls, [{ brand_id: OTHER }]);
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
  assert(base.indexOf("ariHostNamesBrand(") > 0);
  assert(
    base.indexOf("ariHostNamesBrand(") <
      base.indexOf("await bindDiscountTicketScope("),
  );
});
