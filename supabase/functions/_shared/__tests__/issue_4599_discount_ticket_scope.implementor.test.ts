// MINGLA-INVARIANT: I-ARI-DISCOUNT-NAMED-TIER-ONLY | issue #4599 | A create_discount proposal whose owner words name a ticket type of the targeted event targets only that ticket type; a whole-event code is never built for it, and an excluded, unknown or mismatched ticket type asks first.

import {
  assert,
  assertEquals,
  assertMatch,
  assertRejects,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  canonicalizeCreateDiscountArgs,
  DISCOUNT_PROPOSAL_REFUSED_CODE,
  type DiscountEventTier,
  discountTicketScope,
} from "../ariDiscountArgs.ts";
import { bindDiscountTicketScope } from "../agentAri10xTools.ts";
import {
  ARI_SCOPE_MAX_OWNER_TURNS,
  ariProposalMatchesStatedScope,
  ariScopeTextForTurn,
  proposalScopeIssue,
  resolveAriStatedScope,
} from "../ariRequirements.ts";
import { ToolError } from "../agentToolHelpers.ts";

// Production shape (Tinoe's Yard, paraphrased, no PII): one event with a
// regular (NGN 7,500) and a VIP tier; Ari built 100% codes, max 5 uses, on
// the whole event although the host asked for regular tickets only.
const BRAND = "11111111-1111-4111-8111-111111111111";
const EVENT = "22222222-2222-4222-8222-222222222222";
const OTHER_EVENT = "22222222-2222-4222-8222-333333333333";
const REGULAR = "33333333-3333-4333-8333-333333333331";
const VIP = "33333333-3333-4333-8333-333333333332";
const OTHER_REGULAR = "33333333-3333-4333-8333-333333333333";
const TIERS: DiscountEventTier[] = [
  { id: REGULAR, name: "Regular", event_id: EVENT },
  { id: VIP, name: "VIP", event_id: EVENT },
];

function wholeEventCode(
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    brand_id: BRAND,
    kind: "code",
    code: "TOPZY",
    name: "TOPZY",
    value_type: "percent",
    value_bps: 10000,
    scope_kind: "listings",
    max_total_uses: 5,
    targets: [{ target_kind: "event", target_id: EVENT }],
    ...extra,
  };
}

Deno.test("#4599 B4: '100% off regular tickets for five people only' targets only Regular, max 5 uses", () => {
  const verdict = discountTicketScope({
    args: wholeEventCode(),
    hostText:
      "Create a code TOPZY, 100% off regular tickets for five people only",
    tiers: TIERS,
  });
  assertEquals(verdict.kind, "retarget");
  if (verdict.kind !== "retarget") return;
  assertEquals(verdict.args.targets, [
    { target_kind: "ticket_type", target_id: REGULAR },
  ]);
  assertEquals(verdict.args.scope_kind, "items");
  assertEquals(verdict.args.max_total_uses, 5);
  assertEquals(verdict.args.value_bps, 10000);
});

Deno.test("#4599 B4: 'let the code only work for the regular ticket' narrows to Regular", () => {
  const verdict = discountTicketScope({
    args: wholeEventCode(),
    hostText: "let the code only work for the regular ticket",
    tiers: TIERS,
  });
  assertEquals(verdict.kind, "retarget");
  if (verdict.kind !== "retarget") return;
  assertEquals(verdict.args.targets, [
    { target_kind: "ticket_type", target_id: REGULAR },
  ]);
});

Deno.test("#4599 B4: 'except regular' / 'except VIP' asks, never builds a code", () => {
  for (
    const text of [
      "switch off discounts for all ticket classes except regular",
      "Make TOPZY 100% off for every ticket except VIP",
    ]
  ) {
    const verdict = discountTicketScope({
      args: wholeEventCode(),
      hostText: text,
      tiers: TIERS,
    });
    assertEquals(verdict.kind, "ask", text);
    if (verdict.kind !== "ask") continue;
    assertEquals(verdict.reason, "excluded_tier");
    assertMatch(verdict.message, /Which ticket types should TOPZY cover\?/);
    assertMatch(verdict.message, /Regular or VIP/);
  }
});

