/* eslint-disable @typescript-eslint/no-require-imports, import/first -- jest doubles are declared before the modules they replace */
/**
 * Issue #3645 (bundle C) — the native create refused with 422
 * `checkout_below_provider_minimum` (the charge after discounts is below the
 * payment provider's minimum; nothing was sent to the provider).
 *
 *   - The total mapper (#2229) routes the token to ONE fixed owned constant,
 *     worded from the shared fallback sentence, at every status it can arrive
 *     with — and the constant says nothing was charged.
 *   - Where the refusal body carries a readable `{ minCents, currency }`, the
 *     flow says the exact amount (with "Remove the code" only when the buyer
 *     sent one); a malformed body falls back to the fixed constant.
 *   - A 409 review quote keeps its `providerMinimum` for the cart to read.
 *
 * Red on revert of the token row in `nativeCheckoutErrorMessage`, the
 * `CHECKOUT_BELOW_PROVIDER_MINIMUM` branch in nativeCheckoutFlow.ts, or
 * `nativeCheckoutProviderMinimumMessage`.
 * Runs under app-mobile/jest.issue2774.render.cjs.
 */
const mockInvoke = jest.fn();

jest.mock("../../services/supabase", () => ({
  supabase: {
    functions: { invoke: (...args: unknown[]) => mockInvoke(...args) },
  },
}));
jest.mock("expo-web-browser", () => ({
  openBrowserAsync: jest.fn(),
  openAuthSessionAsync: jest.fn(),
  WebBrowserResultType: { LOCKED: "locked" },
}));
jest.mock("@mingla/payments-native", () => ({
  useStripePaymentSheet: () => ({
    initPaymentSheet: jest.fn(),
    presentPaymentSheet: jest.fn(),
    isPaymentSheetSupported: true,
  }),
}));
jest.mock("@stripe/stripe-react-native", () => ({ initStripe: jest.fn() }));
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("../../store/appStore", () => ({
  useAppStore: (select: (s: { user: null }) => unknown) => select({ user: null }),
}));

import { clearAllHeldHandoffs, useNativeCheckoutFlow } from "../nativeCheckoutFlow";
import {
  CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE,
  CHECKOUT_FAILED_MESSAGE,
  CHECKOUT_IN_PROGRESS_MESSAGE,
  NATIVE_CHECKOUT_MESSAGES,
  nativeCheckoutErrorMessage,
  nativeCheckoutProviderMinimumMessage,
} from "../checkoutErrorMessages";
import {
  CHECKOUT_BELOW_PROVIDER_MINIMUM,
  TICKET_PROVIDER_MINIMUM_FALLBACK_COPY,
  ticketProviderMinimumCopy,
} from "@mingla/offering-rendering/ticketProviderMinimum";

const EVENT = "36450000-0000-4000-8000-000000000001";
const STANDARD = "36450000-0000-4000-8000-000000000002";

const baseInput = {
  checkoutContractVersion: 2 as const,
  purchaseTermsAccepted: true,
  eventId: EVENT,
  buyer: { name: "Buyer", email: "buyer@example.test", phone: "+15555550123" },
  lines: [{ ticketTypeId: STANDARD, quantity: 1, paymentPlanChoice: "full" as const }],
};

const FLOOR = { minCents: 10000, currency: "NGN" };

/** A refused create: supabase-js puts the Response on `error.context`. */
function refusal(status: number, body: Record<string, unknown>) {
  return {
    data: null,
    error: {
      context: {
        status,
        text: async () => JSON.stringify(body),
      },
    },
  };
}

const failedMessage = (result: { outcome: string; message?: string }) =>
  result.outcome === "failed" ? result.message : `<${result.outcome}>`;

beforeEach(() => {
  jest.clearAllMocks();
  clearAllHeldHandoffs();
});

describe("#3645 — the total mapper owns a fixed constant for the token", () => {
  it("the token is the shared one and maps to the fixed constant", () => {
    expect(CHECKOUT_BELOW_PROVIDER_MINIMUM).toBe("checkout_below_provider_minimum");
    expect(nativeCheckoutErrorMessage(CHECKOUT_BELOW_PROVIDER_MINIMUM, 422)).toBe(
      CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE,
    );
    // An unreadable status still reads the token.
    expect(nativeCheckoutErrorMessage(CHECKOUT_BELOW_PROVIDER_MINIMUM, null)).toBe(
      CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE,
    );
  });

  it("the constant is owned, worded from the shared copy, and says nothing was charged", () => {
    expect(NATIVE_CHECKOUT_MESSAGES).toContain(CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE);
    expect(CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE.startsWith(
      TICKET_PROVIDER_MINIMUM_FALLBACK_COPY,
    )).toBe(true);
    expect(CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE).toMatch(/not been charged/i);
    expect(CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE).not.toContain(
      CHECKOUT_BELOW_PROVIDER_MINIMUM,
    );
  });

  it("the status rules that already win (auth, restricted, update) still win", () => {
    expect(nativeCheckoutErrorMessage(CHECKOUT_BELOW_PROVIDER_MINIMUM, 401)).not.toBe(
      CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE,
    );
    expect(nativeCheckoutErrorMessage(CHECKOUT_BELOW_PROVIDER_MINIMUM, 403)).not.toBe(
      CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE,
    );
    // Other tokens are unaffected.
    expect(nativeCheckoutErrorMessage("checkout_in_progress", 409)).toBe(
      CHECKOUT_IN_PROGRESS_MESSAGE,
    );
    expect(nativeCheckoutErrorMessage("internal_error", 500)).toBe(CHECKOUT_FAILED_MESSAGE);
  });
});

