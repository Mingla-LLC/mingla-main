// offeringCta — ORCH-1117 [public offering page polish].
//
// The SINGLE source of truth for the buy/unavailable state machine that BOTH
// the inline `PublicTicketRow` per-tier predicates AND the new floating Buy bar
// consume. Hoisted out of PublicEventPage so the gate logic (`bookable`,
// sold-out, ended, pre-sale, door-only, free, paid) lives in ONE place and the
// floating bar can never drift from the inline row's notion of "buyable".
//
// Pure module: no React, no RN, no side effects. Self-contained inline price
// formatting mirrors PublicEventPage.formatTicketPrice (all-in, never recompute
// fees — WYSIWYP). The floating bar uses the PAGE-LEVEL projection
// (`resolveOfferingCta`); the inline row keeps its per-tier label by reusing the
// shared sub-predicates exported here.

import { withCurrencyGlyph } from "./currencyGlyph.ts";
// #3645 — a price never shows a single decimal digit (one shared rule).
import { priceDecimals } from "./priceDecimals.ts";
import type { PublicEventProps, PublicTicketProps } from "./types";

/** A single ticket's per-tier sale-state sub-predicates (shared with the row). */
export const ticketSaleEnded = (ticket: PublicTicketProps): boolean =>
  ticket.saleEndAt !== null &&
  Number.isFinite(new Date(ticket.saleEndAt).getTime()) &&
  new Date(ticket.saleEndAt).getTime() <= Date.now();

/**
 * #4830 Bug B — a ticket whose sales have not opened yet. True only when
 * `saleStartAt` parses and is later than now (a start 1 s ago is on sale).
 * The tier card, the Host preview and the page-level pre-sale variant read
 * this one predicate, so "On sale soon" never disagrees between them.
 */
export const ticketSaleNotStarted = (
  ticket: { saleStartAt: string | null },
  nowMs: number = Date.now(),
): boolean => {
  if (ticket.saleStartAt === null) return false;
  const startMs = new Date(ticket.saleStartAt).getTime();
  return Number.isFinite(startMs) && startMs > nowMs;
};

/** #4830 Bug B — the pre-sale words, shared by the tier card and the bar. */
export const PRE_SALE_STATE_WORD = "On sale soon";

export const ticketIsSoldOut = (ticket: PublicTicketProps): boolean =>
  !ticket.isUnlimited && (ticket.capacity ?? 0) === 0;

export const ticketIsDoorOnly = (ticket: PublicTicketProps): boolean =>
  ticket.availableAt === "door";

/**
 * issue #3281 (bundle 2) — the tier a "Join waitlist" bar opens: the first
 * visible SOLD-OUT tier with a waitlist (the only kind the bar offers one
 * for), never a tier that is still to open or paused.
 */
export const waitlistTicketFor = <T extends PublicTicketProps>(
  tickets: readonly T[],
): T | undefined =>
  tickets.find(
    (t) => t.visibility !== "hidden" && t.waitlistEnabled && ticketIsSoldOut(t),
  );

/**
 * A tier is sellable (quantity-pickable) when it has no blocking sub-state.
 * #4830 Bug B: a tier whose sales have not opened is not sellable.
 */
export const ticketIsSellable = (t: PublicTicketProps): boolean =>
  t.visibility !== "hidden" &&
  t.visibility !== "disabled" &&
  !ticketIsSoldOut(t) &&
  !ticketIsDoorOnly(t) &&
  !ticketSaleEnded(t) &&
  !ticketSaleNotStarted(t);

/**
 * The tier card's state word (null = show the availability caption).
 * #4830 Bug B: a pre-sale tier reads "On sale soon", never "N available".
 */