Deno.test("#4599 B4: a ticket type the event doesn't have asks", () => {
  const verdict = discountTicketScope({
    args: wholeEventCode(),
    hostText: "Create TOPZY, 100% off student tickets only, 5 uses",
    tiers: TIERS,
  });
  assertEquals(verdict.kind, "ask");
  if (verdict.kind !== "ask") return;
  assertEquals(verdict.reason, "unknown_tier");
  assertMatch(verdict.message, /no "student" ticket type/);
});

Deno.test("#4599 B4: no ticket type named keeps the whole-event code unchanged", () => {
  for (
    const text of [
      "Create TOPZY, 100% off for the event, 5 people can use it",
      "Create a code FREE5 for 100% off, 5 free tickets",
      "Make EARLY20 20% off for the first 20 tickets only",
      "Create TOPZY 100% off only for Night One, 5 uses",
    ]
  ) {
    assertEquals(
      discountTicketScope({
        args: wholeEventCode(),
        hostText: text,
        tiers: TIERS,
        eventTitles: ["Night One"],
      }).kind,
      "unchanged",
      text,
    );
  }
});

Deno.test("#4599 B4: a model-picked other tier asks instead of swapping", () => {
  const verdict = discountTicketScope({
    args: wholeEventCode({
      scope_kind: "items",
      targets: [{ target_kind: "ticket_type", target_id: VIP }],
    }),
    hostText: "100% off regular tickets only",
    tiers: TIERS,
  });
  assertEquals(verdict.kind, "ask");
  if (verdict.kind === "ask") assertEquals(verdict.reason, "other_tier");
  assertEquals(
    discountTicketScope({
      args: wholeEventCode({
        scope_kind: "items",
        targets: [{ target_kind: "ticket_type", target_id: REGULAR }],
      }),
      hostText: "100% off regular tickets only",
      tiers: TIERS,
    }).kind,
    "unchanged",
  );
});

Deno.test("#4599 B4: a ticket_type target on a listings code is canonicalised to items (SQL listings_target_invalid)", () => {
  const out = canonicalizeCreateDiscountArgs(wholeEventCode({
    targets: [{ target_kind: "ticket_type", target_id: REGULAR }],
  }));
  assertEquals(out.scope_kind, "items");
  assertEquals(
    canonicalizeCreateDiscountArgs(wholeEventCode()).scope_kind,
    "listings",
  );
});

type Row = Record<string, unknown>;
const EVENT_ROWS: Row[] = [
  { id: EVENT, title: "Night One" },
  { id: OTHER_EVENT, title: "Night Two" },
];
function fakeClient(
  rows: Row[],
  options: { fail?: boolean } = {},
): SupabaseClient {
  return {
    from(table: string) {
      let out = table === "events" ? [...EVENT_ROWS] : [...rows];
      const chain = {
        select: () => chain,
        in: (column: string, values: string[]) => {
          out = out.filter((row) => values.includes(String(row[column])));
          return chain;
        },
        is: (column: string, value: unknown) => {
          out = out.filter((row) => (row[column] ?? null) === value);
          return chain;
        },
        eq: () => chain,
        limit: () => chain,
        then: (resolve: (value: unknown) => unknown) =>
          resolve(
            options.fail
              ? { data: null, error: { code: "XX000" } }
              : { data: out, error: null },
          ),
      };
      return chain;
    },
  } as unknown as SupabaseClient;
}

const DB_ROWS: Row[] = [
  { id: REGULAR, name: "Regular", event_id: EVENT, deleted_at: null },
  { id: VIP, name: "VIP", event_id: EVENT, deleted_at: null },
  {
    id: OTHER_REGULAR,
    name: "Regular",
    event_id: OTHER_EVENT,
    deleted_at: null,
  },
];

