/**
 * Issue #4830 — Buy X, get Y free: the buyer-side display contract.
 *
 * Two server shapes reach clients and both are rendered as sent:
 *  - `offer` on a public tier (pg_public_event_tier_pricing.offer, computed
 *    only by issue_4830_offer_json): the badge and its sub-line.
 *  - `free` on a quote line (issue_4830_free_units via the quote): the free
 *    count, the add-more hint (addForNext / nextFreeQty), the reason and
 *    whether the purchase is blocked.
 *
 * Nothing here computes a free ticket (I-FREE-UNITS-SERVER-OWNED). Every
 * function below only picks words for numbers the server already sent. With
 * the flag off the server sends neither shape, so every caller renders
 * exactly what it rendered before (SC-2.11).
 */

import type { TicketQuote, TicketQuoteFree, TicketQuoteLine } from "./discountQuote";
import { decodeTicketQuoteFree } from "./discountQuote";

/** Display-only offer on a public tier. */
export interface PublicTicketOffer {
  name: string;
  buy: number;
  get: number;
  maxFreePerBuyer: number | null;
  endsAt: string | null;
  /** Present only when the host set a total cap on free tickets. */
  freeLeft: number | null;
}

const whole = (value: unknown, min: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= min;

/** Reads the tier's `offer` as sent; anything malformed reads as no offer. */
export function decodePublicTicketOffer(raw: unknown): PublicTicketOffer | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.name !== "string" ||
    r.name.trim().length === 0 ||
    !whole(r.buy, 1) ||
    !whole(r.get, 1)
  ) {
    return null;
  }
  if (r.maxFreePerBuyer != null && !whole(r.maxFreePerBuyer, 1)) return null;
  if (r.freeLeft != null && !whole(r.freeLeft, 0)) return null;
  if (r.endsAt != null && typeof r.endsAt !== "string") return null;
  return {
    name: r.name,
    buy: r.buy,
    get: r.get,
    maxFreePerBuyer: r.maxFreePerBuyer == null ? null : (r.maxFreePerBuyer as number),
    endsAt: r.endsAt == null ? null : (r.endsAt as string),
    freeLeft: r.freeLeft == null ? null : (r.freeLeft as number),
  };
}

const plural = (n: number, one: string, many: string): string =>
  `${n} ${n === 1 ? one : many}`;

/** The line under the badge: free left on a capped offer, else the per-buyer limit. */
export function offerBadgeSubline(offer: PublicTicketOffer): string | null {
  if (offer.freeLeft !== null) {
    return offer.freeLeft === 0
      ? "No free tickets left"
      : `${plural(offer.freeLeft, "free ticket", "free tickets")} left`;
  }
  if (offer.maxFreePerBuyer !== null) {
    return `${plural(offer.maxFreePerBuyer, "free ticket", "free tickets")} per buyer`;
  }
  return null;
}

/** Decodes every quote line's `free` in place; malformed reads as absent. */
export function withDecodedFree(quote: TicketQuote): TicketQuote {
  // A quote without a lines array (an older reader, a test double) has no
  // free rows to decode; pass it through unchanged instead of throwing.
  if (!Array.isArray(quote.lines)) return quote;
  return {
    ...quote,
    lines: quote.lines.map((line): TicketQuoteLine => {
      const raw: unknown = (line as { free?: unknown }).free;
      if (raw === undefined) return line;
      const free = decodeTicketQuoteFree(raw);
      // No object-rest here: the shared package is transpiled without a
      // runtime helper in the Explorer bundle.
      const copy: TicketQuoteLine = { ...line };
      delete copy.free;
      if (free !== null) copy.free = free;
      return copy;
    }),
  };
}

export type FreeHintTone = "accent" | "neutral" | "warning" | "error";
export interface FreeHint {
  text: string;
  tone: FreeHintTone;
}

/**
 * The hint under a tier's stepper, from the server's `free` only. `null`
 * when nothing should show (no offer, nothing picked, offer ended).
 */
