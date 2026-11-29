/**
 * Issue #3645 (bundle C) — the create-time refusal on buyer web and the door
 * pay page. `ticket-checkout-create` answers a basket under the payment
 * provider's minimum with 422
 * `{ error: "checkout_below_provider_minimum", minCents, currency }` before any
 * provider is called.
 *
 * Asserted through the REAL readers and mappers with only the transport
 * mocked:
 *   - `readEdgeRefusal` keeps `minCents` / `currency` raw (it used to keep
 *     only status, code, detail and quote, so the floor was lost); the native
 *     mapper decodes them;
 *   - web `paidCheckoutErrorMessage` (which had no 422 arm, so this read "We
 *     couldn't start your payment… try again") gives the fixed sentence that
 *     says nothing was charged, byte-identical to the shared package's. Web
 *     keeps it fixed on purpose: a current quote already turned Pay off and
 *     named the floor, and the copy module stays out of the eager payload
 *     (#3493);
 *   - the door pay refusal carries the floor and gets the door sentence.
 *
 * FAILS ON REVERT: drop the minCents/currency spread in readEdgeRefusal, the
 * floor attach in doorPayCodeServiceImpl, or the below-minimum arm in
 * paidCheckoutErrorMessage.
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
  CHECKOUT_BELOW_PROVIDER_MINIMUM,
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
import { doorPayGuestBelowMinimumCopy } from "../../components/checkout/TicketProviderMinimumNotice";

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

  test("they are kept raw (the reader imports nothing; callers decode)", async () => {
    const read = await readEdgeRefusal(
      refusal(422, { error: "checkout_below_provider_minimum", minCents: "10000", currency: 566 }),
    );
    expect(read.minCents).toBe("10000");
    expect(read.currency).toBe(566);
  });

  test("other refusals carry no floor keys at all", async () => {
    const read = await readEdgeRefusal(refusal(409, { error: "checkout_in_progress" }));
    expect(read).toEqual({ status: 409, code: "checkout_in_progress", detail: null });
    expect("minCents" in read).toBe(false);
    expect("currency" in read).toBe(false);
  });
});

describe("#3645 web: the create refusal reaches the buyer as the fixed sentence", () => {
  const thrown = async (): Promise<TicketCheckoutInvokeError> => {
    mockInvoke.mockResolvedValue({ data: null, error: refusal(422, BODY) });
    try {
      await invokeTicketCheckoutRequest({ eventId: "e" });
    } catch (error) {
      return error as TicketCheckoutInvokeError;
    }
    throw new Error("expected the create to be refused");
  };

  test("the invoke error carries status and token", async () => {
    const error = await thrown();
    expect(error.status).toBe(422);
    expect(error.code).toBe(CHECKOUT_BELOW_PROVIDER_MINIMUM);
  });

  test("byte-identical to the shared fallback, and says nothing was charged", async () => {
    const message = paidCheckoutErrorMessage(await thrown());
    expect(message).toBe(ticketProviderMinimumRefusalCopy(undefined, { withCode: true }));
    expect(message).toContain("You have not been charged.");
  });

  test("no longer the generic retry sentence, and never a raw token or amount", async () => {
    const message = paidCheckoutErrorMessage(await thrown());
    expect(message).not.toBe(PAID_CHECKOUT_FAILED_MESSAGE);
    expect(message).not.toContain("checkout_below_provider_minimum");
    expect(message).not.toContain("10000");
  });

  test("keyed on the token, not the status: a bare 422 is still the generic line", () => {
    expect(paidCheckoutErrorMessage({ status: 422, code: "something_else" })).toBe(
      PAID_CHECKOUT_FAILED_MESSAGE,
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

  test("the door refusal carries the floor and reads as the door sentence", async () => {
    mockInvoke.mockResolvedValue({ data: null, error: refusal(422, BODY) });
    let caught: unknown;
    try {
      await createDoorCodeCheckout({ doorCode: "K7Q2M9XA", buyer });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DoorPayCodeError);
    const error = caught as DoorPayCodeError & { minCents?: unknown; currency?: unknown };
    expect(error.code).toBe("checkout_below_provider_minimum");
    expect(error.status).toBe(422);
    expect(error.minCents).toBe(10000);
    expect(error.currency).toBe("NGN");
    const copy = doorPayGuestBelowMinimumCopy(error);
    expect(copy).toBe(doorCodeProviderMinimumCopy(FLOOR));
    expect(copy).toContain("₦100.00");
    expect(copy).toContain("Ask the host for a new code.");
    expect(copy).toContain("You have not been charged.");
    expect(copy).not.toContain("Remove the code");
  });

  test("an unreadable floor gets the door sentence without an amount", () => {
    expect(doorPayGuestBelowMinimumCopy({ minCents: null, currency: null })).toBe(
      doorCodeProviderMinimumCopy(undefined),
    );
    expect(doorPayGuestBelowMinimumCopy({})).toBe(doorCodeProviderMinimumCopy(undefined));
  });

  test("other door refusals are unchanged and carry no floor", async () => {
    mockInvoke.mockResolvedValue({
      data: null,
      error: refusal(409, { error: "door_code_unavailable", status: "paid" }),
    });
    await createDoorCodeCheckout({ doorCode: "K7Q2M9XA", buyer }).catch(
      (error: DoorPayCodeError) => {
        expect(error.code).toBe("door_code_unavailable");
        expect(error.codeStatus).toBe("paid");
        expect("minCents" in error).toBe(false);
        expect("currency" in error).toBe(false);
      },
    );
    expect.assertions(4);
  });
});