Deno.test("#4599 B4: the server binder narrows the whole-event card before it is built", async () => {
  const out = await bindDiscountTicketScope(
    "create_discount",
    wholeEventCode(),
    fakeClient(DB_ROWS),
    "100% off regular tickets for five people only",
  );
  assertEquals(out.targets, [
    { target_kind: "ticket_type", target_id: REGULAR },
  ]);
  assertEquals(out.scope_kind, "items");
  assertEquals(out.max_total_uses, 5);
  // Not a discount: untouched.
  const other = { event_id: EVENT };
  assertEquals(
    await bindDiscountTicketScope(
      "update_event",
      other,
      fakeClient(DB_ROWS),
      "regular tickets only",
    ),
    other,
  );
});

Deno.test("#4599 B4: the server binder asks (DISCOUNT_PROPOSAL_INVALID) for an unknown tier and on a failed read", async () => {
  const unknown = await assertRejects(
    () =>
      bindDiscountTicketScope(
        "create_discount",
        wholeEventCode(),
        fakeClient(DB_ROWS),
        "100% off table tickets only",
      ),
    ToolError,
  );
  assertEquals(unknown.code, DISCOUNT_PROPOSAL_REFUSED_CODE);
  const failed = await assertRejects(
    () =>
      bindDiscountTicketScope(
        "create_discount",
        wholeEventCode(),
        fakeClient(DB_ROWS, { fail: true }),
        "100% off regular tickets only",
      ),
    ToolError,
  );
  assertEquals(failed.code, DISCOUNT_PROPOSAL_REFUSED_CODE);
});

function scopeClient(events: Row[], tiers: Row[]): SupabaseClient {
  return {
    from(table: string) {
      const rows: Row[] = table === "events" ? events : tiers;
      const chain = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        is: () => chain,
        limit: () => chain,
        then: (resolve: (value: unknown) => unknown) =>
          resolve({ data: rows, error: null }),
      };
      return chain;
    },
  } as unknown as SupabaseClient;
}

// Retest 18 (P1c): Detty and Amapiano both sell "Regular".
const DETTY = EVENT;
const AMAPIANO = OTHER_EVENT;
const DETTY_REGULAR = REGULAR;
const AMAPIANO_REGULAR = OTHER_REGULAR;
const TWO_EVENTS: Row[] = [
  { id: DETTY, title: "Detty December Weekend" },
  { id: AMAPIANO, title: "Amapiano Sundays" },
];
const TWO_EVENT_TIERS: Row[] = [
  { id: DETTY_REGULAR, name: "Regular", event_id: DETTY },
  { id: VIP, name: "VIP", event_id: DETTY },
  { id: AMAPIANO_REGULAR, name: "Regular", event_id: AMAPIANO },
];
const tierCode = (id: string) => ({
  ...wholeEventCode(),
  scope_kind: "items",
  targets: [{ target_kind: "ticket_type", target_id: id }],
});

Deno.test("#4599 B4 retest 18 (P1c): the narrowed Regular code passes on its own event; the whole-event code does not", async () => {
  const stated = await resolveAriStatedScope(
    scopeClient(TWO_EVENTS, TWO_EVENT_TIERS),
    BRAND,
    "let the code only work for the regular ticket",
  );
  assert(stated);
  assertEquals(
    proposalScopeIssue({
      toolName: "create_discount",
      args: tierCode(DETTY_REGULAR),
      statedScope: stated,
      codeEventIds: [DETTY],
    }),
    null,
  );
  assertEquals(
    ariProposalMatchesStatedScope(tierCode(DETTY_REGULAR), stated, [DETTY]),
    true,
  );
  assert(
    proposalScopeIssue({
      toolName: "create_discount",
      args: wholeEventCode(),
      statedScope: stated,
      codeEventIds: [DETTY],
    }) !== null,
  );
});

