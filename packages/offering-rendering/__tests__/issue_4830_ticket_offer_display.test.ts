// MINGLA-INVARIANT: I-4830-OFFER-DISPLAY-FROM-SERVER | issue #4830 | Buyer surfaces render the tier offer and the quote's free object exactly as the server sent them: a malformed offer or free object reads as none, the add-more hint comes only from addForNext/nextFreeQty, and without an offer every summary is unchanged.
// issue #4830 pass 2 — the buyer-side display contract in ticketOffer.ts.
//
// FAILS-ON-REVERT: drop the `free.nextFreeQty > 0` guard in freeHint -> the
// "no more to earn" case shows an add-more hint and fails; return a hint for
// reason "ended" -> "offer ended" fails; drop the malformed-input checks in
// decodePublicTicketOffer -> "malformed offer" fails; make withDecodedFree keep
// a malformed `free` -> "malformed free" fails.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import type { TicketQuote } from "../discountQuote.ts";
import { discountReasonCopy } from "../discountReasonCopy.ts";
import {
  decodePublicTicketOffer,
  freeBarSubtitle,
  freeBlockedNotice,
  freeHint,
  freeShortfallNotice,
  freeSummaryHead,
  offerBadgeSubline,
  quoteFreeBlocked,
  quoteOfferName,
  withDecodedFree,
} from "../ticketOffer.ts";

const offer = { name: "Buy 2, get 1 free", buy: 2, get: 1, maxFreePerBuyer: null, endsAt: null };
const free = {
  quantity: 1,
  earnedQty: 1,
  offerName: "Buy 2, get 1 free",
  buy: 2,
  get: 1,
  addForNext: 2,
  nextFreeQty: 1,
  blocked: false,
  reason: "none" as const,
  outsideCapacity: false,
};
const line = (extra: Record<string, unknown> = {}) => ({
  ticketTypeId: "tt",
  ticketName: "Standard",
  quantity: 2,
  listUnitCents: 1000,
  netUnitCents: 500,
  lineListCents: 2000,
  lineNetCents: 1000,
  discountCents: 1000,
  discounts: [],
  ...extra,
});
const quote = (lines: unknown[]): TicketQuote => ({ lines } as unknown as TicketQuote);

Deno.test("#4830 tier offer decodes as sent; malformed reads as none", () => {
  assertEquals(decodePublicTicketOffer(offer)?.name, "Buy 2, get 1 free");
  assertEquals(decodePublicTicketOffer({ ...offer, freeLeft: 3 })?.freeLeft, 3);
  for (const bad of [null, {}, { ...offer, buy: 0 }, { ...offer, get: 1.5 }, { ...offer, name: "" },
    { ...offer, maxFreePerBuyer: 0 }, { ...offer, freeLeft: -1 }, { ...offer, endsAt: 7 }]) {
    assertEquals(decodePublicTicketOffer(bad), null, JSON.stringify(bad));
  }
});

Deno.test("#4830 badge sub-line: free left first, then the per-buyer limit", () => {
  const o = decodePublicTicketOffer(offer)!;
  assertEquals(offerBadgeSubline(o), null);
  assertEquals(offerBadgeSubline({ ...o, maxFreePerBuyer: 1 }), "1 free ticket per buyer");
  assertEquals(offerBadgeSubline({ ...o, freeLeft: 3, maxFreePerBuyer: 1 }), "3 free tickets left");
  assertEquals(offerBadgeSubline({ ...o, freeLeft: 0 }), "No free tickets left");
});

Deno.test("#4830 hint reads only the server's numbers", () => {
  assertEquals(freeHint(null), null);
  assertEquals(freeHint(free, { loading: true })?.text, "Checking free tickets…");
  assertEquals(freeHint({ ...free, quantity: 0, earnedQty: 0, addForNext: 1 })?.text, "Add 1 more to get 1 free");
  assertEquals(freeHint(free)?.text, "✓ 1 free ticket added · Add 2 more to get 1 free");
  // no more to earn: the server says nextFreeQty 0, so no add-more line
  assertEquals(freeHint({ ...free, nextFreeQty: 0 })?.text, "✓ 1 free ticket added");
  assertEquals(freeHint({ ...free, quantity: 0, reason: "buyer_cap" })?.tone, "neutral");
  assertEquals(freeHint({ ...free, quantity: 0, reason: "offer_cap" })?.text,
    "All free tickets have been given. Paid tickets are still on sale.");
  assertEquals(freeHint({ ...free, quantity: 0, reason: "capacity" })?.tone, "warning");
  assertEquals(freeHint({ ...free, quantity: 0, blocked: true, reason: "capacity" })?.tone, "error");
});

Deno.test("#4830 offer ended: no hint", () => {
  assertEquals(freeHint({ ...free, quantity: 0, reason: "ended" }), null);
});

Deno.test("#4830 summaries: head, bar, notices; none without an offer", () => {
  const q = quote([line({ free })]);
  assertEquals(freeSummaryHead(q), "3 tickets: 2 paid + 1 free");
  assertEquals(freeBarSubtitle(q), "3 tickets · 2 paid + 1 free");
  assertEquals(quoteOfferName(q), "Buy 2, get 1 free");
  const plain = quote([line()]);
  assertEquals(freeSummaryHead(plain), null);
  assertEquals(freeBarSubtitle(plain), null);
  assertEquals(quoteFreeBlocked(plain), false);
  assertEquals(freeShortfallNotice(plain), null);
  const short = quote([line({ free: { ...free, quantity: 0, reason: "capacity" } })]);
  assertEquals(freeShortfallNotice(short),
    "No free ticket with this order: not enough places left. You can still buy 2 paid.");
  const blocked = quote([line({ free: { ...free, quantity: 0, blocked: true, reason: "capacity" } })]);
  assertEquals(quoteFreeBlocked(blocked), true);
  assertEquals(freeBlockedNotice(blocked), "Not enough room for the free tickets. Change the number of tickets.");
  assertEquals(freeShortfallNotice(blocked), null);
});

Deno.test("#4830 malformed free on a quote line reads as no offer", () => {
  const decoded = withDecodedFree(quote([line({ free: { ...free, quantity: 5 } }), line({ free })]));
  assertEquals(decoded.lines[0].free, undefined);
  assertEquals(decoded.lines[1].free?.quantity, 1);
});

Deno.test("#4830 a code the offer excludes names the offer", () => {
  assertEquals(
    discountReasonCopy({ reason: "offer_exclusive", code: "SUMMER10", withName: "Buy 2, get 1 free" }),
    "This code can’t be used with Buy 2, get 1 free.",
  );
});

// #4830 rework 1: a quote without a lines array passes through instead of
// throwing (the #3281 experience add-on picker's reader double crashed here).
// FAILS ON REVERT: drop the Array.isArray guard in withDecodedFree.
Deno.test("withDecodedFree: a quote with no lines array is returned unchanged", () => {
  const bare = { totalMinor: 0 } as unknown as Parameters<typeof withDecodedFree>[0];
  assertEquals(withDecodedFree(bare), bare);
});
