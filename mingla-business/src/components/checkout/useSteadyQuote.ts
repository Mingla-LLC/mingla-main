/**
 * useSteadyQuote — #4420, the buyer-step "glitch".
 *
 * The server quote is keyed on the buyer's email and phone (a discount can be
 * buyer-scoped), so every keystroke in those fields re-quotes: the cart drops
 * its quote to `null` with status "loading" for the 300 ms debounce plus the
 * request. The Order summary rendered only `quote !== null`, so it collapsed
 * from four rows to a header and back on every character, and the whole form
 * jumped about 100px under the guest's cursor.
 *
 * This keeps the LAST priced quote on screen while a refresh is in flight, for
 * DISPLAY only. Nothing that moves money reads it: Continue still requires
 * `quoteStatus === "ready"` and uses the cart's own fresh quote. issue #4934:
 * the bottom bar now shows this held total while a refresh runs (labelled
 * "Total, updating" for screen readers) instead of "Updating…". An error or an
 * emptied cart drops the held quote, so a failed quote is never dressed up as a
 * good one: the bar shows "—" and the quote-failure notice offers Try again.
 */
import { useRef } from "react";

import { useOptionalCart } from "./CartContext";
import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";

export type SteadyQuoteStatus = "idle" | "loading" | "ready" | "error";

export interface SteadyQuote {
  quote: TicketQuote | null;
  /** True while the shown quote is the previous one and a fresh one is coming. */
  refreshing: boolean;
}

export function useSteadyQuote(
  quote: TicketQuote | null,
  status: SteadyQuoteStatus,
): SteadyQuote {
  const held = useRef<TicketQuote | null>(null);
  if (quote !== null) {
    held.current = quote;
    return { quote, refreshing: false };
  }
  if (status !== "loading") held.current = null;
  return {
    quote: status === "loading" ? held.current : null,
    refreshing: status === "loading" && held.current !== null,
  };
}

/** issue #4934 — only while a price check runs and nothing priced is held. */
export const QUOTE_UPDATING_LABEL = "Updating…";

/**
 * issue #4934 — the bottom-bar total on every buyer screen: today's text when
 * the quote is ready, "—" when the check failed (never a zero, never
 * "Updating…"), the last good total while a refresh runs, and "Updating…" only
 * while the first check runs. Lives here, not in the failure notice, because
 * this module is already shared by the screens (the notice loads on demand).
 */
export const quoteTotalText = (
  status: SteadyQuoteStatus,
  held: SteadyQuote,
  readyText: string,
  formatHeld: (quote: TicketQuote) => string,
): string =>
  status === "ready"
    ? readyText
    : status === "error"
      ? "—"
      : held.quote !== null
        ? formatHeld(held.quote)
        : QUOTE_UPDATING_LABEL;

/** issue #4934 — the screen-reader label for that total while not ready. */
export const quoteTotalA11yLabel = (
  status: SteadyQuoteStatus,
  held: SteadyQuote,
): string | undefined =>
  status === "error"
    ? "Price check failed"
    : status !== "ready" && held.quote !== null
      ? "Total, updating"
      : undefined;

const EXTRAS_TOKEN = /extras?_/;

/**
 * issue #4934 — extra bottom padding a screen gives its scroll content while
 * the failure notice sits in the fixed bottom bar (one md button row plus its
 * margin, with breathing room), so the notice never covers the last lines.
 */
export const QUOTE_NOTICE_ROOM = 64;

/**
 * issue #4934 — whether a screen should mount the (lazily loaded) failure
 * notice: only on intent, i.e. a failed check that is not a refused extra
 * (#3281 owns that copy), or once the buyer has tapped Try again (so the
 * spinner stays while the retry runs). The happy path never loads or suspends
 * on it.
 */
export const useQuoteFailureNoticeWanted = (): boolean => {
  const cart = useOptionalCart();
  if (cart === null) return false;
  if (cart.quoteRetryNonce > 0) return true;
  return (
    cart.quoteStatus === "error" &&
    cart.quoteFailure !== "extras" &&
    !EXTRAS_TOKEN.test(cart.quoteErrorCode ?? "")
  );
};