Deno.test("#4599 B4 retest 18 (P1c): a Detty Regular code put on Amapiano's Regular is refused", async () => {
  const stated = await resolveAriStatedScope(
    scopeClient(TWO_EVENTS, TWO_EVENT_TIERS),
    BRAND,
    "Make it only for the Detty Regular tickets.",
  );
  assert(stated);
  assertEquals(stated.targetIds, [DETTY_REGULAR]);
  assert(
    proposalScopeIssue({
      toolName: "create_discount",
      args: tierCode(AMAPIANO_REGULAR),
      statedScope: stated,
    }) !== null,
  );
  assertEquals(
    ariProposalMatchesStatedScope(tierCode(AMAPIANO_REGULAR), stated),
    false,
  );
  // The code was for Detty, the model picked Amapiano's Regular: refused.
  const unnamed = await resolveAriStatedScope(
    scopeClient(TWO_EVENTS, TWO_EVENT_TIERS),
    BRAND,
    "Make it only for the Regular tickets.",
  );
  assert(unnamed);
  assert(
    proposalScopeIssue({
      toolName: "create_discount",
      args: tierCode(AMAPIANO_REGULAR),
      statedScope: unnamed,
      codeEventIds: [DETTY],
    }) !== null,
  );
  // No event anywhere and two events sell Regular: fail closed.
  assert(
    proposalScopeIssue({
      toolName: "create_discount",
      args: tierCode(AMAPIANO_REGULAR),
      statedScope: unnamed,
    }) !== null,
  );
});

Deno.test("#4599 B4: every proposal path runs the ticket-scope check and the card names the tickets", async () => {
  const source = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  const base = source.slice(
    source.indexOf("async function commitPendingTurnBase("),
  );
  const bind = base.indexOf("await bindDiscountTicketScope(");
  const resolve = base.indexOf("await resolveAriStatedScope(");
  assert(bind > 0 && bind < resolve);
  assertMatch(source, /`\$\{row\.name\} tickets\$\{eventTitle\}`/);
});

// Retest 18: event tiers Regular, VIP, Regular Early Bird, Table for 4;
// the proposal is the whole event.
const REB = "33333333-3333-4333-8333-333333333334";
const TABLE = "33333333-3333-4333-8333-333333333335";
const TIERS4: DiscountEventTier[] = [
  ...TIERS,
  { id: REB, name: "Regular Early Bird", event_id: EVENT },
  { id: TABLE, name: "Table for 4", event_id: EVENT },
];

function scope(text: string, tiers: DiscountEventTier[] = TIERS4) {
  return discountTicketScope({
    args: wholeEventCode({ code: "FREE5" }),
    hostText: text,
    tiers,
    eventTitles: ["Detty December Weekend"],
  });
}

function targetIds(text: string): string[] | string {
  const verdict = scope(text);
  if (verdict.kind === "retarget") {
    return (verdict.args.targets as Array<{ target_id: string }>).map((t) =>
      t.target_id
    ).sort();
  }
  return verdict.kind;
}

Deno.test("#4599 B4 retest 18 (P1a): any exclusion asks, listing the event's ticket types", () => {
  for (
    const text of [
      "100% off all but VIP tickets",
      "free code for every ticket but VIP",
      "100% off everything except regular",
      "free for tickets other than VIP",
      "make it free, not for VIP tickets",
      "free for all tickets apart from VIP",
      "free for everyone besides the VIP tickets",
      "free for all tickets excluding Table for 4",
      "not only regular tickets, all of them",
    ]
  ) {
    const verdict = scope(text);
    assertEquals(verdict.kind, "ask", text);
    if (verdict.kind !== "ask") continue;
    assertMatch(verdict.message, /Which ticket types should FREE5 cover\?/);
    assertMatch(
      verdict.message,
      /Regular, VIP, Regular Early Bird or Table for 4/,
    );
  }
});

