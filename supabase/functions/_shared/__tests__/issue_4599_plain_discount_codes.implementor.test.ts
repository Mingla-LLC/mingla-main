// MINGLA-INVARIANT: I-ARI-PLAIN-DISCOUNT-CODE-NO-TIER-QUESTION | issue #4599 | A discount code whose owner words (the current turn and the scope window since the last discount card) name no ticket type gets its card on the whole event or brand, including on a brand with zero events; generic ticket words ("when purchasing tickets", "discounts on tickets", "their tickets") are tickets in general unless a real ticket-type name of the brand is in the words, and a brand-wide code whose words name, exclude or misname a ticket type asks before any card.

// Regression (governed live eval of main ebe1ffb0a8, replay thread
// host_thread_2026_11_10): after #4683 the scope window carries every owner
// message since the last discount card, so turn 1 ("... to get discounts
// when purchasing tickets") reached the FAVY10 and GIRLSTRIPLAGOS turns.
// deterministicStatedScope read "give their followers to get discounts when
// purchasing" as a ticket-type name, the backstop found no such type and
// refused: (a) "Which ticket type should this apply to?" instead of the
// FAVY10 card, (b) on a brand with no events the model, told "the owner
// limited this to a ticket type", could not comply and handed off.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  DISCOUNT_PROPOSAL_REFUSED_CODE,
  discountTicketScope,
} from "../ariDiscountArgs.ts";
import { bindDiscountTicketScope } from "../agentAri10xTools.ts";
import {
  type AriScopeHistoryLine,
  ariScopeTextForTurn,
  deterministicStatedScope,
  proposalScopeIssue,
  resolveAriStatedScope,
} from "../ariRequirements.ts";
import { ToolError } from "../agentToolHelpers.ts";
import {
  HOST_FAVY10_SENTENCE,
  HOST_INFLUENCER_SENTENCE,
  REPLAY_FIXTURES,
} from "../../../../scripts/ari/eval/replay/fixtures.mjs";

const BRAND = "11111111-1111-4111-8111-111111111111";
const EVENT = "22222222-2222-4222-8222-222222222222";
const REGULAR = "33333333-3333-4333-8333-333333333331";
const VIP = "33333333-3333-4333-8333-333333333332";

type Row = Record<string, unknown>;
const ONE_EVENT: Row[] = [{ id: EVENT, title: "Detty December Weekend" }];
const ONE_EVENT_TIERS: Row[] = [
  { id: REGULAR, name: "Regular", event_id: EVENT, deleted_at: null },
  { id: VIP, name: "VIP", event_id: EVENT, deleted_at: null },
];

function client(events: Row[], tiers: Row[]): SupabaseClient {
  return {
    from(table: string) {
      let out = table === "events" ? [...events] : [...tiers];
      const chain = {
        select: () => chain,
        eq: () => chain,
        in: (column: string, values: string[]) => {
          out = out.filter((row) => values.includes(String(row[column])));
          return chain;
        },
        is: () => chain,
        limit: () => chain,
        then: (resolve: (value: unknown) => unknown) =>
          resolve({ data: out, error: null }),
      };
      return chain;
    },
  } as unknown as SupabaseClient;
}

const SCOPE_QUESTION = "Which ticket type should this apply to?";
const INFLUENCER_REPLY =
  "I can set up discount codes for your influencers and marketers. Tell me the code, how much off, and when it should end.";

/**
 * The server's discount checks in commitPendingTurnBase order: the scope
 * window, the ticket-type binder, the stated scope read and the backstop.
 * Returns the owner-facing question, or the bound args for the card.
 */
async function serverCheck(input: {
  history: AriScopeHistoryLine[];
  say: string;
  args: Record<string, unknown>;
  db: SupabaseClient;
}): Promise<
  { card: Record<string, unknown>; question?: never; scopeText: string } | {
    question: string;
    card?: never;
    scopeText: string;
  }
