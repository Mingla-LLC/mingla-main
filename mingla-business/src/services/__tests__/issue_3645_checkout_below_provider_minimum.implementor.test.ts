/**
 * Issue #3645 (bundle C) — the create-time refusal on buyer web and the door
 * pay page. `ticket-checkout-create` answers a basket under the payment
 * provider's minimum with 422
 * `{ error: "checkout_below_provider_minimum", minCents, currency }` before any
 * provider is called.
 *
 * Asserted through the REAL readers and mappers with only the transport
 * mocked:
 *   - `readEdgeRefusal` keeps `minCents` / `currency` (it used to keep only
 *     status, code, detail and quote, so the floor was lost);
 *   - the thrown invoke error carries them;
 *   - `paidCheckoutErrorMessage` (which had no 422 arm, so this read "We
 *     couldn't start your payment… try again") names the floor, names the code
 *     only when one applied, and falls back to the fixed sentence when the
 *     floor is unreadable;
 *   - the door pay refusal carries the floor and gets the same sentence.
 *
 * FAILS ON REVERT: drop the minCents/currency spread in readEdgeRefusal, or
 * the CHECKOUT_BELOW_PROVIDER_MINIMUM_TOKEN arm in paidCheckoutErrorMessage.
 */
const mockInvoke = jest.fn();

jest.mock("../supabase", () => ({
  supabase: {
    functions: { invoke: (...args: unknown[]) => mockInvoke(...args) },
  },
}));
jest.mock("../../analytics/webAnalytics", () => ({
  fireAdInitiateCheckout: jest.fn(),
  getStoredAdMatchData: () => ({ fbp: null, fbc: null, scid: null, ttp: null }),
  getStoredClickAttribution: () => ({ clickId: null }),
  identifyAdBuyer: jest.fn(),
}));
jest.mock("../referralAttribution", () => ({
  getStoredReferralVisitorKey: () => null,
}));

import {
  doorCodeProviderMinimumCopy,
  ticketProviderMinimumRefusalCopy,
} from "@mingla/offering-rendering/ticketProviderMinimum";

import { readEdgeRefusal } from "../checkoutErrorCopy";
import {
  invokeTicketCheckoutRequest,
  PAID_CHECKOUT_FAILED_MESSAGE,
  paidCheckoutErrorMessage,
  type TicketCheckoutInvokeError,
} from "../ticketCheckoutService";
import { createDoorCodeCheckout, DoorPayCodeError } from "../doorPayCodeService";
import { doorPayGuestBelowMinimumCopy } from "../../components/door/doorPayGuestState";

const FLOOR = { minCents: 10000, currency: "NGN" };
const BODY = { error: "checkout_below_provider_minimum", ...FLOOR };

/** supabase-js's FunctionsHttpError: the body can be read ONCE, like a Response. */
const refusal = (status: number, body: Record<string, unknown>) => {
  let read = false;
  return {
    name: "FunctionsHttpError",
    message: "Edge Function returned a non-2xx status code",
    context: {
      status,
      json: async (): Promise<unknown> => {
        if (read) throw new TypeError("Body is unusable");
        read = true;
        return body;
      },
    },
  };
};

beforeEach(() => {
  mockInvoke.mockReset();
});

describe("#3645 readEdgeRefusal keeps the provider floor", () => {
  test("minCents and currency survive alongside status and code", async () => {
    await expect(readEdgeRefusal(refusal(422, BODY))).resolves.toEqual({
      status: 422,
      code: "checkout_below_provider_minimum",
      detail: null,
      minCents: 10000,
      currency: "NGN",
    });
  });

  test("wrong-typed fields are left out, not coerced", async () => {
    const read = await readEdgeRefusal(
      refusal(422, { error: "checkout_below_provider_minimum", minCents: "10000", currency: 566 }),
    );
    expect(read).toEqual({
      status: 422,
      code: "checkout_below_provider_minimum",
      detail: null,
    });
  });

  test("other refusals are byte-identical to before", async () => {
    await expect(
      readEdgeRefusal(refusal(409, { error: "checkout_in_progress" })),
    ).resolves.toEqual({ status: 409, code: "checkout_in_progress", detail: null });
  });
});

