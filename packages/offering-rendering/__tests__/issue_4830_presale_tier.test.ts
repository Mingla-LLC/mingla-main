// MINGLA-INVARIANT: I-4830-PRESALE-TIER-NOT-SELLABLE | issue #4830 | A ticket whose sale start is in the future is never quantity-pickable on the public tier card or the Host preview; it reads "On sale soon" (the floating bar's words) and never an availability count.
// issue #4830 Bug B — the shared pre-sale state for one tier.
//
// The tier card (packages/offering-rendering/EventOfferingBody.tsx) reads
// ticketIsSellable + ticketStateWord from offeringCta.ts, and the Host preview
// (mingla-business PreviewEventView.tsx) reads ticketSaleNotStarted. These are
// pure, so the proof runs in Deno; the source checks pin that both consumers
// use the shared predicates.
//
// FAILS-ON-REVERT: delete `&& !ticketSaleNotStarted(t)` from ticketIsSellable
// -> "a future start is not sellable" fails; delete the PRE_SALE_STATE_WORD
// branch from ticketStateWord -> "reads On sale soon" fails.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  computeOfferingVariant,
  PRE_SALE_STATE_WORD,
  ticketIsSellable,
  ticketSaleNotStarted,
  ticketStateWord,
} from "../offeringCta.ts";
import type { PublicEventProps, PublicTicketProps } from "../types.ts";

const HOUR = 60 * 60 * 1000;

const tier = (over: Partial<PublicTicketProps> = {}): PublicTicketProps =>
  ({
    id: "t1",
    name: "Night Pass",
    description: null,
    priceGbp: 20,
    priceAllInGbp: 22,
    currency: "GBP",
    isFree: false,
    isUnlimited: false,
    capacity: 250,
    visibility: "visible",
    passwordProtected: false,
    password: null,
    saleStartAt: null,
    saleEndAt: null,
    approvalRequired: false,
    waitlistEnabled: false,
    availableAt: "online",
    displayOrder: 0,
    ...over,
  }) as PublicTicketProps;

const iso = (offsetMs: number): string =>
  new Date(Date.now() + offsetMs).toISOString();

Deno.test("#4830 B a future start is not sellable and reads On sale soon", () => {
  const t = tier({ saleStartAt: iso(24 * HOUR) });
  assertEquals(ticketSaleNotStarted(t), true);
  assertEquals(ticketIsSellable(t), false);
  assertEquals(ticketStateWord(t, false), "On sale soon");
  assertEquals(PRE_SALE_STATE_WORD, "On sale soon");
});

Deno.test("#4830 B a past start (1 s ago), null or unparseable start is sellable", () => {
  for (const saleStartAt of [iso(-1000), null, "not-a-date"]) {
    const t = tier({ saleStartAt });
    assertEquals(ticketSaleNotStarted(t), false, String(saleStartAt));
    assertEquals(ticketIsSellable(t), true, String(saleStartAt));
    assertEquals(ticketStateWord(t, false), null, String(saleStartAt));
  }
});

Deno.test("#4830 B the boundary is strict: a start equal to now is on sale", () => {
  const now = Date.parse("2026-12-10T23:00:00.000Z");
  assertEquals(
    ticketSaleNotStarted({ saleStartAt: "2026-12-10T23:00:00.000Z" }, now),
    false,
  );
  assertEquals(
    ticketSaleNotStarted({ saleStartAt: "2026-12-10T23:00:01.000Z" }, now),
    true,
  );
});

Deno.test("#4830 B mixed tiers: only the pre-sale tier is gated, the page stays published", () => {
  const onSale = tier({ id: "a", saleStartAt: null });
  const preSale = tier({ id: "b", saleStartAt: iso(24 * HOUR) });
  assertEquals(ticketIsSellable(onSale), true);
  assertEquals(ticketIsSellable(preSale), false);
  const event = {
    status: "published",
    acquisitionState: null,
    tickets: [onSale, preSale],
  } as unknown as PublicEventProps;
  assertEquals(computeOfferingVariant(event, true), "published");
  const allPre = {
    status: "published",
    acquisitionState: null,
    tickets: [preSale],
  } as unknown as PublicEventProps;
  assertEquals(computeOfferingVariant(allPre, true), "pre-sale");
});

Deno.test("#4830 B blocking states keep their own words ahead of pre-sale", () => {
  const future = iso(24 * HOUR);
  assertEquals(ticketStateWord(tier({ saleStartAt: future, capacity: 0 }), false), "Sold out");
  assertEquals(
    ticketStateWord(tier({ saleStartAt: future, visibility: "disabled" }), false),
    "Sales paused",
  );
  assertEquals(ticketStateWord(tier({ saleStartAt: future }), true), "Not on your days");
});

Deno.test("#4830 B the tier card and the Host preview read the shared predicates", async () => {
  const root = new URL("../../../", import.meta.url);
  const body = await Deno.readTextFile(
    new URL("packages/offering-rendering/EventOfferingBody.tsx", root),
  );
  assertEquals(body.includes("ticketStateWord(ticket, offChosenDays)"), true);
  assertEquals(body.includes("ticketIsSellable(ticket) && !offChosenDays"), true);
  const preview = await Deno.readTextFile(
    new URL("mingla-business/src/components/event/PreviewEventView.tsx", root),
  );
  assertEquals(preview.includes("ticketSaleNotStarted(ticket)"), true);
  assertEquals(preview.includes("PRE_SALE_STATE_WORD"), true);
});
