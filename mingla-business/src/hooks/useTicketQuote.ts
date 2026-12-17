import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";

import {
  QUOTE_QUIET_RETRIES,
  QUOTE_RETRY_DELAY_MS,
  classifyQuoteFailure,
  isQuietlyRetried,
  quoteBuyer,
  quoteTicketCheckout,
  type TicketQuoteInput,
} from "../services/ticketQuoteService";

export const ticketQuoteKeys = {
  all: ["ticket-checkout-quote"] as const,
  detail: (input: TicketQuoteInput) => {
    // issue #4934 — the contact in the key is the contact the request SENDS
    // (`quoteBuyer` swaps an incomplete email or phone for a placeholder), so
    // a half-typed value never starts a new price check.
    const sent = quoteBuyer(input.buyer);
    return [
      ...ticketQuoteKeys.all,
      input.eventId,
      input.surface,
      input.ticketLinkToken ?? null,
      input.lines.map((line) => [
        line.ticketTypeId,
        line.quantity,
        line.byDate ?? null,
        line.addOns ?? null,
        line.paymentPlanChoice ?? null,
        line.addonPaymentMode ?? null,
      ]),
      input.eventDateId ?? null,
      [...(input.eventDateIds ?? [])].sort(),
      input.bookedStartAt ?? null,
      input.bookedEndAt ?? null,
      input.partySize ?? null,
      input.paymentPlanChoice ?? null,
      input.discountCode ?? null,
      sent.email,
      sent.phone,
    ] as const;
  },
};

export interface UseTicketQuoteResult {
  query: UseQueryResult<TicketQuote, Error>;
  /** True during the mandated 300 ms settling window. */
  isDebouncing: boolean;
}

/**
 * #3872 — non-persisted, debounced server quote. Every money-affecting input
 * is part of the key; the response remains in React Query memory only.
 */
export const useTicketQuote = (
  input: TicketQuoteInput,
): UseTicketQuoteResult => {
  const [debouncedInput, setDebouncedInput] = useState(input);
  const [isDebouncing, setIsDebouncing] = useState(false);
  const latestInput = useRef(input);
  latestInput.current = input;
  const identity = useMemo(
    () => JSON.stringify(ticketQuoteKeys.detail(input)),
    [input],
  );

  // issue #4934 — settle on the KEY only. A field that is not part of the key
  // (the buyer's name, say) no longer flips the cart to "loading" on every
  // keystroke; the request still reads the latest input when it runs.
  useEffect(() => {
    setIsDebouncing(true);
    const timer = setTimeout(() => {
      setDebouncedInput(latestInput.current);
      setIsDebouncing(false);
    }, 300);
    return () => clearTimeout(timer);
  }, [identity]);

  const query = useQuery<TicketQuote, Error>({
    queryKey: ticketQuoteKeys.detail(debouncedInput),
    queryFn: () => quoteTicketCheckout(debouncedInput),
    enabled:
      debouncedInput.eventId.length > 0 && debouncedInput.lines.length > 0,
    staleTime: 0,
    gcTime: 5 * 60 * 1000,
    // issue #4934 — ONE quiet retry, after 1 s, only when it can help (a
    // network failure or a timeout). A refusal or "too many code tries" is
    // the server's answer: repeating it only adds tries.
    retry: (failureCount, error) =>
      failureCount < QUOTE_QUIET_RETRIES &&
      isQuietlyRetried(classifyQuoteFailure(error)),
    retryDelay: QUOTE_RETRY_DELAY_MS,
    // issue #4934 — run even when the browser reports offline, so the buyer is
    // told at once instead of a paused "Updating…"; and re-check by itself
    // when the connection comes back.
    networkMode: "always",
    refetchOnReconnect: true,
  });

  return { query, isDebouncing };
};
