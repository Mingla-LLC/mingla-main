/* eslint-disable import/first -- jest doubles are declared before the modules they replace */
/**
 * Issue #3645 (bundle C) — the Explorer quote reader keeps the server's
 * `providerMinimum` only when it is well formed. A malformed value is dropped
 * (never guessed), so the cart can never show a made-up floor.
 *
 * Red on revert of the `decodeProviderMinimum` line in ticketQuoteService.ts.
 * Runs under app-mobile/jest.issue2774.render.cjs.
 */
const mockInvoke = jest.fn();

jest.mock("../supabase", () => ({
  supabase: {
    functions: { invoke: (...args: unknown[]) => mockInvoke(...args) },
  },
}));

import { quoteTicketCheckout } from "../ticketQuoteService";

const input = {
  eventId: "event-3645",
  buyer: { name: "Buyer", email: "buyer@example.test", phone: "+15555550123" },
  lines: [
    { ticketTypeId: "ticket-3645", quantity: 1, paymentPlanChoice: "full" as const },
  ],
  discountCode: "FRIENDS",
};

const serverQuote = (extra: Record<string, unknown>) => ({
  kind: "quote",
  currency: "NGN",
  lines: [],
  listSubtotalCents: 100000,
  discountCents: 94000,
  netSubtotalCents: 6000,
  dueTodayNetCents: 6000,
  dueTodayListCents: 100000,
  installmentSchedule: null,
  discounts: [],
  codeOutcome: { status: "applied", reason: null, required: null, replaced: [] },
  notices: [],
  quoteDigest: "digest-3645",
  quoteListDigest: "list-digest-3645",
  feesCents: 0,
  taxCents: 0,
  buyerTotalCents: 6000,
  ...extra,
});

const quoteWith = async (extra: Record<string, unknown>) => {
  mockInvoke.mockResolvedValueOnce({ data: serverQuote(extra), error: null });
  return quoteTicketCheckout(input);
};

beforeEach(() => {
  mockInvoke.mockReset();
});

describe("issue #3645 — quoteTicketCheckout reads providerMinimum strictly", () => {
  test("a well-formed floor is kept (currency upper-cased)", async () => {
    await expect(
      quoteWith({ providerMinimum: { minCents: 10000, currency: "NGN" } }),
    ).resolves.toMatchObject({
      providerMinimum: { minCents: 10000, currency: "NGN" },
    });
    const lower = await quoteWith({
      providerMinimum: { minCents: 10000, currency: "ngn" },
    });
    expect(lower.providerMinimum).toEqual({ minCents: 10000, currency: "NGN" });
  });

  test("no floor on the wire means no floor on the quote", async () => {
    const quote = await quoteWith({});
    expect(quote.providerMinimum).toBeUndefined();
    expect(quote.buyerTotalCents).toBe(6000);
  });

  test.each([
    ["a string amount", { minCents: "10000", currency: "NGN" }],
    ["a zero amount", { minCents: 0, currency: "NGN" }],
    ["a negative amount", { minCents: -100, currency: "NGN" }],
    ["a fractional amount", { minCents: 100.5, currency: "NGN" }],
    ["an unsafe integer", { minCents: Number.MAX_SAFE_INTEGER + 1, currency: "NGN" }],
    ["no currency", { minCents: 10000 }],
    ["a non-ISO currency", { minCents: 10000, currency: "naira" }],
    ["null", null],
    ["an array", [10000, "NGN"]],
    ["a bare number", 10000],
  ])("%s is dropped", async (_label, providerMinimum) => {
    const quote = await quoteWith({ providerMinimum });
    expect(quote.providerMinimum).toBeUndefined();
    // The rest of the quote is untouched.
    expect(quote.quoteDigest).toBe("digest-3645");
    expect(quote.buyerTotalCents).toBe(6000);
  });

  test("the request still asks for a native quote with the buyer's code", async () => {
    await quoteWith({});
    const [name, options] = mockInvoke.mock.calls[0];
    expect(name).toBe("ticket-checkout-create");
    expect(options.body).toMatchObject({
      mode: "quote",
      surface: "native",
      discountCode: "FRIENDS",
    });
  });
});