> {
  const scopeText = ariScopeTextForTurn(input.history, input.say);
  const codeEventIds = Array.isArray(input.args.targets)
    ? (input.args.targets as Row[]).flatMap((target) =>
      target.target_kind === "event" ? [String(target.target_id)] : []
    )
    : [];
  let args = input.args;
  try {
    args = await bindDiscountTicketScope(
      "create_discount",
      input.args,
      input.db,
      scopeText,
    );
  } catch (err) {
    if (
      err instanceof ToolError && err.code === DISCOUNT_PROPOSAL_REFUSED_CODE
    ) {
      return { question: err.message, scopeText };
    }
    throw err;
  }
  const statedScope = await resolveAriStatedScope(input.db, BRAND, scopeText);
  const issue = proposalScopeIssue({
    toolName: "create_discount",
    args,
    hostText: scopeText,
    statedScope,
    codeEventIds,
  });
  return issue
    ? {
      question: issue.message.includes("ticket type")
        ? SCOPE_QUESTION
        : "Which event or listing should this apply to?",
      scopeText,
    }
    : { card: args, scopeText };
}

const FAVY10_BRAND_WIDE = {
  brand_id: BRAND,
  code: "FAVY10",
  kind: "code",
  value_type: "percent",
  value_bps: 1000,
  ends_at: "2026-12-19T22:59:59Z",
};
const FAVY10_WHOLE_EVENT = {
  ...FAVY10_BRAND_WIDE,
  scope_kind: "listings",
  targets: [{ target_kind: "event", target_id: EVENT }],
};

Deno.test("#4599 hotfix: generic ticket words are never a ticket-type name", async () => {
  for (
    const text of [
      HOST_INFLUENCER_SENTENCE,
      "10% off for fans when buying tickets",
      "codes for influencers to give their followers discounts on tickets",
      "a code my followers can use for their tickets",
    ]
  ) {
    // Kept as a possible scope, then resolved against the brand's real
    // ticket types: none of them is in the words, so no stated scope.
    assertEquals(deterministicStatedScope(text)?.generic, true, text);
    assertEquals(
      await resolveAriStatedScope(
        client(ONE_EVENT, ONE_EVENT_TIERS),
        BRAND,
        text,
      ),
      null,
      text,
    );
    assertEquals(
      await resolveAriStatedScope(client([], []), BRAND, text),
      null,
      text,
    );
    assertEquals(
      discountTicketScope({
        args: FAVY10_WHOLE_EVENT,
        hostText: text,
        tiers: ONE_EVENT_TIERS.map((row) => ({
          id: String(row.id),
          name: String(row.name),
          event_id: String(row.event_id),
        })),
        eventTitles: ["Detty December Weekend"],
      }).kind,
      "unchanged",
      text,
    );
  }
});

Deno.test("#4599 hotfix (a): FAVY10 after the influencer turn gets its card, no ticket-type question", async () => {
  const history: AriScopeHistoryLine[] = [
    { role: "user", text: HOST_INFLUENCER_SENTENCE },
    { role: "assistant", text: INFLUENCER_REPLY },
  ];
  for (
    const [label, db, args] of [
      [
        "one event, brand-wide",
        client(ONE_EVENT, ONE_EVENT_TIERS),
        FAVY10_BRAND_WIDE,
      ],
      [
        "one event, whole event",
        client(ONE_EVENT, ONE_EVENT_TIERS),
        FAVY10_WHOLE_EVENT,
      ],
      ["zero events, brand-wide", client([], []), FAVY10_BRAND_WIDE],
    ] as const
  ) {
    const out = await serverCheck({
      history,
      say: HOST_FAVY10_SENTENCE,
      args,
      db,
    });
    // The window still carries turn 1 (the #4683 protection stays).
    assert(out.scopeText.includes("purchasing tickets"), label);
    assertEquals(out.question, undefined, label);
    assertEquals(out.card, args, label);
  }
});

