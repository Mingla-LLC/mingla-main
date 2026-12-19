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
