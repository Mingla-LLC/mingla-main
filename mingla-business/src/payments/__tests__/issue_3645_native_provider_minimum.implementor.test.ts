/**
 * Issue #3645 (bundle C) — the Host app's NATIVE buyer checkout, refused at
 * create with 422 `checkout_below_provider_minimum` (the charge after
 * discounts is under the payment provider's minimum).
 *
 * The refusal is shaped like the real supabase-js FunctionsHttpError: its
 * `context` is a Response whose body can be read ONCE. The flow used to read
 * it twice (once for the review check, again for the message); the second read
 * threw, was swallowed, and every token-specific sentence silently became the
 * generic "We couldn't start your payment". The earlier #3281 suite never saw
 * it because its mock body could be read any number of times.
 *
 * Runtime test: the REAL hook against mocked transport and Stripe.
 *
 * FAILS ON REVERT: restore the second `readEdgeRefusal` inside
 * `nativeCheckoutRefusalMessage`, or drop the minCents/currency it passes on.
 */
const invoke = jest.fn();

jest.mock("../../services/supabase", () => ({
  supabase: { functions: { invoke: (...args: unknown[]) => invoke(...args) } },
}));
jest.mock(
  "@mingla/payments-native",
  () => ({
    useStripePaymentSheet: () => ({
      initPaymentSheet: jest.fn(async () => ({})),
      presentPaymentSheet: jest.fn(async () => ({})),
      isPaymentSheetSupported: true,
    }),
  }),
  { virtual: true },
);
jest.mock(
  "@stripe/stripe-react-native",
  () => ({ initStripe: jest.fn(async () => undefined) }),
  { virtual: true },
);
jest.mock(
  "expo-web-browser",
  () => ({ openBrowserAsync: jest.fn(async () => ({})) }),
  { virtual: true },
);

import {
  ticketProviderMinimumRefusalCopy,
} from "@mingla/offering-rendering/ticketProviderMinimum";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { useNativeCheckoutFlow } = require("../nativeCheckoutFlow.native") as
  typeof import("../nativeCheckoutFlow.native");

const FLOOR = { minCents: 10000, currency: "NGN" };

const baseInput = {
  eventId: "ev_floor",
  lines: [{ ticketTypeId: "tt_1", quantity: 1 }],
  buyer: { name: "Ada Guest", email: "guest@example.com", phone: "+2348000000000" },
};

/** A Response-like body: a second read throws, as a real Response does. */
const oneShotRefusal = (status: number, body: Record<string, unknown>) => {
  let read = false;
  return {
    message: "Edge Function returned a non-2xx status code",
    context: {
      status,
      json: async () => {
        if (read) throw new TypeError("Body is unusable: Body has already been read");
        read = true;
        return body;
      },
    },
  };
};

const failedMessage = async (
  error: unknown,
  extra: Record<string, unknown> = {},
): Promise<string> => {
  invoke.mockResolvedValue({ data: null, error });
  const outcome = await useNativeCheckoutFlow()({ ...baseInput, ...extra });
  expect(outcome.outcome).toBe("failed");
  return (outcome as { message: string }).message;
};

beforeEach(() => {
  invoke.mockReset();
});

describe("#3645 native checkout: below the provider's minimum", () => {
  test("with a code: the floor sentence that says to remove it", async () => {
    const message = await failedMessage(
      oneShotRefusal(422, { error: "checkout_below_provider_minimum", ...FLOOR }),
      { discountCode: "FRIENDS" },
    );
    expect(message).toBe(ticketProviderMinimumRefusalCopy(FLOOR, { withCode: true }));
    expect(message).toContain("₦100.00");
  });

  test("without a code: the floor sentence that says to add tickets", async () => {
    const message = await failedMessage(
      oneShotRefusal(422, { error: "checkout_below_provider_minimum", ...FLOOR }),
    );
    expect(message).toBe(ticketProviderMinimumRefusalCopy(FLOOR, { withCode: false }));
    expect(message).not.toContain("checkout_below_provider_minimum");
  });

  test("an unreadable floor: the fixed sentence, never the generic retry copy", async () => {
    const message = await failedMessage(
      oneShotRefusal(422, { error: "checkout_below_provider_minimum" }),
      { discountCode: "FRIENDS" },
    );
    expect(message).toBe(ticketProviderMinimumRefusalCopy(undefined, { withCode: true }));
  });
});

describe("#3645 native checkout: only a typed code says to remove it", () => {
  const noCode = ticketProviderMinimumRefusalCopy(FLOOR, { withCode: false });

  test.each([
    ["no code field at all", {}],
    ["a null code", { discountCode: null }],
    ["an empty code", { discountCode: "" }],
  ])(
    "a sale-price basket with %s: add tickets, never remove a code",
    async (_label, extra) => {
      // The sale price took the total under the floor; the buyer typed nothing.
      const message = await failedMessage(
        oneShotRefusal(422, { error: "checkout_below_provider_minimum", ...FLOOR }),
        extra,
      );
      expect(message).toBe(noCode);
      expect(message).not.toContain("Remove the code");
      expect(message).not.toContain("With this code");
    },
  );

  test("a whitespace-only code is no code", async () => {
    const message = await failedMessage(
      oneShotRefusal(422, { error: "checkout_below_provider_minimum", ...FLOOR }),
      { discountCode: "   " },
    );
    expect(message).toBe(noCode);
    expect(message).not.toContain("Remove the code");
  });

  test("a padded real code still counts as a code", async () => {
    const message = await failedMessage(
      oneShotRefusal(422, { error: "checkout_below_provider_minimum", ...FLOOR }),
      { discountCode: "  FRIENDS " },
    );
    expect(message).toBe(ticketProviderMinimumRefusalCopy(FLOOR, { withCode: true }));
  });
});

describe("#3645 native checkout reads a refusal body once", () => {
  test("a token refusal keeps its own sentence with a one-shot body", async () => {
    const message = await failedMessage(
      oneShotRefusal(422, { error: "event_date_choice_required" }),
    );
    expect(message).toBe(
      "Choose which date you're coming to, then try again — nothing was reserved.",
    );
  });
});