Deno.test("#4599 hotfix (b): GIRLSTRIPLAGOS on a brand with zero events gets its card", async () => {
  // Worst case: turn 2 made no card, so the window holds turns 1-3.
  const history: AriScopeHistoryLine[] = [
    { role: "user", text: HOST_INFLUENCER_SENTENCE },
    { role: "assistant", text: INFLUENCER_REPLY },
    { role: "user", text: HOST_FAVY10_SENTENCE },
    { role: "assistant", text: SCOPE_QUESTION },
  ];
  const args = {
    brand_id: BRAND,
    code: "GIRLSTRIPLAGOS",
    kind: "code",
    value_type: "percent",
    value_bps: 1000,
  };
  const out = await serverCheck({
    history,
    say: "Create the codes GIRLSTRIPLAGOS and FFBTSCOM10, 10% off each",
    args,
    db: client([], []),
  });
  assertEquals(out.question, undefined);
  assertEquals(out.card, args);
});

Deno.test("#4599 hotfix: the whole host_thread_2026_11_10 sequence passes the server check on both brand shapes", async () => {
  const thread = REPLAY_FIXTURES.find((item: { id: string }) =>
    item.id === "host_thread_2026_11_10"
  );
  assert(thread, "replay fixture missing");
  for (
    const [label, db] of [
      ["zero events", client([], [])],
      ["one event", client(ONE_EVENT, ONE_EVENT_TIERS)],
    ] as const
  ) {
    const history: AriScopeHistoryLine[] = [];
    let cards = 0;
    for (const turn of thread.turns) {
      const stub = turn.stub as {
        proposal?: { tool: string; args: Record<string, unknown> };
        reply?: string;
      };
      const proposal = stub.proposal;
      if (proposal?.tool === "create_discount") {
        const args = { brand_id: BRAND, ...proposal.args };
        const out = await serverCheck({ history, say: turn.say, args, db });
        assertEquals(out.question, undefined, `${label}: ${turn.say}`);
        cards += 1;
      }
      // No card row between turns (the eval cancels every card), so the
      // window spans the whole thread: the hardest case for the check.
      history.push({ role: "user", text: turn.say });
      history.push({ role: "assistant", text: stub.reply ?? "" });
    }
    assertEquals(cards, 2, label);
  }
});

Deno.test("#4599 hotfix keeps B4: a named tier still narrows, through generic words and the window", async () => {
  const db = client(ONE_EVENT, ONE_EVENT_TIERS);
  // A buying verb before a real tier name still names the tier.
  const direct = await serverCheck({
    history: [],
    say: "10% off for fans when purchasing regular tickets",
    args: FAVY10_WHOLE_EVENT,
    db,
  });
  assertEquals(direct.card?.targets, [
    { target_kind: "ticket_type", target_id: REGULAR },
  ]);
  // Retest 19: the tier named before the model's "Which event?" still counts.
  const carried = await serverCheck({
    history: [
      { role: "user", text: "Make a free code for regular tickets" },
      { role: "assistant", text: "Which event is it for?" },
    ],
    say: "Detty December Weekend",
    args: FAVY10_WHOLE_EVENT,
    db,
  });
  assertEquals(carried.card?.targets, [
    { target_kind: "ticket_type", target_id: REGULAR },
  ]);
  // A brand-wide code for a named tier asks which event's tickets.
  const brandWide = await serverCheck({
    history: [],
    say: "Make a free code for regular tickets only",
    args: FAVY10_BRAND_WIDE,
    db,
  });
  assertEquals(
    brandWide.question,
    "Which event's Regular tickets should FAVY10 cover?",
  );
  // The backstop alone still refuses it (zero-event read: no binder tiers).
  assertEquals(
    proposalScopeIssue({
      toolName: "create_discount",
      args: FAVY10_BRAND_WIDE,
      hostText: "Make a free code for regular tickets only",
      statedScope: await resolveAriStatedScope(
        db,
        BRAND,
        "Make a free code for regular tickets only",
      ),
    })?.code,
    "SCOPE_BROADER_THAN_STATED",
  );
  // Exclusions still ask.
  const excluded = await serverCheck({
    history: [],
    say: "10% off for everyone when buying tickets except VIP",
    args: FAVY10_WHOLE_EVENT,
    db,
  });
  assert(excluded.question, "exclusion must ask");
  // An unknown class still asks.
  const unknown = await serverCheck({
    history: [],
    say: "10% off student tickets only",
    args: FAVY10_WHOLE_EVENT,
    db,
  });
  assert(unknown.question?.includes('no "student" ticket type'));
});