export const ticketStateWord = (
  ticket: PublicTicketProps,
  offChosenDays: boolean,
): string | null =>
  offChosenDays
    ? "Not on your days"
    : ticketSaleEnded(ticket)
      ? "Sales ended"
      : ticket.visibility === "disabled"
        ? "Sales paused"
        : ticketIsDoorOnly(ticket)
          ? "Pay at the door"
          : ticketIsSoldOut(ticket)
            ? "Sold out"
            : ticketSaleNotStarted(ticket)
              ? PRE_SALE_STATE_WORD
              : null;

/**
 * issue #3281 — when no tier can be picked now, the bar's word: the first of
 * these that any tier's card shows.
 */
const NOT_PICKABLE_BAR_ORDER = [
  "Pay at the door",
  PRE_SALE_STATE_WORD,
  "Sales paused",
  "Sold out",
  "Sales ended",
] as const;

/** The page-level offering variant (matches PublicEventPage's `Variant`). */
export type OfferingVariant =
  | "published"
  | "sold-out"
  | "pre-sale"
  | "past"
  | "password-gate"
  | "cancelled";

/**
 * Compute the page-level offering variant from the event payload. Single owner:
 * PublicEventPage's internal `computeVariant` delegates here, and host adapters
 * (e.g. the buyer-web event floating bar) reuse the SAME computation so the bar
 * can never disagree with the inline page about cancelled/past/pre-sale/sold-out.
 * `password-gate` is page-render-only state and is resolved by PublicEventPage;
 * for the bar's purposes a password-gated event is treated as "published".
 */
export const computeOfferingVariant = (
  event: PublicEventProps,
  passwordUnlocked: boolean,
): OfferingVariant => {
  if (
    event.acquisitionState?.kind === "cancelled" ||
    event.status === "cancelled"
  ) {
    return "cancelled";
  }
  if (
    event.acquisitionState?.kind === "ended" ||
    event.acquisitionState?.kind === "unavailable" ||
    event.status === "ended"
  ) {
    return "past";
  }
  const visibleTickets = event.tickets.filter((t) => t.visibility !== "hidden");
  const requiresPassword = visibleTickets.some((t) => t.passwordProtected);
  if (requiresPassword && !passwordUnlocked) return "password-gate";
  const allPreSale =
    visibleTickets.length > 0 &&
    visibleTickets.every((t) => ticketSaleNotStarted(t));
  if (allPreSale) return "pre-sale";
  const allSoldOut =
    visibleTickets.length > 0 &&
    visibleTickets.every((t) => !t.isUnlimited && (t.capacity ?? 0) === 0);
  if (allSoldOut) return "sold-out";
  return "published";
};

/**
 * The resolved floating-bar state. `tappable:false` states are rendered as a
 * NON-button info strip (Constitution #1 — no dead taps). `tappable:true`
 * states render the accent action button.
 */
export type CtaState =
  | {
      kind: "buy";
      label: string;
      price: string;
      tappable: true;
      /** #3281 — the amount the bar's price was built from (see CtaPriceBasis). */
      priceBasis?: CtaPriceBasis;
    }
  | { kind: "free"; label: string; tappable: true }
  | { kind: "waitlist"; label: string; tappable: true }
  | {
      kind: "unavailable";
      title: string;
      subline: string | null;
      tappable: false;
    };

/**
 * #3281 — the all-in amount (major units) and currency of the ticket the bar
 * priced, so a converted-price note quotes that same ticket. Present only
 * when the bar's price text is that ticket's price (never for "From Free").
 */
export interface CtaPriceBasis {
  allInMajor: number;
  currency: string | null;
}

