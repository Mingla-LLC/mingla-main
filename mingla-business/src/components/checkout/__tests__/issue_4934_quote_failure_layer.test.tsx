/**
 * issue #4934 — the shared quote-failure layer, unit level.
 *
 * INVARIANT issue-4934: a quote in status "error" always renders a retry
 * control; "Updating…" renders only while a request is in flight.
 *
 * Covers: the failure classifier (every branch), the quiet-retry rule, the
 * 10 s client deadline on the quote transport (and that create keeps none),
 * the bottom-total text, the failure copy, the F-5 tap predicate, and the
 * cart's retry and contact-commit actions.
 */
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const invoke = jest.fn();
jest.mock("../../../services/supabase", () => ({
  supabase: { functions: { invoke: (...args: unknown[]) => invoke(...args) } },
}));

jest.mock("../../ui/Button", () => ({ Button: () => null }));

const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => { unmount: () => void };
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";
import {
  QUOTE_QUIET_RETRIES,
  QUOTE_RETRY_DELAY_MS,
  QUOTE_TIMEOUT_MS,
  classifyQuoteFailure,
  isQuietlyRetried,
  quoteBuyer,
} from "../../../services/ticketQuoteService";
import {
  QUOTE_TIMED_OUT,
  invokeTicketCheckoutRequest,
} from "../../../services/ticketCheckoutService";
import { ticketQuoteKeys } from "../../../hooks/useTicketQuote";
import { CartProvider, useCart } from "../CartContext";
import { shouldRetryQuoteOnDisabledTap } from "../checkoutConsentGate";
import { quoteTotalA11yLabel, quoteTotalText } from "../useSteadyQuote";
import {
  QUOTE_FAILED_COPY,
  QUOTE_RATE_LIMITED_COPY,
  quoteFailureCopy,
} from "../QuoteFailureNotice";

const httpError = (status: number | null, code: string | null, detail: string | null = null) =>
  Object.assign(new Error("Edge Function returned a non-2xx status code"), {
    status,
    code,
    detail,
  });

describe("#4934 classifyQuoteFailure", () => {
  it.each([
    ["our deadline", Object.assign(new Error(QUOTE_TIMED_OUT), { code: QUOTE_TIMED_OUT }), "timeout"],
    ["a TimeoutError", Object.assign(new Error("x"), { name: "TimeoutError" }), "timeout"],
    ["an AbortError", Object.assign(new Error("x"), { name: "AbortError" }), "timeout"],
    ["a dropped connection", new TypeError("Failed to fetch"), "network"],
    ["no status", httpError(null, null), "network"],
    ["a 502", httpError(502, "checkout_session_failed"), "network"],
    ["a 429", httpError(429, null), "rate_limited"],
    ["the rate_limited token", httpError(400, "rate_limited"), "rate_limited"],
    ["an extra refused (code)", httpError(409, "extras_sold_out"), "extras"],
    ["an extra refused (detail)", httpError(409, "checkout_quote_failed", "extra_unavailable"), "extras"],
    ["a 400", httpError(400, "invalid_request"), "refused"],
    ["a 403", httpError(403, "forbidden"), "refused"],
    ["a 409", httpError(409, "occurrence_not_available"), "refused"],
    ["nothing at all", null, "network"],
  ])("%s → %s", (_label, error, kind) => {
    expect(classifyQuoteFailure(error)).toBe(kind);
  });

  it("retries quietly ONCE, after 1 s, only for network failures and timeouts", () => {
    expect(QUOTE_QUIET_RETRIES).toBe(1);
    expect(QUOTE_RETRY_DELAY_MS).toBe(1_000);
    expect(isQuietlyRetried("network")).toBe(true);
    expect(isQuietlyRetried("timeout")).toBe(true);
    expect(isQuietlyRetried("rate_limited")).toBe(false);
    expect(isQuietlyRetried("refused")).toBe(false);
    expect(isQuietlyRetried("extras")).toBe(false);
  });
});

describe("#4934 the quote has a 10 s client deadline; create has none", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    invoke.mockReset();
  });
  afterEach(() => jest.useRealTimers());

  it("a quote that never answers rejects at 10 s and aborts its request", async () => {
    let signal: AbortSignal | undefined;
    invoke.mockImplementation((_name: string, options: { signal?: AbortSignal }) => {
      signal = options.signal;
      return new Promise(() => undefined);
    });
    const outcome = invokeTicketCheckoutRequest({ mode: "quote" }, { timeoutMs: QUOTE_TIMEOUT_MS }).then(
      () => "answered",
      (error: { code?: string }) => error.code,
    );
    await jest.advanceTimersByTimeAsync(QUOTE_TIMEOUT_MS - 1);
    expect(signal?.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    await expect(outcome).resolves.toBe(QUOTE_TIMED_OUT);
    expect(signal?.aborted).toBe(true);
    expect(QUOTE_TIMEOUT_MS).toBe(10_000);
  });

  it("a request without timeoutMs (the create path) is sent exactly as before", async () => {
    invoke.mockResolvedValue({ data: { ok: true }, error: null });
    await invokeTicketCheckoutRequest({ mode: "create" });
    expect(invoke).toHaveBeenCalledWith("ticket-checkout-create", {
      body: { mode: "create" },
    });
  });
});