describe("#3645 — the exact sentence when the refusal carries the floor", () => {
  it("names the amount, with the code way out only when a code was sent", () => {
    const body = { error: CHECKOUT_BELOW_PROVIDER_MINIMUM, ...FLOOR };
    const withCode = nativeCheckoutProviderMinimumMessage(body, { withCode: true });
    expect(withCode).toBe(
      `${ticketProviderMinimumCopy(FLOOR, { withCode: true })} You have not been charged.`,
    );
    expect(withCode).toContain("100.00");
    expect(withCode).toContain("Remove the code");
    const noCode = nativeCheckoutProviderMinimumMessage(body, { withCode: false });
    expect(noCode).toBe(
      `${ticketProviderMinimumCopy(FLOOR, { withCode: false })} You have not been charged.`,
    );
    expect(noCode).not.toContain("code");
  });

  it.each([
    ["no body", null],
    ["no floor", { error: CHECKOUT_BELOW_PROVIDER_MINIMUM }],
    ["a string amount", { error: CHECKOUT_BELOW_PROVIDER_MINIMUM, minCents: "10000", currency: "NGN" }],
    ["a zero amount", { error: CHECKOUT_BELOW_PROVIDER_MINIMUM, minCents: 0, currency: "NGN" }],
    ["a bad currency", { error: CHECKOUT_BELOW_PROVIDER_MINIMUM, minCents: 10000, currency: "₦" }],
  ])("%s falls back to the fixed constant", (_label, body) => {
    expect(nativeCheckoutProviderMinimumMessage(body, { withCode: true })).toBe(
      CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE,
    );
  });
});

describe("#3645 — the native create flow", () => {
  it("a 422 with the floor and a code fails with the exact code sentence", async () => {
    mockInvoke.mockResolvedValueOnce(
      refusal(422, { error: CHECKOUT_BELOW_PROVIDER_MINIMUM, ...FLOOR }),
    );
    const result = await useNativeCheckoutFlow()({
      ...baseInput,
      discountCode: "FRIENDS",
    });
    expect(result.outcome).toBe("failed");
    expect(failedMessage(result)).toBe(
      `${ticketProviderMinimumCopy(FLOOR, { withCode: true })} You have not been charged.`,
    );
    expect(result.outcome === "failed" ? result.token : null).toBe(
      CHECKOUT_BELOW_PROVIDER_MINIMUM,
    );
    // Nothing else was attempted: one create call, no payment step.
    expect(mockInvoke).toHaveBeenCalledTimes(1);
  });

  it("a 422 without a code sends no code advice", async () => {
    mockInvoke.mockResolvedValueOnce(
      refusal(422, { error: CHECKOUT_BELOW_PROVIDER_MINIMUM, ...FLOOR }),
    );
    const result = await useNativeCheckoutFlow()({ ...baseInput, discountCode: "  " });
    expect(failedMessage(result)).toBe(
      `${ticketProviderMinimumCopy(FLOOR, { withCode: false })} You have not been charged.`,
    );
  });

  it("a 422 whose floor cannot be read shows the fixed constant", async () => {
    mockInvoke.mockResolvedValueOnce(
      refusal(422, { error: CHECKOUT_BELOW_PROVIDER_MINIMUM, minCents: "lots" }),
    );
    const result = await useNativeCheckoutFlow()({ ...baseInput, discountCode: "FRIENDS" });
    expect(failedMessage(result)).toBe(CHECKOUT_BELOW_PROVIDER_MINIMUM_MESSAGE);
  });

  it("a 409 review quote keeps its providerMinimum for the cart", async () => {
    const quote = {
      kind: "quote",
      currency: "NGN",
      buyerTotalCents: 6000,
      discounts: [{ discountId: "d", kind: "code", name: "FRIENDS", amountMinor: 94000 }],
      providerMinimum: FLOOR,
    };
    mockInvoke.mockResolvedValueOnce(
      refusal(409, { error: "checkout_review_required", detail: "price_changed", quote }),
    );
    const result = await useNativeCheckoutFlow()({ ...baseInput, acceptedTotalCents: 100000 });
    expect(result.outcome).toBe("review");
    expect(
      result.outcome === "review" ? result.review.quote?.providerMinimum : null,
    ).toEqual(FLOOR);
  });
});