export interface ResolveOfferingCtaInput {
  /** The page-level computed variant. */
  variant: OfferingVariant;
  /**
   * I-PAID-SUPPLY-REQUIRES-CHARGES-ENABLED (ORCH-1076) — the brand can charge.
   * Gated FIRST: a not-ready paid brand is "Booking unavailable" regardless of
   * ticket state. Callers that cannot resolve `bookable` pass `true` (fail-open;
   * the checkout 409 / cart-toast remains the terminal backstop).
   */
  bookable: boolean;
  /** The visible (non-hidden) tickets, already display-sorted. */
  tickets: PublicTicketProps[];
  /** Fallback currency when a ticket omits its own. issue #1014: null for a
   *  published free-only event by a currency-less brand — such events resolve
   *  the `free` CTA (no paid tickets exist), so no price is ever formatted. */
  currency: string | null;
  /**
   * The action verb for the buyable accent button on a NON-event offering
   * (trip: "Reserve my spot"; experience: "Get my spot"). Events default to
   * "Buy ticket" / "Get free ticket". Optional — events omit it.
   */
  buyVerb?: string;
  freeVerb?: string;
  /**
   * issue #3281 — experiences price from their lowest PAID option (the rule of
   * experiencePriceLabel): a free option beside paid ones (Kids 0 beside Adult)
   * never makes the bar read "From Free"; it reads "From {lowest paid}".
   * Events omit it and keep "From Free" (#4420).
   */
  paidFloor?: boolean;
}

const formatPrice = (
  ticket: PublicTicketProps,
  fallbackCurrency: string | null,
): string | null => {
  if (ticket.isFree) return "Free";
  const price = ticket.saleAllInGbp ?? ticket.priceAllInGbp ?? ticket.priceGbp;
  if (price === null || price === undefined) return null;
  // issue #1014 — 0-priced renders "Free" even without the isFree flag.
  if (price === 0) return "Free";
  const currency = ticket.currency ?? fallbackCurrency;
  // issue #1014 — defensive: never fabricate a symbol for a null code
  // (unreachable for real data: paid tickets always carry a currency).
  if (currency === null) return price.toFixed(2);
  try {
    // #3341 — en-US prints "NGN 5,000" for naira; show "₦5,000" like $/£/€.
    return withCurrencyGlyph(
      new Intl.NumberFormat("en-US", {
        style: "currency",
        currency,
        ...priceDecimals(price),
      }).format(price),
      currency,
    );
  } catch {
    return `${currency} ${price.toFixed(2)}`;
  }
};

/**
 * Resolve the page-level floating-bar CTA state. Precedence mirrors the inline
 * `PublicTicketRow` state machine + adds the `bookable` gate FIRST:
 *
 *   !bookable                 → unavailable("Booking unavailable" + subline)
 *   variant past              → unavailable("Sales ended")
 *   variant pre-sale          → unavailable("On sale soon")
 *   variant cancelled         → unavailable("Cancelled")
 *   all door-only             → unavailable("Pay at the door")
 *   all sold-out + any wl     → waitlist("Join waitlist")
 *   all sold-out              → unavailable("Sold out")
 *   none pickable now (#3281) → waitlist if a sold-out tier has one, else
 *                               unavailable("Pay at the door" | "On sale soon"
 *                               | "Sales paused" | "Sold out" | "Sales ended")
 *   any free, none paid       → free(freeVerb ?? "Get free ticket")
 *   else                      → buy(buyVerb ?? "Buy ticket", "From {price}")
 */