describe("#4934 the quote key is built from what is sent", () => {
  const base = {
    eventId: "e",
    surface: "web" as const,
    lines: [],
    buyer: { name: "", email: "", phone: "", marketingOptIn: true },
  };
  it("a half-typed email or phone keys the same as an empty one", () => {
    const empty = JSON.stringify(ticketQuoteKeys.detail(base));
    for (const email of ["a", "ada@", "ada@ex"]) {
      expect(JSON.stringify(ticketQuoteKeys.detail({ ...base, buyer: { ...base.buyer, email } }))).toBe(empty);
    }
    expect(JSON.stringify(ticketQuoteKeys.detail({ ...base, buyer: { ...base.buyer, phone: "+234801" } }))).toBe(empty);
  });
  it("a valid email is a new key and is what the request sends", () => {
    const buyer = { ...base.buyer, email: "ada@example.test" };
    expect(quoteBuyer(buyer).email).toBe("ada@example.test");
    expect(JSON.stringify(ticketQuoteKeys.detail({ ...base, buyer }))).toContain("ada@example.test");
  });
});

describe("#4934 bottom total and copy", () => {
  const held = { buyerTotalCents: 500000, currency: "NGN" } as TicketQuote;
  const fmt = (q: TicketQuote): string => `N${q.buyerTotalCents / 100}`;
  it("ready shows today's text; error shows a dash, never 'Updating…'", () => {
    expect(quoteTotalText("ready", { quote: null, refreshing: false }, "N5000", fmt)).toBe("N5000");
    expect(quoteTotalText("error", { quote: null, refreshing: false }, "x", fmt)).toBe("—");
    expect(quoteTotalA11yLabel("error", { quote: null, refreshing: false })).toBe("Price check failed");
  });
  it("a refresh keeps the last good total; only a first check says 'Updating…'", () => {
    expect(quoteTotalText("loading", { quote: held, refreshing: true }, "x", fmt)).toBe("N5000");
    expect(quoteTotalA11yLabel("loading", { quote: held, refreshing: true })).toBe("Total, updating");
    expect(quoteTotalText("loading", { quote: null, refreshing: false }, "x", fmt)).toBe("Updating…");
  });
  it("uses the approved copy", () => {
    expect(QUOTE_FAILED_COPY).toBe("Couldn't check the price.");
    expect(QUOTE_RATE_LIMITED_COPY).toBe("Too many code tries. Wait a few minutes.");
    expect(quoteFailureCopy("network")).toBe(QUOTE_FAILED_COPY);
    expect(quoteFailureCopy("timeout")).toBe(QUOTE_FAILED_COPY);
    expect(quoteFailureCopy("refused")).toBe(QUOTE_FAILED_COPY);
    expect(quoteFailureCopy("rate_limited")).toBe(QUOTE_RATE_LIMITED_COPY);
    expect(quoteFailureCopy("extras")).toBeNull();
  });
  it("F-5: a captured tap retries only when the price is the one thing missing and it failed", () => {
    const ok = { fieldsValid: true, termsAccepted: true };
    expect(shouldRetryQuoteOnDisabledTap({ ...ok, quoteStatus: "error" })).toBe(true);
    expect(shouldRetryQuoteOnDisabledTap({ ...ok, quoteStatus: "loading" })).toBe(false);
    expect(shouldRetryQuoteOnDisabledTap({ ...ok, termsAccepted: false, quoteStatus: "error" })).toBe(false);
    expect(shouldRetryQuoteOnDisabledTap({ ...ok, fieldsValid: false, quoteStatus: "error" })).toBe(false);
  });
});

describe("#4934 cart: retryQuote and commitQuoteContact", () => {
  let cart: ReturnType<typeof useCart> | null = null;
  const Probe: React.FC = () => {
    cart = useCart();
    return null;
  };
  const mount = async (): Promise<{ unmount: () => void }> => {
    let tree!: { unmount: () => void };
    await act(async () => {
      tree = TestRenderer.create(
        <CartProvider>
          <Probe />
        </CartProvider>,
      );
    });
    return tree;
  };

  it("an error carries its kind; any other status clears it", async () => {
    const tree = await mount();
    await act(async () => cart!.setQuoteState(null, "error", "rate_limited", "rate_limited"));
    expect(cart!.quoteFailure).toBe("rate_limited");
    await act(async () => cart!.setQuoteState(null, "loading"));
    expect(cart!.quoteFailure).toBeNull();
    tree.unmount();
  });

  it("Try again only acts on a failed check: a double tap bumps the retry once", async () => {
    const tree = await mount();
    await act(async () => cart!.retryQuote());
    expect(cart!.quoteRetryNonce).toBe(0);
    await act(async () => cart!.setQuoteState(null, "error", null, "network"));
    await act(async () => {
      cart!.retryQuote();
      cart!.retryQuote();
    });
    expect(cart!.quoteRetryNonce).toBe(1);
    expect(cart!.quoteStatus).toBe("loading");
    await act(async () => cart!.retryQuote());
    expect(cart!.quoteRetryNonce).toBe(1);
    tree.unmount();
  });

  it("typing never changes the committed contact; a commit copies it", async () => {
    const tree = await mount();
    await act(async () => cart!.setBuyer({ email: "ada@example.test", phone: "+2348012345678" }));
    expect(cart!.quoteContact).toEqual({ email: "", phone: "" });
    await act(async () => cart!.commitQuoteContact());
    expect(cart!.quoteContact).toEqual({ email: "ada@example.test", phone: "+2348012345678" });
    const committed = cart!.quoteContact;
    await act(async () => cart!.commitQuoteContact());
    expect(cart!.quoteContact).toBe(committed);
    tree.unmount();
  });
});