Deno.test("#4599 B4 retest 18 (P1b): plurals and possessives of a ticket type resolve to it", () => {
  for (
    const text of [
      "100% off regulars only",
      "free for the regular ones",
      "make it free for regular's tickets",
      "Create a 100% code for regular tickets for five people only",
      "100% off, only for the regular ticket",
      "NGN 5,000 off regular tickets",
    ]
  ) assertEquals(targetIds(text), [REGULAR], text);
  assertEquals(targetIds("free code, VIP only"), [VIP]);
  assertEquals(targetIds("VIPs only"), [VIP]);
  assertEquals(targetIds("free Table for 4 tickets only"), [TABLE]);
  assertEquals(targetIds("free code for Regular Early Bird tickets"), [REB]);
  assertEquals(targetIds("100% off only regular early bird tickets"), [REB]);
});

Deno.test("#4599 B4 retest 18 (P1b): a ticket-type word that names no one type asks; never a whole-event code", () => {
  for (
    const text of [
      "only early bird tickets free",
      "Give our regular customers 10% off",
      "a regular discount of 10%",
      "free for VIP or regular",
      "100% off only student tickets",
      "students only",
      "free for the General tickets",
      "free for the early bird tickets",
    ]
  ) assertEquals(scope(text).kind, "ask", text);
  assertEquals(
    scope("free for the General tickets", [
      ...TIERS4,
      {
        id: "33333333-3333-4333-8333-333333333336",
        name: "General Admission",
        event_id: EVENT,
      },
    ]).kind,
    "ask",
  );
});

Deno.test("#4599 B4 retest 18 (P2): several named types are all covered", () => {
  for (
    const text of [
      "free for VIP and regular tickets",
      "regular and VIP tickets free",
      "only VIP and Regular",
      "free for VIP, Regular and Table for 4 tickets",
    ]
  ) {
    const ids = targetIds(text);
    assert(Array.isArray(ids), text);
    assert(ids.includes(VIP) && ids.includes(REGULAR), text);
  }
  assertEquals(
    targetIds("free for VIP, Regular and Table for 4 tickets"),
    [REGULAR, VIP, TABLE].sort(),
  );
});

Deno.test("#4599 B4 retest 18: no ticket words keeps the whole-event code (unchanged)", () => {
  for (
    const text of [
      "Create a 100% code for Detty, 5 uses",
      "100% off only for Detty",
    ]
  ) assertEquals(scope(text).kind, "unchanged", text);
});

// Retest 19: the model (not the server) asks the follow-up, and the host's
// ticket type was in the message before. Event "Detty December Weekend".
function flow(
  history: Array<{ role: string; text: string; toolName?: string }>,
  current: string,
) {
  const text = ariScopeTextForTurn(history, current);
  return {
    text,
    verdict: discountTicketScope({
      args: wholeEventCode({ code: "FREE5" }),
      hostText: text,
      tiers: TIERS4,
      eventTitles: ["Detty December Weekend"],
    }),
  };
}

Deno.test("#4599 B4 retest 19: a ticket type named before the model's 'Which event?' still narrows the code", () => {
  for (
    const current of ["Detty December Weekend", "Detty December Weekend only"]
  ) {
    const { text, verdict } = flow([
      { role: "user", text: "Make a 100% code for regular tickets, 5 uses" },
      { role: "assistant", text: "Which event is it for?" },
    ], current);
    assertEquals(verdict.kind, "retarget", current);
    if (verdict.kind !== "retarget") continue;
    assertEquals(verdict.args.targets, [
      { target_kind: "ticket_type", target_id: REGULAR },
    ]);
    // The server refuse-check reads the same words: a whole-event code fails.
    assert(
      proposalScopeIssue({
        toolName: "create_discount",
        args: wholeEventCode(),
        hostText: text,
      }) !== null,
      current,
    );
  }
});

