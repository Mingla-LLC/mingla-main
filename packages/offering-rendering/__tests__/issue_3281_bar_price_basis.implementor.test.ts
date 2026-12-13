// MINGLA-INVARIANT: I-3281-BAR-PRICE-BASIS | issue #3281 | The buy bar's `priceBasis` is the all-in amount and currency of the exact ticket its price text was built from (the lowest paid sellable ticket), and is absent whenever the text is not that ticket's price.
// issue #3281 — the Explorer experience page's converted-price note ("≈ $74
// · charged in naira at checkout") converted the FIRST option even when the
// bar priced a different one (a free first option left the note on "All-in"
// while the bar read "From ₦20,000"). The bar now says which amount it
// priced; the note converts that.
//
// FAILS-ON-REVERT: drop `priceBasis` from the buy state → every basis case
// fails; pick the first paid ticket instead of the lowest → "cheaper later"
// fails; drop the `value > 0` guard → "non-free priced 0" fails; attach the
// basis to "From Free" → "paidFloor false + free" fails.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  resolveOfferingCta,
  type CtaState,
  type ResolveOfferingCtaInput,
} from "../offeringCta.ts";
import type { PublicTicketProps } from "../types.ts";

const PAST = "2000-01-01T00:00:00.000Z";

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

const free = (over: Partial<PublicTicketProps> = {}): PublicTicketProps =>
  tier({ id: "f", isFree: true, priceGbp: 0, priceAllInGbp: null, ...over });

const cta = (
  tickets: PublicTicketProps[],
  over: Partial<ResolveOfferingCtaInput> = {},
): CtaState =>
  resolveOfferingCta({
    variant: "published",
    bookable: true,
    tickets,
    currency: "GBP",
    paidFloor: true,
    ...over,
  });

const buy = (state: CtaState) => {
  if (state.kind !== "buy") throw new Error(`expected buy, got ${state.kind}`);
  return state;
};

Deno.test("#3281 free first + paid later → the basis is the paid ticket", () => {
  const state = buy(cta([free(), tier({ priceAllInGbp: 20 })]));
  assertEquals(state.price, "From £20");
  assertEquals(state.priceBasis, { allInMajor: 20, currency: "GBP" });
});

Deno.test("#3281 a cheaper later ticket is the basis, not the first", () => {
  const state = buy(cta([tier({ id: "a", priceAllInGbp: 30 }), tier({ id: "b", priceAllInGbp: 20 })]));
  assertEquals(state.price, "From £20");
  assertEquals(state.priceBasis, { allInMajor: 20, currency: "GBP" });
});

Deno.test("#3281 a tie keeps the first ticket (its currency)", () => {
  const state = buy(
    cta([
      tier({ id: "a", priceAllInGbp: 20, currency: "NGN" }),
      tier({ id: "b", priceAllInGbp: 20, currency: "USD" }),
    ]),
  );
  assertEquals(state.priceBasis, { allInMajor: 20, currency: "NGN" });
});

Deno.test("#3281 a sale all-in beats a plain price", () => {
  const state = buy(cta([tier({ id: "a", saleAllInGbp: 18, priceAllInGbp: 25 }), tier({ id: "b", priceAllInGbp: 20 })]));
  assertEquals(state.price, "From £18");
  assertEquals(state.priceBasis, { allInMajor: 18, currency: "GBP" });
});

Deno.test("#3281 the cheapest sold out → the next sellable ticket", () => {
  const state = buy(
    cta([tier({ id: "a", priceAllInGbp: 5, isUnlimited: false, capacity: 0 }), tier({ id: "b", priceAllInGbp: 9 })]),
  );
  assertEquals(state.price, "£9");
  assertEquals(state.priceBasis, { allInMajor: 9, currency: "GBP" });
});

Deno.test("#3281 sale-ended and door-only tickets are skipped while one sells", () => {
  const state = buy(
    cta([
      tier({ id: "a", priceAllInGbp: 4, saleEndAt: PAST }),
      tier({ id: "b", priceAllInGbp: 6, availableAt: "door" }),
      tier({ id: "c", priceAllInGbp: 12 }),
    ]),
  );
  assertEquals(state.price, "£12");
  assertEquals(state.priceBasis, { allInMajor: 12, currency: "GBP" });
});

Deno.test("#3281 all free → no buy state, no basis", () => {
  assertEquals(cta([free(), free({ id: "g" })]).kind, "free");
});

Deno.test("#3281 all door-only → unavailable", () => {
  assertEquals(cta([tier({ availableAt: "door" })]).kind, "unavailable");
});

