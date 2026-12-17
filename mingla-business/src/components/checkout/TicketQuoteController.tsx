import React, { useEffect, useMemo, useRef } from "react";

import { useTicketQuote } from "../../hooks/useTicketQuote";
import {
  classifyQuoteFailure,
  type QuoteFailureKind,
} from "../../services/ticketQuoteService";
import { useCart } from "./CartContext";

export interface TicketQuoteControllerProps {
  eventId: string;
  surface?: "web" | "mobile-web";
  ticketLinkToken?: string | null;
}

/**
 * issue #4934 — the ONLY fields a quote-failure report may carry. Never the
 * buyer's name, email, phone, discount code or the request body.
 */
export const QUOTE_FAILURE_REPORT_KEYS = [
  "kind",
  "status",
  "code",
  "surface",
  "eventId",
  "attempts",
  "timedOut",
] as const;

type QuoteFailureReport = Record<
  (typeof QUOTE_FAILURE_REPORT_KEYS)[number],
  string | number | boolean | null
>;

/** A server token such as `rate_limited`; anything else is dropped. */
const boundedToken = (value: unknown): string | null =>
  typeof value === "string" && /^[a-z0-9_]{1,64}$/.test(value) ? value : null;

const reportQuoteFailure = (
  error: unknown,
  kind: QuoteFailureKind,
  extra: QuoteFailureReport,
): void => {
  // Loaded on this failure path only: a module-scope reporter pulls the Sentry
  // SDK into the checkout chunk and breaks the render suites.
  void import("../../diagnostics/reportNonFatal").then(
    ({ reportNonFatal }) =>
      reportNonFatal(
        "checkout_quote",
        error instanceof Error ? error : new Error(`checkout_quote_${kind}`),
        extra,
        ["checkout-quote-failure", kind],
      ),
    () => undefined,
  );
};

/** Keeps the route group's in-memory cart synchronized with server pricing. */
export const TicketQuoteController: React.FC<TicketQuoteControllerProps> = ({
  eventId,
  surface = "web",
  ticketLinkToken = null,
}) => {
  const cart = useCart();
  // issue #4934 — the quote sends the COMMITTED contact (field blur or
  // Continue), never the half-typed one.
  const quoteBuyerInput = useMemo(
    () => ({
      ...cart.buyer,
      email: cart.quoteContact.email,
      phone: cart.quoteContact.phone,
    }),
    [cart.buyer, cart.quoteContact],
  );
  const input = useMemo(
    () => ({
      eventId,
      surface,
      buyer: quoteBuyerInput,
      lines: cart.lines,
      ticketLinkToken: ticketLinkToken ?? undefined,
      paymentPlanChoice: cart.paymentPlanChoice,
      eventDateId: cart.eventDateId ?? undefined,
      eventDateIds: cart.eventDateIds,
      bookedStartAt: cart.bookedStartAt ?? undefined,
      bookedEndAt: cart.bookedEndAt ?? undefined,
      partySize: cart.partySize ?? undefined,
      discountCode: cart.discountCode,
    }),
    [
      eventId,
      surface,
      ticketLinkToken,
      quoteBuyerInput,
      cart.lines,
      cart.paymentPlanChoice,
      cart.eventDateId,
      cart.eventDateIds,
      cart.bookedStartAt,
      cart.bookedEndAt,
      cart.partySize,
      cart.discountCode,
    ],
  );
  const { query, isDebouncing } = useTicketQuote(input);
  const reportedErrorAt = useRef(0);

  // issue #4934 — a code the server answered as unknown. Only an unknown code
  // counts against the code-try limit, so when the buyer commits a new email
  // or phone the code is dropped BEFORE the re-check settles (the debounce
  // restarts on the code-less key): editing contact details never adds a
  // failed code try. The tickets step is untouched: it never commits contact.
  const unknownCode = useRef<string | null>(null);
  const outcome = query.data?.codeOutcome;
  if (query.data !== undefined && !isDebouncing && !query.isFetching) {
    unknownCode.current =
      outcome?.status === "rejected" && outcome.reason === "not_found"
        ? cart.discountCode
        : null;
  }
  const committedContact = cart.quoteContact;
  const lastContact = useRef(committedContact);
  const { discountCode, setDiscountCode } = cart;
  useEffect(() => {
    if (lastContact.current === committedContact) return;
    lastContact.current = committedContact;
    if (discountCode !== null && discountCode === unknownCode.current) {
      unknownCode.current = null;
      setDiscountCode(null);
    }
  }, [committedContact, discountCode, setDiscountCode]);

  // issue #4934 — Try again: one refetch per tap burst. `cancelRefetch: false`
  // joins a request already in flight instead of starting a second one.
  const { refetch } = query;
  const retryNonce = cart.quoteRetryNonce;
  useEffect(() => {
    if (retryNonce === 0) return;
    void refetch({ cancelRefetch: false });
  }, [retryNonce, refetch]);

  useEffect(() => {
    if (cart.lines.length === 0) {
      cart.setQuoteState(null, "idle");
      return;
    }
    if (isDebouncing || query.isFetching) {
      cart.setQuoteState(null, "loading");
      return;
    }
    if (query.data !== undefined) {
      cart.setQuoteState(query.data, "ready");
      return;
    }
    if (query.isError) {
      const failure = query.error as {
        code?: unknown;
        detail?: unknown;
        status?: unknown;
      } | null;
      const code = failure?.code;
      const kind = classifyQuoteFailure(failure);
      // issue #3281 — a refused quote names its reason in the detail (an extra
      // sold out, say); the cart step reads it from there.
      cart.setQuoteState(
        null,
        "error",
        code === "checkout_quote_failed" && typeof failure?.detail === "string"
          ? failure.detail
          : typeof code === "string"
            ? code
            : null,
        kind,
      );
      // issue #4934 — one report per failed fetch, never per render.
      if (query.errorUpdatedAt !== reportedErrorAt.current) {
        reportedErrorAt.current = query.errorUpdatedAt;
        reportQuoteFailure(failure, kind, {
          kind,
          status: typeof failure?.status === "number" ? failure.status : null,
          code: boundedToken(code),
          surface,
          eventId,
          attempts: query.failureCount,
          timedOut: kind === "timeout",
        });
      }
    }
  }, [
    cart.lines.length,
    cart.setQuoteState,
    eventId,
    isDebouncing,
    query.data,
    query.error,
    query.errorUpdatedAt,
    query.failureCount,
    query.isError,
    query.isFetching,
    surface,
  ]);

  return null;
};