export const resolveOfferingCta = (
  input: ResolveOfferingCtaInput,
): CtaState => {
  const { variant, bookable, tickets, currency, buyVerb, freeVerb, paidFloor } =
    input;

  if (!bookable) {
    return {
      kind: "unavailable",
      title: "Booking unavailable",
      subline: "The organizer is finishing payment setup.",
      tappable: false,
    };
  }

  if (variant === "cancelled") {
    return {
      kind: "unavailable",
      title: "Cancelled",
      subline: null,
      tappable: false,
    };
  }

  if (variant === "past") {
    return {
      kind: "unavailable",
      title: "Sales ended",
      subline: null,
      tappable: false,
    };
  }

  if (variant === "pre-sale") {
    return {
      kind: "unavailable",
      title: PRE_SALE_STATE_WORD,
      subline: null,
      tappable: false,
    };
  }

  const visible = tickets.filter((t) => t.visibility !== "hidden");

  if (visible.length === 0) {
    return {
      kind: "unavailable",
      title: "Not on sale yet",
      subline: null,
      tappable: false,
    };
  }

  if (visible.every(ticketIsDoorOnly)) {
    return {
      kind: "unavailable",
      title: "Pay at the door",
      subline: null,
      tappable: false,
    };
  }

  if (visible.every(ticketSaleEnded)) {
    return {
      kind: "unavailable",
      title: "Sales ended",
      subline: null,
      tappable: false,
    };
  }

  const allSoldOut = visible.every(ticketIsSoldOut);
  if (allSoldOut) {
    if (visible.some((t) => t.waitlistEnabled)) {
      return { kind: "waitlist", label: "Join waitlist", tappable: true };
    }
    return {
      kind: "unavailable",
      title: "Sold out",
      subline: null,
      tappable: false,
    };
  }

  // issue #3281 — only tiers a buyer can pick now set the bar: a tier whose
  // sales have not opened, or are paused, never sets "From" (a cheaper
  // pre-sale tier read "From ₦5,000" while nothing at that price could be
  // bought). One owner for "can pick now": ticketIsSellable.
  const considered = visible.filter(ticketIsSellable);
  if (considered.length === 0) {
    // Nothing can be bought right now, though not every tier is in one of the
    // whole-list states above. The strip says why, the one action first.
    if (visible.some((t) => ticketIsSoldOut(t) && t.waitlistEnabled)) {
      return { kind: "waitlist", label: "Join waitlist", tappable: true };
    }
    // Each tier's own card word (ticketStateWord), so the bar never disagrees
    // with a tier card; across tiers, the most hopeful word wins.
    const words = new Set(visible.map((t) => ticketStateWord(t, false)));
    const title =
      NOT_PICKABLE_BAR_ORDER.find((w) => words.has(w)) ?? "Sales ended";
    return { kind: "unavailable", title, subline: null, tappable: false };
  }

  const anyPaid = considered.some((t) => !t.isFree);
  if (!anyPaid) {
    return {
      kind: "free",
      label: freeVerb ?? "Get free ticket",
      tappable: true,
    };
  }

  // Lowest visible all-in price across the paid (non-free) sellable tickets.
  const paidPrices = considered
    .filter((t) => !t.isFree)
    .map((t) => formatPrice(t, currency))
    .filter((p): p is string => p !== null);
  // issue #4420 audit — a free tier on sale beside paid ones is the lowest
  // price, so the bar reads "From Free" (it read "$75" with a free seat).
  const anyFree = considered.some((t) => t.isFree);
  // "From" only when there is more than one distinct price; a single price
  // (one tier, or several tiers at the same price) shows the bare price.
  const distinctPaid = new Set(paidPrices).size;
  const lowestPaid = lowestPaidTicket(considered);
  const lowest = lowestPaid === null
    ? null
    : formatPrice(lowestPaid.ticket, currency);
  const priceText = paidFloor === true
    ? (anyFree || distinctPaid > 1) && lowest !== null
      ? `From ${lowest}`
      : (lowest ?? paidPrices[0] ?? "")
    : anyFree
    ? "From Free"
    : distinctPaid > 1 && lowest !== null
      ? `From ${lowest}`
      : (lowest ?? paidPrices[0] ?? "");
  // #3281 — the basis only when the text above is the lowest paid price.
  const textFromLowest =
    lowest !== null && (paidFloor === true || !anyFree);
  const priceBasis: CtaPriceBasis | null =
    textFromLowest && lowestPaid !== null && lowestPaid.value > 0
      ? {
          allInMajor: lowestPaid.value,
          currency: lowestPaid.ticket.currency ?? currency,
        }
      : null;

  return {
    kind: "buy",
    label: buyVerb ?? "Buy ticket",
    price: priceText,
    tappable: true,
    ...(priceBasis !== null ? { priceBasis } : {}),
  };
};