// [TEST-MOD-APPROVED #3281 bundle 2] nothing pickable now no longer prices a
// fallback mix: the bar says why and is not tappable.
Deno.test("#3281 nothing sellable → the bar says why, with no price", () => {
  const state = cta([tier({ id: "a", priceAllInGbp: 5, availableAt: "door" }), tier({ id: "b", priceAllInGbp: 8, saleEndAt: PAST })]);
  assertEquals(state, { kind: "unavailable", title: "Pay at the door", subline: null, tappable: false });
});

Deno.test("#3281 every price null → no basis, text unchanged", () => {
  const state = buy(cta([tier({ priceAllInGbp: null, priceGbp: null })]));
  assertEquals(state.price, "");
  assertEquals("priceBasis" in state, false);
});

Deno.test("#3281 paidFloor false + a free tier → From Free, no basis", () => {
  const state = buy(cta([free(), tier()], { paidFloor: false }));
  assertEquals(state.price, "From Free");
  assertEquals("priceBasis" in state, false);
});

Deno.test("#3281 paidFloor false without a free tier keeps the basis", () => {
  const state = buy(cta([tier({ priceAllInGbp: 30 }), tier({ priceAllInGbp: 20 })], { paidFloor: false }));
  assertEquals(state.priceBasis, { allInMajor: 20, currency: "GBP" });
});

Deno.test("#3281 a non-free ticket priced 0 → no basis", () => {
  const state = buy(cta([tier({ id: "z", priceAllInGbp: 0, priceGbp: 0 }), tier({ priceAllInGbp: 9 })], { paidFloor: false }));
  assertEquals(state.price, "From Free");
  assertEquals("priceBasis" in state, false);
  const floor = buy(cta([tier({ id: "z", priceAllInGbp: 0, priceGbp: 0 }), tier({ priceAllInGbp: 9 })]));
  assertEquals("priceBasis" in floor, false);
});

Deno.test("#3281 a ticket with no currency takes the event's", () => {
  const state = buy(cta([tier({ currency: null })], { currency: "EUR" }));
  assertEquals(state.price, "€22");
  assertEquals(state.priceBasis, { allInMajor: 22, currency: "EUR" });
  const none = buy(cta([tier({ currency: null })], { currency: null }));
  assertEquals(none.priceBasis, { allInMajor: 22, currency: null });
});

// Byte-identical bar text: expected strings were read from the resolver
// before #3281 (same inputs, same output).
const SWEEP: Array<[string, PublicTicketProps[], string | null, boolean, string]> = [
  ["one paid", [tier()], "GBP", false, "£22"],
  ["one paid floor", [tier()], "GBP", true, "£22"],
  ["free + paid", [free(), tier()], "GBP", false, "From Free"],
  ["free + paid floor", [free(), tier()], "GBP", true, "From £22"],
  ["two paid distinct", [tier({ priceAllInGbp: 30 }), tier({ priceAllInGbp: 20 })], "GBP", false, "From £20"],
  ["two paid same", [tier(), tier({ id: "b" })], "GBP", false, "£22"],
  ["sale", [tier({ saleAllInGbp: 18 }), tier({ priceAllInGbp: 20 })], "GBP", true, "From £18"],
  ["naira", [tier({ currency: "NGN", priceGbp: 5000, priceAllInGbp: 5000 })], null, false, "₦5,000"],
  ["naira two", [tier({ currency: "NGN", priceAllInGbp: 5000 }), tier({ currency: "NGN", priceAllInGbp: 7500.5 })], null, true, "From ₦5,000"],
  ["decimals", [tier({ priceAllInGbp: 10.5 }), tier({ priceAllInGbp: 12 })], "GBP", false, "From £10.50"],
  ["no all-in", [tier({ priceAllInGbp: null, priceGbp: 15 })], "USD", false, "£15"],
  ["all null prices", [tier({ priceAllInGbp: null, priceGbp: null })], "GBP", false, ""],
  ["zero-priced non-free", [tier({ priceAllInGbp: 0, priceGbp: 0 }), tier({ priceAllInGbp: 9 })], "GBP", false, "From Free"],
  ["sold-out cheapest", [tier({ priceAllInGbp: 5, isUnlimited: false, capacity: 0 }), tier({ priceAllInGbp: 9 })], "GBP", true, "£9"],
  // [TEST-MOD-APPROVED #3281 bundle 2] "ended + door fallback" left the sweep:
  // with nothing pickable the bar is unavailable (case above).
  ["missing currency", [tier({ currency: null })], "EUR", false, "€22"],
  ["null currency both", [tier({ currency: null })], null, false, "22.00"],
];

Deno.test("#3281 the bar's price text is byte-identical to before", () => {
  for (const [name, tickets, currency, paidFloor, expected] of SWEEP) {
    const state = buy(cta(tickets, { currency, paidFloor }));
    assertEquals(state.price, expected, name);
    assertEquals(state.label, "Buy ticket", name);
    assertEquals(state.tappable, true, name);
  }
});
