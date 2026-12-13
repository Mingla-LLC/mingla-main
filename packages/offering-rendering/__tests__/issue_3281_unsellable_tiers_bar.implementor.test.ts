// issue #3281 (bundle 2) — the bar reads only tiers a buyer can pick now
// (ticketIsSellable). A tier not yet on sale, or paused, never sets "From";
// with nothing pickable the bar is not tappable and its word is one a tier
// card shows (ticketStateWord), the most hopeful first. A sold-out tier with a
// waitlist wins: joining is the one thing a buyer can do.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  resolveOfferingCta,
  ticketStateWord,
  type CtaState,
} from "../offeringCta.ts";
import type { PublicTicketProps } from "../types.ts";
import { nextTicketSaleBoundaryDelayMs, waitlistTicketFor } from "../waitlistTicket.ts";

const PAST = "2000-01-01T00:00:00.000Z";
const FUTURE = "2999-01-01T00:00:00.000Z";
const tier = (over: Partial<PublicTicketProps> = {}): PublicTicketProps =>
  ({
    id: "t",
    name: "T",
    description: null,
    priceGbp: 20,
    priceAllInGbp: 22,
    currency: "GBP",
    isFree: false,
    isUnlimited: true,
    capacity: null,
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
const cta = (tickets: PublicTicketProps[], paidFloor?: boolean): CtaState =>
  resolveOfferingCta({ variant: "published", bookable: true, tickets, currency: "GBP", paidFloor });
const no = (title: string): CtaState => ({ kind: "unavailable", title, subline: null, tappable: false });

Deno.test("#3281 a cheaper pre-sale tier does not set From; the basis is the on-sale tier", () => {
  const state = cta([tier({ id: "a", priceAllInGbp: 30 }), tier({ id: "b", priceAllInGbp: 10, saleStartAt: FUTURE })]);
  assertEquals(state.kind === "buy" ? state.price : null, "£30");
  assertEquals(state.kind === "buy" ? state.priceBasis : null, { allInMajor: 30, currency: "GBP" });
});

Deno.test("#3281 a paused free tier does not make From Free", () => {
  const state = cta([tier({ id: "a" }), tier({ id: "f", isFree: true, priceAllInGbp: 0, priceGbp: 0, visibility: "disabled" })]);
  assertEquals(state.kind, "buy");
  assertEquals(state.kind === "buy" ? state.price : null, "£22");
});

Deno.test("#3281 a pre-sale cheapest option is ignored on a paid-floor experience too", () => {
  const state = cta([tier({ id: "a", priceAllInGbp: 30 }), tier({ id: "b", priceAllInGbp: 10, saleStartAt: FUTURE })], true);
  assertEquals(state.kind === "buy" ? state.price : null, "£30");
});

Deno.test("#3281 a sale that opened at this moment counts as on sale", () => {
  const now = new Date(Date.now() - 1000).toISOString();
  assertEquals(cta([tier({ saleStartAt: now })]).kind, "buy");
});

Deno.test("#3281 nothing pickable: the word a tier card shows, most hopeful first", () => {
  const soldOut = tier({ id: "s", isUnlimited: false, capacity: 0 });
  assertEquals(cta([soldOut, tier({ id: "e", saleStartAt: FUTURE })]), no("On sale soon"));
  assertEquals(cta([tier({ visibility: "disabled" })]), no("Sales paused"));
  assertEquals(cta([tier({ id: "x", saleEndAt: PAST }), tier({ id: "p", visibility: "disabled" })]), no("Sales paused"));
  assertEquals(cta([tier({ id: "d", availableAt: "door" }), soldOut]), no("Pay at the door"));
  assertEquals(cta([soldOut, tier({ id: "x", saleEndAt: PAST })]), no("Sold out"));
});

Deno.test("#3281 a tier both pre-sale and paused: the bar says what its card says", () => {
  const both = tier({ saleStartAt: FUTURE, visibility: "disabled" });
  const card = ticketStateWord(both, false);
  assertEquals(card, "Sales paused");
  assertEquals(cta([both]), no(card!));
});

Deno.test("#3281 a sold-out tier with a waitlist wins over pre-sale and paused", () => {
  const wl = tier({ id: "w", isUnlimited: false, capacity: 0, waitlistEnabled: true });
  assertEquals(cta([wl, tier({ id: "e", saleStartAt: FUTURE }), tier({ id: "p", visibility: "disabled" })]), {
    kind: "waitlist",
    label: "Join waitlist",
    tappable: true,
  });
});

Deno.test("#3281 a waitlist on a tier that is not sold out does not make the bar a waitlist", () => {
  const pausedWithWl = tier({ id: "p", visibility: "disabled", waitlistEnabled: true });
  const soldOut = tier({ id: "s", isUnlimited: false, capacity: 0 });
  assertEquals(cta([pausedWithWl, soldOut]), no("Sales paused"));
});

Deno.test("#3281 the waitlist bar opens the sold-out tier's list, not a pre-sale tier's", () => {
  const early = tier({ id: "early", saleStartAt: FUTURE, waitlistEnabled: true });
  const full = tier({ id: "full", isUnlimited: false, capacity: 0, waitlistEnabled: true });
  assertEquals(cta([early, full]).kind, "waitlist");
  assertEquals(waitlistTicketFor([early, full])?.id, "full");
  assertEquals(waitlistTicketFor([early]), undefined);
  assertEquals(waitlistTicketFor([{ ...full, visibility: "hidden" }]), undefined);
});

Deno.test("#3281 a sold-out tier that is also paused, ended or door-only offers no waitlist", () => {
  const blocked = [
    tier({ id: "paused", isUnlimited: false, capacity: 0, waitlistEnabled: true, visibility: "disabled" }),
    tier({ id: "ended", isUnlimited: false, capacity: 0, waitlistEnabled: true, saleEndAt: PAST }),
    tier({ id: "door", isUnlimited: false, capacity: 0, waitlistEnabled: true, availableAt: "door" }),
  ];
  for (const b of blocked) {
    // Beside a tier still to open: the bar says why, it offers no waitlist.
    assertEquals(cta([b, tier({ id: "early", saleStartAt: FUTURE })]).kind, "unavailable");
    // Alone: no waitlist, and the bar says what its card says.
    const alone = cta([b]);
    assertEquals(alone.kind, "unavailable");
    assertEquals((alone as { title: string }).title, ticketStateWord(b, false));
    assertEquals(waitlistTicketFor([b]), undefined);
  }
  // An eligible sold-out tier is picked even when a blocked one comes first.
  const full = tier({ id: "full", isUnlimited: false, capacity: 0, waitlistEnabled: true });
  assertEquals(waitlistTicketFor([blocked[0]!, full])?.id, "full");
});

Deno.test("#3281 the bar offers a waitlist exactly when the buyer page has a tier to open", () => {
  const shapes: PublicTicketProps[][] = [
    [tier({ id: "full", isUnlimited: false, capacity: 0, waitlistEnabled: true })],
    [tier({ id: "full", isUnlimited: false, capacity: 0 })],
    [tier({ id: "p", isUnlimited: false, capacity: 0, waitlistEnabled: true, visibility: "disabled" })],
    [tier({ id: "p", isUnlimited: false, capacity: 0, waitlistEnabled: true, visibility: "disabled" }), tier({ id: "full", isUnlimited: false, capacity: 0, waitlistEnabled: true })],
    [tier({ id: "full", isUnlimited: false, capacity: 0, waitlistEnabled: true }), tier({ id: "e", saleStartAt: FUTURE, waitlistEnabled: true })],
    [tier({ id: "full", isUnlimited: false, capacity: 0, waitlistEnabled: true }), tier({ id: "x", saleEndAt: PAST })],
  ];
  for (const tickets of shapes) {
    assertEquals(cta(tickets).kind === "waitlist", waitlistTicketFor(tickets) !== undefined);
  }
});

Deno.test("#3281 the buyer page wakes at the next tier sale opening or closing", () => {
  const now = Date.parse("2026-12-13T12:00:00Z");
  const at = (iso: string) => ({ saleStartAt: null, saleEndAt: null, ...JSON.parse(iso) });
  assertEquals(nextTicketSaleBoundaryDelayMs([], now), null);
  assertEquals(nextTicketSaleBoundaryDelayMs([at('{"saleStartAt":"2026-12-13T11:00:00Z"}')], now), null);
  assertEquals(
    nextTicketSaleBoundaryDelayMs(
      [at('{"saleStartAt":"2026-12-13T15:00:00Z"}'), at('{"saleEndAt":"2026-12-13T13:00:00Z"}')],
      now,
    ),
    3_600_000,
  );
  // Far ahead: capped under the 32-bit timer limit (it wakes, then re-arms).
  assertEquals(nextTicketSaleBoundaryDelayMs([at('{"saleStartAt":"2027-12-13T12:00:00Z"}')], now), 2_147_483_000);
});