Deno.test("#4599 B4 retest 19: an exclusion named before the model's 'Which event?' still asks", () => {
  const { verdict } = flow([
    { role: "user", text: "free code for everyone except VIP" },
    { role: "assistant", text: "Which event should FREE5 cover?" },
  ], "Detty December Weekend");
  assertEquals(verdict.kind, "ask");
});

Deno.test("#4599 B4 retest 19: a ticket type from a finished discount never leaks into the next one", () => {
  const { text, verdict } = flow([
    { role: "user", text: "Make VIPFREE free for VIP tickets" },
    {
      role: "assistant",
      text: "Here's VIPFREE for you to confirm.",
      toolName: "create_discount",
    },
    { role: "assistant", text: "VIPFREE is live." },
  ], "Now make ALL50, 50% off for Detty December Weekend");
  assertEquals(text, "Now make ALL50, 50% off for Detty December Weekend");
  assertEquals(verdict.kind, "unchanged");
  // Control: with no card in between, the same VIP words do carry.
  const carried = flow([
    { role: "user", text: "Make VIPFREE free for VIP tickets" },
    { role: "assistant", text: "Which event is it for?" },
  ], "Now make ALL50, 50% off for Detty December Weekend");
  assertEquals(carried.verdict.kind, "retarget");
  // A cancelled card is a boundary too (the proposal row is what ends it).
  assertEquals(
    flow([
      { role: "user", text: "free code for regular tickets" },
      { role: "assistant", text: "Confirm?", toolName: "create_discount" },
      { role: "user", text: "cancel that" },
    ], "Make DETTY20, 20% off for Detty December Weekend").verdict.kind,
    "unchanged",
  );
});

Deno.test("#4599 B4 retest 20: a ticket type 4+ host turns back still applies (the window runs to the last card)", () => {
  assertEquals(ARI_SCOPE_MAX_OWNER_TURNS, 30);
  const history = [
    { role: "user", text: "free code for regular tickets" },
    { role: "assistant", text: "Which event?" },
    { role: "user", text: "hold on" },
    { role: "assistant", text: "Sure." },
    { role: "user", text: "what events do I have?" },
    { role: "assistant", text: "You have Detty December Weekend." },
    { role: "user", text: "ok thanks" },
    { role: "assistant", text: "Which event should the code cover?" },
  ];
  const { text, verdict } = flow(history, "Detty December Weekend");
  assert(text.includes("regular"));
  assertEquals(verdict.kind, "retarget");
  if (verdict.kind === "retarget") {
    assertEquals(verdict.args.targets, [
      { target_kind: "ticket_type", target_id: REGULAR },
    ]);
  }
});

Deno.test("#4599 B4 retest 20: a ticket type 10 host turns back still applies; an exclusion still asks", () => {
  const chatter = Array.from({ length: 9 }, (_, n) => [
    { role: "user", text: `side question ${n + 1}` },
    { role: "assistant", text: "Here you go." },
  ]).flat();
  const regular = flow([
    { role: "user", text: "free code for regular tickets" },
    { role: "assistant", text: "Which event?" },
    ...chatter,
  ], "Detty December Weekend");
  assertEquals(regular.verdict.kind, "retarget");
  const excluded = flow([
    { role: "user", text: "free code for everyone except VIP" },
    { role: "assistant", text: "Which event?" },
    ...chatter,
  ], "Detty December Weekend");
  assertEquals(excluded.verdict.kind, "ask");
  // A card in between still ends the window, however recent.
  const afterCard = flow([
    { role: "user", text: "free code for regular tickets" },
    { role: "assistant", text: "Confirm?", toolName: "create_discount" },
    ...chatter,
  ], "Make DETTY20, 20% off for Detty December Weekend");
  assertEquals(afterCard.verdict.kind, "unchanged");
});
