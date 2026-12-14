// MINGLA-INVARIANT: I-ARI-TICKET-SCOPE-REMEMBERED | issue #4599 | A ticket limit the host states for a discount ("regular tickets only") is kept in the conversation brief and on the card, passed with the current words to bindDiscountTicketScope on later turns ("yes do it"), and re-checked by agent-confirm-action before the write: a code that would cover more tickets than the host allowed is not written.
//
// Live failure (11-26, audit P7): a host asked about 8 times to limit a free
// code to Regular tickets; "ok make it" lost the limit and 16 codes went out
// valid on every tier (28 free tickets used).
//
// FAILS-ON-REVERT: on eb53a61fa3 the brief had no ticket limit, the scope
// text was the current message only, and Confirm never re-checked the scope.

import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ariBriefAfterOutcome,
  ariScopeTextWithTicketScope,
  buildAriConversationBrief,
} from "../../_shared/ariConversationBrief.ts";
import { discountTicketScope } from "../../_shared/ariDiscountArgs.ts";
import {
  discountTicketScopeIssueAtConfirm,
  rememberedTicketScope,
} from "../ticketScopeAtConfirm.ts";

const BRAND = { id: "00000000-0000-4000-8000-0000000000b1", name: "Harmattan Club" };
const EVENT = "00000000-0000-4000-8000-0000000000e1";
const REGULAR = "00000000-0000-4000-8000-0000000000a1";
const VIP = "00000000-0000-4000-8000-0000000000a2";
const TIERS = [
  { id: REGULAR, name: "Regular", event_id: EVENT },
  { id: VIP, name: "VIP", event_id: EVENT },
];

// deno-lint-ignore no-explicit-any
function tierClient(): any {
  return {
    from(table: string) {
      const data = table === "ticket_types"
        ? TIERS
        : table === "events"
        ? [{ id: EVENT, title: "Afrobeats Live at Harmattan Hall" }]
        : [];
      const self: Record<string, unknown> = {};
      for (const method of ["select", "in", "is", "eq", "limit"]) {
        self[method] = () => self;
      }
      self.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data, error: null }).then(resolve);
      return self;
    },
  };
}

Deno.test("#4599 P7: the brief keeps the host's ticket limit across turns", () => {
  const first = buildAriConversationBrief({
    brand: BRAND,
    ticketScopeFrom: "Make TUNKEE 100% off, regular tickets only",
  });
  assertEquals(
    first.ticket_scope?.text,
    "Make TUNKEE 100% off, regular tickets only",
  );
  const second = buildAriConversationBrief({
    previous: first,
    brand: BRAND,
    ticketScopeFrom: "yes do it",
  });
  assertEquals(second.ticket_scope, first.ticket_scope);
  // A new ticket ask with no limit replaces it.
  const wider = buildAriConversationBrief({
    previous: second,
    brand: BRAND,
    ticketScopeFrom: "make a new code for all tickets",
  });
  assertEquals(wider.ticket_scope, undefined);
  // A done write ends it.
  const done = ariBriefAfterOutcome({
    previous: second,
    brandId: BRAND.id,
    outcome: "executed",
    receiptTitle: "Discount saved",
  });
  assertEquals(done?.ticket_scope, undefined);
});

Deno.test("#4599 P7: 'yes do it' after 'regular tickets only' targets the Regular ticket type", () => {
  const brief = buildAriConversationBrief({
    brand: BRAND,
    ticketScopeFrom: "Make TUNKEE 100% off, regular tickets only",
  });
  const scopeText = ariScopeTextWithTicketScope(
    "yes do it",
    brief.ticket_scope?.text,
  );
  const verdict = discountTicketScope({
    args: {
      code: "TUNKEE",
      targets: [{ target_kind: "event", target_id: EVENT }],
    },
    hostText: scopeText,
    tiers: TIERS,
    eventTitles: ["Afrobeats Live at Harmattan Hall"],
  });
  assertEquals(verdict.kind, "retarget");
  if (verdict.kind === "retarget") {
    assertEquals(verdict.args.targets, [
      { target_kind: "ticket_type", target_id: REGULAR },
    ]);
  }
  // The turn's own words about tickets win over the remembered limit.
  assertEquals(
    ariScopeTextWithTicketScope("VIP tickets too", "regular tickets only"),
    "VIP tickets too",
  );
});

Deno.test("#4599 P7: Confirm refuses a code that covers more tickets than the host allowed", async () => {
  const brief = buildAriConversationBrief({
    brand: BRAND,
    ticketScopeFrom: "Make TUNKEE 100% off, regular tickets only",
  });
  const wide = await discountTicketScopeIssueAtConfirm({
    client: tierClient(),
    args: {
      brand_id: BRAND.id,
      code: "TUNKEE",
      targets: [{ target_kind: "event", target_id: EVENT }],
    },
    brief,
    brandId: BRAND.id,
    storedArgs: {},
  });
  assertEquals(wide?.reason, "would_widen");
  const narrow = await discountTicketScopeIssueAtConfirm({
    client: tierClient(),
    args: {
      brand_id: BRAND.id,
      code: "TUNKEE",
      targets: [{ target_kind: "ticket_type", target_id: REGULAR }],
    },
    brief,
    brandId: BRAND.id,
    storedArgs: {},
  });
  assertEquals(narrow, null);
  // No brief (memory off): the limit the card was built for is used.
  assertEquals(
    rememberedTicketScope({
      brief: null,
      brandId: BRAND.id,
      storedArgs: {
        __proposal_context: { stated_ticket_scope: "regular tickets only" },
      },
    }),
    "regular tickets only",
  );
  // No limit said: nothing to check.
  assertEquals(
    await discountTicketScopeIssueAtConfirm({
      client: tierClient(),
      args: { code: "X", targets: [] },
      brief: null,
      brandId: BRAND.id,
      storedArgs: {},
    }),
    null,
  );
});

Deno.test("#4599 P7: agent-chat and agent-confirm-action both use the remembered limit", async () => {
  const chat = await Deno.readTextFile(
    new URL("../../agent-chat/index.ts", import.meta.url),
  );
  assert(chat.includes("const scopeText = ariScopeTextWithTicketScope("));
  assert(chat.includes("baseProposalContext.stated_ticket_scope = statedTicketScope;"));
  assertEquals(chat.match(/ticketScopeFrom: /g)?.length, 2);
  const confirm = await Deno.readTextFile(
    new URL("../index.ts", import.meta.url),
  );
  const check = confirm.indexOf("await discountTicketScopeIssueAtConfirm(");
  const claim = confirm.indexOf("const claimResponse = await ensureFinalClaim();");
  assert(check > 0 && check < claim, `${check} ${claim}`);
});