// ===========================================================================
// ORCH-1150 — RSVP CTA machine (Going / Not-going), money-free.
// do NOT merge back into the ticket/checkout path — RSVP has zero tickets +
// no money gate. See SPEC §6.
// ===========================================================================

/**
 * The guest's own resolvable RSVP state on this event (when known), plus the
 * event-level capacity posture. Drives which Going/Not-going affordance renders.
 */
export type RsvpCtaState =
  | "open" // Going / Not going both active
  | "full" // capacity hit, waitlist OFF, auto mode → Going disabled
  | "waitlist" // capacity hit, waitlist ON → tapping Going joins the waitlist
  | "pending" // manual approval, guest already RSVP'd → "Awaiting host approval"
  | "going" // guest's own current confirmed state
  | "not_going" // guest's own current declined state
  | "maybe"; // ORCH-1150 R2: guest's own non-binding "maybe" state (cap-neutral)

export interface ResolveRsvpCtaInput {
  /** Event-level posture: is the cap full of confirmed-attending guests? */
  capacityFull: boolean;
  /** events.rsvp_waitlist_enabled. */
  waitlistEnabled: boolean;
  /** events.rsvp_approval_mode === 'manual'. */
  manualApproval: boolean;
  /** The guest's own current row state, when resolvable (else null). */
  guestStatus?: "going" | "not_going" | "waitlisted" | "maybe" | null;
  guestApproval?: "pending" | "approved" | "denied" | null;
}

export interface RsvpCtaDescriptor {
  kind: "rsvp";
  state: RsvpCtaState;
}

/**
 * Resolve the RSVP CTA descriptor. Precedence:
 *   guest already pending          → pending
 *   guest already going+approved   → going
 *   guest already not_going        → not_going
 *   guest already maybe            → maybe (ORCH-1150 R2; non-binding)
 *   guest already waitlisted       → waitlist
 *   cap full + waitlist on         → waitlist
 *   cap full + waitlist off + auto → full
 *   else                           → open
 */
export const resolveRsvpCta = (input: ResolveRsvpCtaInput): RsvpCtaDescriptor => {
  const { capacityFull, waitlistEnabled, manualApproval, guestStatus, guestApproval } = input;

  if (guestStatus != null) {
    if (guestApproval === "pending") return { kind: "rsvp", state: "pending" };
    if (guestStatus === "waitlisted") return { kind: "rsvp", state: "waitlist" };
    if (guestStatus === "going" && guestApproval === "approved") {
      return { kind: "rsvp", state: "going" };
    }
    if (guestStatus === "not_going") return { kind: "rsvp", state: "not_going" };
    // ORCH-1150 R2 D-10: a resolved 'maybe' shows the non-binding maybe state.
    if (guestStatus === "maybe") return { kind: "rsvp", state: "maybe" };
  }

  if (capacityFull) {
    if (waitlistEnabled) return { kind: "rsvp", state: "waitlist" };
    // manual mode never hard-blocks at submit (pending doesn't occupy the cap);
    // only auto-mode-without-waitlist shows the hard "full" state.
    if (!manualApproval) return { kind: "rsvp", state: "full" };
  }

  return { kind: "rsvp", state: "open" };
};

/**
 * The paid ticket with the lowest numeric all-in price (the first on a tie),
 * with that price, or null. #3281 — shared by the bar's text and its basis.
 */
const lowestPaidTicket = (
  tickets: PublicTicketProps[],
): { ticket: PublicTicketProps; value: number } | null => {
  let lowestTicket: PublicTicketProps | null = null;
  let lowestValue = Number.POSITIVE_INFINITY;
  for (const t of tickets) {
    if (t.isFree) continue;
    const value = t.saleAllInGbp ?? t.priceAllInGbp ?? t.priceGbp;
    if (value === null || value === undefined) continue;
    if (value < lowestValue) {
      lowestValue = value;
      lowestTicket = t;
    }
  }
  return lowestTicket === null
    ? null
    : { ticket: lowestTicket, value: lowestValue };
};