describe("#3645 the create refusal reaches the buyer as the floor sentence", () => {
  const thrown = async (): Promise<TicketCheckoutInvokeError> => {
    mockInvoke.mockResolvedValue({ data: null, error: refusal(422, BODY) });
    try {
      await invokeTicketCheckoutRequest({ eventId: "e" });
    } catch (error) {
      return error as TicketCheckoutInvokeError;
    }
    throw new Error("expected the create to be refused");
  };

  test("the invoke error carries status, token and floor", async () => {
    const error = await thrown();
    expect(error.status).toBe(422);
    expect(error.code).toBe("checkout_below_provider_minimum");
    expect(error.minCents).toBe(10000);
    expect(error.currency).toBe("NGN");
  });

  test("with a code: names the floor and says to remove the code", async () => {
    const message = paidCheckoutErrorMessage(await thrown(), { withCode: true });
    expect(message).toBe(ticketProviderMinimumRefusalCopy(FLOOR, { withCode: true }));
    expect(message).toContain("You have not been charged.");
    expect(message).toContain("₦100.00");
  });

  test("without a code: names the floor and says to add tickets", async () => {
    const message = paidCheckoutErrorMessage(await thrown(), { withCode: false });
    expect(message).toBe(ticketProviderMinimumRefusalCopy(FLOOR, { withCode: false }));
    expect(message).not.toContain("Remove the code");
  });

  test("no longer the generic retry sentence, and never a raw token", async () => {
    const message = paidCheckoutErrorMessage(await thrown(), { withCode: true });
    expect(message).not.toBe(PAID_CHECKOUT_FAILED_MESSAGE);
    expect(message).not.toContain("checkout_below_provider_minimum");
    expect(message).not.toContain("10000");
  });

  test.each([
    ["no floor in the body", { code: "checkout_below_provider_minimum", status: 422 }, true],
    [
      "a malformed floor",
      { code: "checkout_below_provider_minimum", status: 422, minCents: -5, currency: "NGN" },
      true,
    ],
    [
      "the caller did not say whether a code applied",
      { code: "checkout_below_provider_minimum", status: 422, ...FLOOR },
      undefined,
    ],
  ])("%s: the fixed sentence", (_label, error, withCode) => {
    expect(paidCheckoutErrorMessage(error, { withCode })).toBe(
      ticketProviderMinimumRefusalCopy(undefined, { withCode: true }),
    );
  });
});

describe("#3645 the door pay page gets the same refusal", () => {
  const buyer = {
    name: "Ada Okafor",
    email: "ada@example.com",
    phone: "+2348012345678",
    marketingOptIn: false,
    termsAccepted: true,
  };

  test("the door refusal carries the floor and reads as the floor sentence", async () => {
    mockInvoke.mockResolvedValue({ data: null, error: refusal(422, BODY) });
    let caught: unknown;
    try {
      await createDoorCodeCheckout({ doorCode: "K7Q2M9XA", buyer });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DoorPayCodeError);
    const error = caught as DoorPayCodeError;
    expect(error.code).toBe("checkout_below_provider_minimum");
    expect(error.status).toBe(422);
    expect(error.minCents).toBe(10000);
    expect(error.currency).toBe("NGN");
    // The host made the code: the guest can neither remove a code nor add
    // tickets, so the sentence sends them back to the host.
    const copy = doorPayGuestBelowMinimumCopy(error);
    expect(copy).toBe(doorCodeProviderMinimumCopy(FLOOR));
    expect(copy).toContain("₦100.00");
    expect(copy).toContain("Ask the host for a new code");
    expect(copy).not.toContain("Remove the code");
    expect(copy).not.toContain("add more tickets");
  });

  test("an unreadable floor falls back to the fixed sentence", () => {
    expect(doorPayGuestBelowMinimumCopy({ minCents: null, currency: null })).toBe(
      doorCodeProviderMinimumCopy(undefined),
    );
  });

  test("other door refusals are unchanged", async () => {
    mockInvoke.mockResolvedValue({
      data: null,
      error: refusal(409, { error: "door_code_unavailable", status: "paid" }),
    });
    await createDoorCodeCheckout({ doorCode: "K7Q2M9XA", buyer }).catch(
      (error: DoorPayCodeError) => {
        expect(error.code).toBe("door_code_unavailable");
        expect(error.codeStatus).toBe("paid");
        expect(error.minCents).toBeNull();
        expect(error.currency).toBeNull();
      },
    );
    expect.assertions(4);
  });
});