export function freeHint(
  free: TicketQuoteFree | null | undefined,
  options: { loading?: boolean } = {},
): FreeHint | null {
  if (options.loading === true) return { text: "Checking free tickets…", tone: "neutral" };
  if (free == null || free.reason === "ended") return null;
  if (free.blocked) {
    return { text: OFFER_FREE_NO_ROOM_COPY, tone: "error" };
  }
  if (free.reason === "buyer_cap" && free.quantity === 0) {
    return { text: "You’ve had your free ticket on this offer.", tone: "neutral" };
  }
  if (free.reason === "offer_cap" && free.quantity === 0) {
    return {
      text: "All free tickets have been given. Paid tickets are still on sale.",
      tone: "neutral",
    };
  }
  if (free.reason === "capacity" && free.quantity < free.earnedQty) {
    return {
      text: "Not enough places left, so no free ticket with this order.",
      tone: "warning",
    };
  }
  const parts: string[] = [];
  if (free.quantity > 0) {
    parts.push(`✓ ${plural(free.quantity, "free ticket", "free tickets")} added`);
  }
  if (free.addForNext > 0 && free.nextFreeQty > 0) {
    parts.push(`Add ${free.addForNext} more to get ${free.nextFreeQty} free`);
  }
  return parts.length === 0 ? null : { text: parts.join(" · "), tone: "accent" };
}

/** Lines of the quote that carry free tickets, in quote order. */
export const quoteFreeLines = (
  quote: TicketQuote | null | undefined,
): Array<{ line: TicketQuoteLine; free: TicketQuoteFree }> =>
  (quote?.lines ?? []).flatMap((line) =>
    line.free !== undefined && line.free.quantity > 0 ? [{ line, free: line.free }] : [],
  );

/** Sum of server free quantities (a count of server values, not offer maths). */
const freeTotal = (quote: TicketQuote | null | undefined): number =>
  quoteFreeLines(quote).reduce((sum, row) => sum + row.free.quantity, 0);
const paidTotal = (quote: TicketQuote | null | undefined): number =>
  (quote?.lines ?? []).reduce((sum, line) => sum + line.quantity, 0);

/** "3 tickets: 2 paid + 1 free", or null without free tickets. */
export function freeSummaryHead(quote: TicketQuote | null | undefined): string | null {
  const free = freeTotal(quote);
  if (free === 0) return null;
  const paid = paidTotal(quote);
  return `${paid + free} tickets: ${paid} paid + ${free} free`;
}

/** "3 tickets · 2 paid + 1 free" for a bar subtitle, or null. */
export function freeBarSubtitle(quote: TicketQuote | null | undefined): string | null {
  const free = freeTotal(quote);
  if (free === 0) return null;
  const paid = paidTotal(quote);
  return `${paid + free} tickets · ${paid} paid + ${free} free`;
}

/** True when the server refuses the purchase until the quantity changes. */
export const quoteFreeBlocked = (quote: TicketQuote | null | undefined): boolean =>
  (quote?.lines ?? []).some((line) => line.free?.blocked === true);

/** The near-full box above Pay (allow_paid shortfall), or null. */
export function freeShortfallNotice(quote: TicketQuote | null | undefined): string | null {
  const short = (quote?.lines ?? []).find(
    (line) =>
      line.free !== undefined &&
      !line.free.blocked &&
      line.free.reason === "capacity" &&
      line.free.quantity < line.free.earnedQty,
  );
  if (short === undefined) return null;
  return `No free ticket with this order: not enough places left. You can still buy ${short.quantity} paid.`;
}

/** offer_free_no_room, in the buyer's and the door's words. */
export const OFFER_FREE_NO_ROOM_COPY =
  "Not enough room for the free tickets. Change the number of tickets.";

/** The blocked box above Pay (offer_free_no_room), or null. */
export const freeBlockedNotice = (quote: TicketQuote | null | undefined): string | null =>
  quoteFreeBlocked(quote) ? OFFER_FREE_NO_ROOM_COPY : null;

/** The offer name a refused code (offer_exclusive) names, from the quote. */
export const quoteOfferName = (quote: TicketQuote | null | undefined): string | null =>
  (quote?.lines ?? []).find((line) => line.free !== undefined)?.free?.offerName ?? null;
