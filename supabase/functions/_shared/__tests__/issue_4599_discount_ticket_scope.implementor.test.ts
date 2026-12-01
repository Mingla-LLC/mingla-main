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
  ariProposalMatchesStatedScope,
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
      "Give our regular customers 10% off with TOPZY",
    ]
  ) {
    assertEquals(
      discountTicketScope({
        args: wholeEventCode(),
        hostText: text,
        tiers: TIERS,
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
function fakeClient(
  rows: Row[],
  options: { fail?: boolean } = {},
): SupabaseClient {
  return {
    from(table: string) {
      assertEquals(table, "ticket_types");
      let out = [...rows];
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

Deno.test("#4599 B4: the stated-scope backstop accepts the narrowed Regular code on a multi-event brand", async () => {
  const client = {
    from(table: string) {
      const rows: Row[] = table === "events"
        ? [{ id: EVENT, title: "Night One" }, {
          id: OTHER_EVENT,
          title: "Night Two",
        }]
        : DB_ROWS;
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
  const stated = await resolveAriStatedScope(
    client,
    BRAND,
    "let the code only work for the regular ticket",
  );
  assert(stated);
  assertEquals(
    [...(stated.targetIds ?? [])].sort(),
    [OTHER_REGULAR, REGULAR].sort(),
  );
  const narrowed = {
    ...wholeEventCode(),
    scope_kind: "items",
    targets: [{ target_kind: "ticket_type", target_id: REGULAR }],
  };
  assertEquals(
    proposalScopeIssue({
      toolName: "create_discount",
      args: narrowed,
      statedScope: stated,
    }),
    null,
  );
  assertEquals(ariProposalMatchesStatedScope(narrowed, stated), true);
  // The whole-event code is still refused by the backstop.
  assert(
    proposalScopeIssue({
      toolName: "create_discount",
      args: wholeEventCode(),
      statedScope: stated,
    }) !== null,
  );
  assertEquals(
    ariProposalMatchesStatedScope({
      ...narrowed,
      targets: [{ target_kind: "ticket_type", target_id: VIP }],
    }, stated),
    false,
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
