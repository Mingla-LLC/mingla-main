// Issue #3645 (bundle C) — the shared decoder and sentence the Explorer cart,
// the Host / buyer web checkout pages and both create-time refusal mappers use
// when a discounted ticket charge falls under the payment provider's minimum.
//
// FAILS-ON-REVERT: let a malformed floor through, look the floor up anywhere
// but the server's value, or lose the no-code wording -> the matching case fails.

import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  CHECKOUT_BELOW_PROVIDER_MINIMUM,
  decodeProviderMinimum,
  doorCodeProviderMinimumCopy,
  providerMinimumAmountText,
  quoteUsesDiscountCode,
  TICKET_PROVIDER_MINIMUM_FALLBACK_COPY,
  ticketProviderMinimumCopy,
  ticketProviderMinimumRefusalCopy,
} from "../ticketProviderMinimum.ts";

Deno.test("#3645 the token matches the server refusal", () => {
  assertEquals(CHECKOUT_BELOW_PROVIDER_MINIMUM, "checkout_below_provider_minimum");
});

Deno.test("#3645 a valid floor decodes, currency upper-cased", () => {
  assertEquals(decodeProviderMinimum({ minCents: 10_000, currency: "ngn" }), {
    minCents: 10_000,
    currency: "NGN",
  });
  // A refusal body decodes the same way (extra fields ignored).
  assertEquals(
    decodeProviderMinimum({
      error: CHECKOUT_BELOW_PROVIDER_MINIMUM,
      minCents: 30,
      currency: "GBP",
    }),
    { minCents: 30, currency: "GBP" },
  );
});

Deno.test("#3645 a missing or malformed floor is dropped, never guessed", () => {
  const bad: unknown[] = [
    undefined,
    null,
    "10000",
    [],
    {},
    { minCents: 10_000 },
    { currency: "NGN" },
    { minCents: "10000", currency: "NGN" },
    { minCents: 0, currency: "NGN" },
    { minCents: -1, currency: "NGN" },
    { minCents: 1.5, currency: "NGN" },
    { minCents: Number.NaN, currency: "NGN" },
    { minCents: Number.POSITIVE_INFINITY, currency: "NGN" },
    { minCents: 2 ** 60, currency: "NGN" },
    { minCents: 100, currency: "" },
    { minCents: 100, currency: "NAIRA" },
    { minCents: 100, currency: 566 },
  ];
  for (const value of bad) {
    assertEquals(decodeProviderMinimum(value), undefined, JSON.stringify(value));
  }
});

Deno.test("#3645 the amount is the server's floor, naira as ₦ on every engine", () => {
  assertEquals(providerMinimumAmountText({ minCents: 10_000, currency: "NGN" }), "₦100.00");
  assertEquals(providerMinimumAmountText({ minCents: 30, currency: "GBP" }), "£0.30");
  assertEquals(providerMinimumAmountText({ minCents: 50, currency: "EUR" }), "€0.50");
  // An odd floor is shown as sent, not rounded to a table value.
  assertEquals(providerMinimumAmountText({ minCents: 77, currency: "NGN" }), "₦0.77");
});

Deno.test("#3645 an unknown ISO code still reads as an amount", () => {
  const text = providerMinimumAmountText({ minCents: 1_500, currency: "XYZ" });
  assertEquals(text.includes("15.00"), true, text);
});

Deno.test("#3645 with a code the sentence says to remove it", () => {
  assertEquals(
    ticketProviderMinimumCopy({ minCents: 10_000, currency: "NGN" }, { withCode: true }),
    "With this code the total is below ₦100.00, the smallest amount the payment provider can charge. Remove the code or add more tickets.",
  );
});

Deno.test("#3645 a sale price or automatic discount has no code to remove", () => {
  const text = ticketProviderMinimumCopy(
    { minCents: 10_000, currency: "NGN" },
    { withCode: false },
  );
  assertEquals(
    text,
    "This total is below ₦100.00, the smallest amount the payment provider can charge. Add more tickets to continue.",
  );
  assertEquals(text.includes("code"), false);
});

Deno.test("#3645 only a typed code counts as a code", () => {
  assertEquals(quoteUsesDiscountCode({ discounts: [{ kind: "code" }] }), true);
  assertEquals(
    quoteUsesDiscountCode({ discounts: [{ kind: "sale_price" }, { kind: "automatic" }] }),
    false,
  );
  assertEquals(quoteUsesDiscountCode({ discounts: [] }), false);
  assertEquals(quoteUsesDiscountCode({ discounts: null }), false);
  assertEquals(quoteUsesDiscountCode(null), false);
});

Deno.test("#3645 the fallback names no amount", () => {
  assertEquals(/\d/.test(TICKET_PROVIDER_MINIMUM_FALLBACK_COPY), false);
});

Deno.test("#3645 the create refusal says the buyer was not charged", () => {
  const floor = { minCents: 10_000, currency: "NGN" };
  assertEquals(
    ticketProviderMinimumRefusalCopy(floor, { withCode: true }),
    `${ticketProviderMinimumCopy(floor, { withCode: true })} You have not been charged.`,
  );
  assertEquals(
    ticketProviderMinimumRefusalCopy(floor, { withCode: false }),
    `${ticketProviderMinimumCopy(floor, { withCode: false })} You have not been charged.`,
  );
  // An unreadable floor: the fallback, still saying nothing was charged.
  assertEquals(
    ticketProviderMinimumRefusalCopy(undefined, { withCode: false }),
    `${TICKET_PROVIDER_MINIMUM_FALLBACK_COPY} You have not been charged.`,
  );
});

Deno.test("#3645 a door guest is sent back to the host, never told to change the basket", () => {
  const text = doorCodeProviderMinimumCopy({ minCents: 10_000, currency: "NGN" });
  assertEquals(
    text,
    "This code's total is below ₦100.00, the smallest amount the payment provider can charge, so it can't be paid. Ask the host for a new code. You have not been charged.",
  );
  const fallback = doorCodeProviderMinimumCopy(undefined);
  assertEquals(/\d/.test(fallback), false);
  for (const copy of [text, fallback]) {
    assertEquals(copy.includes("Remove the code"), false);
    assertEquals(copy.includes("add more tickets"), false);
    assertEquals(copy.includes("Ask the host for a new code"), true);
  }
});
