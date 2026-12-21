/**
 * #4969 (item 7, backstop) — the words the cart shows when the server refuses
 * a quote or checkout because of the DATE, not the price.
 *
 * The page never opens the cart without a bookable date (the shared ended
 * verdict closes it first), so these fire only when the world changed under
 * an open cart: the last date ended, or the chosen date was closed or filled.
 * Every other refusal keeps the generic price copy.
 */
export type CartAcquisitionRefusal = "ended" | "date_gone";

export function cartAcquisitionRefusal(code: string | null | undefined): CartAcquisitionRefusal | null {
  if (code === "event_no_active_dates") return "ended";
  if (code === "occurrence_not_available") return "date_gone";
  return null;
}

export const CART_ACQUISITION_REFUSAL_COPY: Record<CartAcquisitionRefusal, string> = {
  ended: "This has ended.",
  date_gone: "That date isn't available any more. Pick another.",
};

/**
 * #4969 — the same backstop at the CHECKOUT step (the payment request itself
 * refused the date). Every buyer-facing checkout refusal carries the #2188
 * money clause. Any other refusal keeps the flow's own mapped message.
 */
export function checkoutRefusalMessage(token: string | null | undefined, fallback: string): string {
  const refusal = cartAcquisitionRefusal(token);
  return refusal === null
    ? fallback
    : `${CART_ACQUISITION_REFUSAL_COPY[refusal]} You have not been charged.`;
}