// Tester P0-1 (#4599, comment 7328741684): on a BRAND-WIDE code the
// "buying tickets" rule must not throw away a real ticket type the owner
// named before it, nor a tier whose own name ends in a lead word.
const WALK_IN = "33333333-3333-4333-8333-333333333333";
const GET_IN = "33333333-3333-4333-8333-333333333334";
const LEAD_WORD_TIERS: Row[] = [
  ...ONE_EVENT_TIERS,
  { id: WALK_IN, name: "Walk In", event_id: EVENT, deleted_at: null },
  { id: GET_IN, name: "Get In", event_id: EVENT, deleted_at: null },
];
const X10_BRAND_WIDE = {
  brand_id: BRAND,
  code: "X10",
  kind: "code",
  value_type: "percent",
  value_bps: 1000,
};
const NAMED_TIER_BUYING_CLAUSE = [
  "X10 10% off for VIP guests buying tickets",
  "X10 10% off for VIP holders when buying tickets",
  "X10 10% off for VIP members to get tickets",
  "X10 10% off VIP for their tickets",
  "Give VIP buyers 10% off when they purchase tickets, code X10",
  "X10 discount for the regular crowd when purchasing tickets",
  "X10 10% off for walk in tickets",
  "X10 10% off for get in tickets",
];

for (const text of NAMED_TIER_BUYING_CLAUSE) {
  Deno.test(`#4599 hotfix P0-1: a brand-wide code is not whole-brand when a tier is named: ${text}`, async () => {
    // The tester's shape: the backstop alone, given the tier's ids.
    const stated = deterministicStatedScope(text);
    assert(
      proposalScopeIssue({
        toolName: "create_discount",
        args: X10_BRAND_WIDE,
        hostText: text,
        statedScope: stated ? { ...stated, targetIds: [VIP] } : null,
      }) !== null,
      text,
    );
    // The whole server check, against the brand's real ticket types.
    const out = await serverCheck({
      history: [],
      say: text,
      args: X10_BRAND_WIDE,
      db: client(ONE_EVENT, LEAD_WORD_TIERS),
    });
    assert(out.question, `expected a question, got a brand-wide card: ${text}`);
  });
}

Deno.test("#4599 hotfix: a brand-wide code that names, excludes or misnames a ticket type asks", async () => {
  for (
    const text of [
      "X10 10% off regular tickets",
      "X10 10% off when buying VIP tickets",
      "X10 10% off all tickets but VIP",
      "X10 10% off VIP and regular tickets",
      "X10 10% off student tickets",
    ]
  ) {
    const out = await serverCheck({
      history: [],
      say: text,
      args: X10_BRAND_WIDE,
      db: client(ONE_EVENT, ONE_EVENT_TIERS),
    });
    assert(out.question, `expected a question, got a brand-wide card: ${text}`);
  }
  // Plain brand-wide codes are untouched, with or without events.
  for (const db of [client(ONE_EVENT, ONE_EVENT_TIERS), client([], [])]) {
    for (
      const text of [
        "X10, 10% off",
        "X10 10% off all tickets",
        "X10 10% off for anyone buying tickets",
      ]
    ) {
      const out = await serverCheck({
        history: [],
        say: text,
        args: X10_BRAND_WIDE,
        db,
      });
      assertEquals(out.card, X10_BRAND_WIDE, text);
    }
  }
});
