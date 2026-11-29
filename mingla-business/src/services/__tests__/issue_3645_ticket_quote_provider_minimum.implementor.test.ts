/**
 * Issue #3645 (bundle C) — the quote half on buyer web: `quoteTicketCheckout`
 * keeps the server's `providerMinimum` only when it is well formed, and
 * `quoteProviderMinimumBlock` (the one reading every pay surface uses) turns a
 * quote into the shared sentence, with the code named only when one applied.
 *
 * Fed through the REAL `quoteTicketCheckout` with only the transport mocked.
 *
 * FAILS ON REVERT: drop `decodeProviderMinimum` from ticketQuoteService.ts and
 * the malformed cases keep their raw value; drop `quoteUsesDiscountCode` from
 * quoteProviderMinimum.ts and the sale-price case names a code.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";
import {
  CHECKOUT_BELOW_PROVIDER_MINIMUM,
  ticketProviderMinimumCopy,
  ticketProviderMinimumRefusalCopy,
} from "@mingla/offering-rendering/ticketProviderMinimum";

const request = jest.fn<(body: Record<string, unknown>) => Promise<unknown>>();

jest.mock("../ticketCheckoutService", () => ({
  invokeTicketCheckoutRequest: request,
}));

import { quoteTicketCheckout, type TicketQuoteInput } from "../ticketQuoteService";
import { quoteProviderMinimumBlock } from "../../components/checkout/quoteProviderMinimum";
import {
  CHECKOUT_BELOW_PROVIDER_MINIMUM_FALLBACK_MESSAGE,
  CHECKOUT_BELOW_PROVIDER_MINIMUM_TOKEN,
} from "../checkoutErrorCopy";

const input = {
  eventId: "36450000-0000-4000-8000-000000000001",
  surface: "web",
  buyer: {
    name: "",
    email: "",
    phone: "",
    phoneCountryIso: "NG",
    marketingOptIn: false,
  },
  lines: [
    {
      ticketTypeId: "36450000-0000-4000-8000-000000000002",
      ticketName: "General admission",
      quantity: 1,
      unitPrice: 150,
      isFree: false,
    },
  ],
} as unknown as TicketQuoteInput;

const codeDiscount = {
  discountId: "d-code",
  kind: "code",
  name: "Friends",
  code: "FRIENDS",
  amountMinor: 9000,
  units: 1,
};

/** The quote body ticket-checkout-create sends for ₦150 less a ₦90 code. */
const wireQuote = (extra: Record<string, unknown>): Record<string, unknown> => ({
  kind: "quote",
  currency: "NGN",
  lines: [],
  listSubtotalCents: 15000,
  discountCents: 9000,
  netSubtotalCents: 6000,
  dueTodayNetCents: 6000,
  dueTodayListCents: 15000,
  installmentSchedule: null,
  discounts: [codeDiscount],
  codeOutcome: { status: "applied", reason: null, required: null, with: null, replaced: [] },
  notices: [],
  quoteDigest: "digest",
  quoteListDigest: "list-digest",
  feesCents: 0,
  taxCents: 0,
  buyerTotalCents: 6000,
  calculationId: null,
  subtotalCents: 6000,
  totalCents: 6000,
  ...extra,
});

beforeEach(() => {
  request.mockReset();
});

describe("#3645 quoteTicketCheckout decodes providerMinimum", () => {
  test("a well-formed floor is kept (currency upper-cased)", async () => {
    request.mockResolvedValue(
      wireQuote({ providerMinimum: { minCents: 10000, currency: "ngn" } }),
    );
    const quote = await quoteTicketCheckout(input);
    expect(quote.providerMinimum).toEqual({ minCents: 10000, currency: "NGN" });
  });

  test("an absent floor stays absent", async () => {
    request.mockResolvedValue(wireQuote({}));
    const quote = await quoteTicketCheckout(input);
    expect(quote.providerMinimum).toBeUndefined();
  });

  test.each([
    ["a string amount", { minCents: "10000", currency: "NGN" }],
    ["a zero amount", { minCents: 0, currency: "NGN" }],
    ["a fractional amount", { minCents: 100.5, currency: "NGN" }],
    ["a bad currency", { minCents: 10000, currency: "naira" }],
    ["null", null],
    ["an array", [10000, "NGN"]],
  ])("%s is dropped, never guessed", async (_label, raw) => {
    request.mockResolvedValue(wireQuote({ providerMinimum: raw }));
    const quote = await quoteTicketCheckout(input);
    expect(quote.providerMinimum).toBeUndefined();
    expect(quoteProviderMinimumBlock(quote)).toBeNull();
  });
});

describe("#3645 quoteProviderMinimumBlock — the one reading every pay page uses", () => {
  const base = wireQuote({}) as unknown as TicketQuote;
  const floor = { minCents: 10000, currency: "NGN" };

  test("no quote or a payable quote: nothing blocks Pay", () => {
    expect(quoteProviderMinimumBlock(null)).toBeNull();
    expect(quoteProviderMinimumBlock(undefined)).toBeNull();
    expect(quoteProviderMinimumBlock(base)).toBeNull();
  });

  test("a code took the total under the floor: the sentence names the code", () => {
    const block = quoteProviderMinimumBlock({ ...base, providerMinimum: floor });
    expect(block).toEqual({
      minimum: floor,
      copy: ticketProviderMinimumCopy(floor, { withCode: true }),
    });
    expect(block?.copy).toContain("₦100.00");
    expect(block?.copy).toContain("Remove the code");
  });

  test("a sale price (no code): add tickets, never remove a code", () => {
    const block = quoteProviderMinimumBlock({
      ...base,
      discounts: [{ ...codeDiscount, kind: "sale_price", code: null }] as TicketQuote["discounts"],
      providerMinimum: floor,
    });
    expect(block?.copy).toBe(ticketProviderMinimumCopy(floor, { withCode: false }));
    expect(block?.copy).not.toContain("Remove the code");
  });

  test("a raw 409 review quote is decoded here too (it skips the quote service)", () => {
    const raw = {
      ...base,
      providerMinimum: { minCents: -1, currency: "NGN" },
    } as TicketQuote;
    expect(quoteProviderMinimumBlock(raw)).toBeNull();
  });
});

describe("#3645 checkoutErrorCopy (no imports) mirrors the shared package", () => {
  test("token and fallback sentence are byte-identical", () => {
    expect(CHECKOUT_BELOW_PROVIDER_MINIMUM_TOKEN).toBe(CHECKOUT_BELOW_PROVIDER_MINIMUM);
    expect(CHECKOUT_BELOW_PROVIDER_MINIMUM_FALLBACK_MESSAGE).toBe(
      ticketProviderMinimumRefusalCopy(undefined, { withCode: true }),
    );
  });
});
