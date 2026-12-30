// ===========================================================================
// Issue #1790 (SPEC #1788 Phase 2) — the venue-order money engine's PURE half.
//
// Co-located as a shared module rather than inside an edge function so it is
// unit-testable WITHOUT importing a serve()-on-load entry (the
// venue-reservation-create/ngPaystackSplit.ts pattern).
//
// P-20 — NEVER client-side money math. The client sends
// { menuItemId, quantity, modifierIds[], notes } and NOTHING with a price in
// it. Every number below is computed from SERVER-READ menu rows. A price in the
// request body is a validation error, not a hint.
//
// P-17 — the order of operations is load-bearing:
//   1. subtotal        = Sum over lines of (unit price + Sum modifier deltas) * qty
//   2. service charge  = round(subtotal * service_charge_bps / 10000)     [venue revenue]
//   3. FEE BASIS       = subtotal + service charge                        [and NOTHING else]
//   4. engine          = computeBuyerSubtotal({ baseCents: FEE BASIS, ... })
//   5. tax             on buyer subtotal
//   6. TIP             resolved LAST, from the subtotal only
//   7. total           = buyer subtotal + tax + tip
// The tip is computed after the fee and never feeds step 3, and the database
// enforces the same shape with a GENERATED fee_basis_cents column plus
// venue_orders_fee_from_basis. Two independent owners of one promise
// (I-PROPOSED-1767-NO-CUT-OF-A-TIP).
// ===========================================================================

import {
  buildPricingBreakdown,
  type ComputeAllInInput,
  computeBuyerSubtotal,
  computeConfigVat,
  feeFromBps,
  inclusiveVatDivisorForRegion,
  MINGLA_SERVICE_FEE_BPS,
  type PricingBreakdown,
  type PricingRegion,
  type PricingSwitches,
  type TaxBasis,
  taxBehaviorForRegion,
} from "./allInPricingEngine.ts";
import type { DiscountEngineLine, DiscountQuote } from "./discountEngine.ts";
import {
  chargeBelowProviderMinimum,
  providerMinimumText,
} from "./money/providerMinimums.ts";

// ---------------------------------------------------------------------------
// P-29 — error codes and the EXACT user-visible copy. VERBATIM from the spec
// table. This module is the single owner of that copy so no surface can
// paraphrase it.
//
// Every 4xx/5xx on a money path states EXPLICITLY that nothing was charged when
// nothing was charged. Silence there is what makes a guest pay twice.
// ---------------------------------------------------------------------------
export interface VenueOrderErrorSpec {
  status: number;
  /** What a GUEST reads. null = this code is never shown to a guest. */
  guest: string | null;
  /** What STAFF read. null = this code is never shown to staff. */
  staff: string | null;
}

export const VENUE_ORDER_ERRORS = {
  invalid_json: {
    status: 400,
    guest: "Something went wrong. Try again.",
    staff: "Something went wrong. Try again.",
  },
  buyer_name_required: {
    status: 400,
    guest: "Add a name so they know whose order this is.",
    staff: "Add the guest's name.",
  },
  buyer_email_invalid: {
    status: 400,
    guest: "That email doesn't look right.",
    staff: "That email doesn't look right.",
  },
  // N139 (#4490): an address the payment provider will refuse (a reserved
  // test domain), or one the provider did refuse. Said in words, never raw.
  buyer_email_undeliverable: {
    status: 400,
    guest: "Use an email address you can get receipts at. Addresses ending in .test, .invalid, .example or .localhost can't be used.",
    staff: "Use an email address the guest can get receipts at.",
  },
  buyer_phone_required: {
    status: 400,
    guest: "We need a phone number to text you when it's ready.",
    staff: "Add a phone number.",
  },
  modifier_selection_invalid: {
    status: 400,
    guest: "Choose an option for {group} before adding this.",
    staff: "Choose an option for {group} before adding this.",
  },
  mixed_currency: {
    status: 400,
    guest:
      "These items are priced in different currencies — order them separately.",
    staff: "Mixed currencies in one order.",
  },
  spot_unknown: {
    status: 404,
    guest: "This code isn't active. Ask a member of staff.",
    staff: "That spot is inactive or deleted.",
  },
  // ---- Issue #1848 — TWO causes, TWO codes. Both used to answer
  // `venue_not_orderable` with the verification sentence, so a VERIFIED venue
  // whose only problem was an unflipped switch was told it was unverified —
  // sending the operator off to fix something already correct while the actual
  // switch sat one screen away, at exactly the moment they hit it
  // (`ordering_enabled` defaults OFF).
  //
  // `venue_not_orderable` keeps its name because it is also raised by
  // `biz_venue_ordering_set_enabled` (P0001) for this SAME cause — an attempt
  // to switch ordering ON at a venue whose claim is not verified — and that
  // raise, its SQL suites, and `mapQueueRpcError` all mean verification and
  // nothing else. Narrowing the code to the cause it already carried in the
  // database is what makes the pair honest.
  venue_not_orderable: {
    status: 409,
    guest: "{Venue} isn't taking orders through Mingla yet.",
    staff:
      "This venue isn't verified yet. Ordering opens once its claim is approved.",
  },
  ordering_disabled: {
    status: 409,
    // DELIBERATELY the same sentence a guest reads for an unverified venue. A
    // guest must not be able to tell "claim still in review" from "they haven't
    // switched it on" — that is the venue's business, not the scanner's — and
    // both are truthfully "not yet".
    guest: "{Venue} isn't taking orders through Mingla yet.",
    staff: "Ordering is switched off for this venue. Turn it on from Orders.",
  },
  ordering_paused: {
    status: 409,
    guest: "{Venue} has paused ordering right now. Try again shortly.",
    staff: "Ordering is paused. Turn it back on from Orders.",
  },
  item_not_orderable: {
    status: 409,
    guest: "{Item} just came off the menu.",
    staff: "{Item} is 86'd or outside its service window.",
  },
  counter_pickup_unavailable: {
    status: 409,
    guest: "Scan the code on your table to order.",
    staff: "Counter pickup is off for this venue.",
  },
  stripe_account_not_ready: {
    status: 409,
    guest: "{Venue} can't take card payments yet.",
    staff: "Finish Stripe verification to take orders.",
  },
  refund_window_closed: {
    status: 409,
    guest:
      "This order's already been served — message the venue and they'll sort you out.",
    staff: null,
  },
  transition_not_allowed: {
    status: 409,
    guest: null,
    staff: "That order has already moved on. Pull to refresh.",
  },
  tab_not_open: {
    status: 409,
    guest: null,
    staff: "That tab is already closed.",
  },
  // ---- Issue #1792 (#1767 Phase 3b, D-11) — waiter mode. Three codes the
  // order pad can actually reach, each naming the ONE thing to do next. All
  // staff-only: a guest never takes a staff-taken order or closes a tab.
  session_not_addable: {
    status: 409,
    guest: null,
    staff: "That tab has been closed. Start a new order for this table.",
  },
  // Issue #5022 — a guest's order for a table whose bill is already out.
  table_bill_sent: {
    status: 409,
    guest:
      "Your table's bill has already gone out, so this order wasn't placed and nothing was charged. Please ask your server.",
    staff: null,
  },
  order_on_open_tab: {
    status: 409,
    guest: null,
    staff: "This round is on an open tab. Close the tab to settle it.",
  },
  staff_tabs_disabled: {
    status: 409,
    guest: null,
    staff:
      "Tabs are switched off for this venue. Settle each round as it goes.",
  },
  tab_bill_already_sent: {
    status: 409,
    guest: null,
    staff:
      "You've already sent this tab's bill to their phone. Finish that, or wait for it to lapse, before taking cash.",
  },
  // Issue #4490 — one order's bill is on the guest's phone (billed to phone,
  // or the guest's own online order): marking it paid in cash as well would
  // charge them twice.
  order_bill_on_phone: {
    status: 409,
    guest: null,
    staff:
      "This order's bill is on the guest's phone. Let them pay it there: taking cash as well would charge them twice.",
  },
  // Issue #5022 — a round on a bill the guest can pay right now is not
  // cancelled: they would be charged for it.
  round_on_sent_bill: {
    status: 409,
    guest: null,
    staff:
      "This round is on the bill already sent to the guest's phone, so it can't be cancelled now. Nothing has changed.",
  },
  // Issue #5022 — an order on an open Till check is voided in the Till, never
  // cancelled from the order list.
  order_on_open_check: {
    status: 409,
    guest: null,
    staff: "This order is on an open check. Void it in the Till.",
  },
  // Issue #4490 — the tab's card bill failed but its PaymentIntent could still
  // be paid, and it was still open when the cash close ran (a decline landed
  // in between). Nothing was closed; trying again cancels it first.
  tab_card_bill_open: {
    status: 409,
    guest: null,
    staff:
      "The card bill on the guest's phone was still open, so the tab wasn't closed. Try again. Nothing new has been charged.",
  },
  // Issue #4490 — the guest's card payment for this tab went through (or is
  // going through) as the venue tried to take cash. The tab closes when it
  // lands; taking cash as well would charge them twice.
  tab_bill_paid_by_card: {
    status: 409,
    guest: null,
    staff:
      "The guest just paid this tab by card, so don't take cash. The tab closes on its own in a moment. Pull to refresh.",
  },
  // Issue #3645 — the tab moved on between the close and the bill (another
  // close, a reopen, a bill already out or paid), so this request sent no bill
  // and called no provider. "Nothing new": an earlier bill may already be out.
  // The pad refreshes and the waiter tries again.
  tab_bill_not_sendable: {
    status: 409,
    guest: null,
    staff:
      "This tab has changed since you opened it. Pull to refresh and try again. Nothing new has been charged.",
  },
  // Issue #3645 — the tab's bill went onto the Mingla rail and failed or was
  // cancelled, so it is never sent again from the pad. It does NOT say "take
  // cash": until 20281214004490 is applied (#4490: the cash close then cancels
  // a failed card bill's PaymentIntent first), the guest may still be able to
  // pay it, so the staff check with the guest first. The copy changes once
  // that migration is confirmed live.
  tab_bill_failed: {
    status: 409,
    guest: null,
    staff:
      "The last bill sent to the guest's phone didn't go through, so this tab can't be billed to a phone again. The guest may still be able to pay from that link: check with them before you take payment at the venue. Nothing new has been charged.",
  },
  // Issue #4490 — this bill is already out (a retried tab close, a second
  // "Send bill") and its link could not be handed back to the pad, so nothing
  // was sent again: a second bill is how a guest got charged without the order
  // turning paid. It does not claim the guest has a link (a bill sent before
  // links were stored may not have reached them).
  bill_already_sent: {
    status: 409,
    guest: null,
    staff:
      "This bill was already sent and can't be sent again from here: a second bill could charge the guest twice. If they have the payment link, they can pay from it. Nothing new has been charged.",
  },
  order_total_invalid: {
    status: 422,
    guest: "We couldn't price that order. Nothing has been charged.",
    staff: "We couldn't price that order. Nothing has been charged.",
  },
  // Issue #3645 (18 Nov payments audit, item 7) — the total is above zero but
  // below the smallest amount the payment provider can charge in this
  // currency, so it is refused before any row or provider call. {minimum} is
  // the floor as money ("₦100.00").
  order_below_provider_minimum: {
    status: 422,
    guest:
      "Card payments start at {minimum}. Add a little more to your order. Nothing has been charged.",
    staff:
      "That's too small to bill to a phone: card payments start at {minimum}. Take it at the counter instead. Nothing has been charged.",
  },
  too_many_orders: {
    status: 429,
    guest: "That's a lot of orders very quickly. Give it a moment.",
    staff: null,
  },
  // Issue #3645 — the brand's payout settings could not be read, so the order
  // is refused rather than guessing who is paid at charge time.
  payout_settings_unavailable: {
    status: 503,
    guest: "We couldn't start your payment just now. Nothing has been charged. Try again in a moment.",
    staff: "Couldn't start the payment just now. Nothing has been charged. Try again in a moment.",
  },
  payment_intent_create_failed: {
    status: 502,
    guest: "Your card wasn't charged. Try again.",
    staff: null,
  },
  pdf_render_failed: {
    status: 502,
    guest: null,
    staff: "The sheet didn't render. Try again.",
  },
  internal_error: {
    status: 500,
    guest: "Something went wrong. Nothing has been charged.",
    staff: "Something went wrong. Nothing has been charged.",
  },
} as const satisfies Record<string, VenueOrderErrorSpec>;

export type VenueOrderErrorCode = keyof typeof VENUE_ORDER_ERRORS;
export type VenueOrderAudience = "guest" | "staff";

/**
 * The exact user-visible copy for a code, with `{Venue}` / `{Item}` / `{group}`
 * substituted. Returns null when the code is deliberately never shown to that
 * audience (e.g. `too_many_orders` has no staff copy).
 */
export function venueOrderErrorCopy(
  code: VenueOrderErrorCode,
  audience: VenueOrderAudience,
  vars: { venue?: string; item?: string; group?: string; minimum?: string } =
    {},
): string | null {
  const spec = VENUE_ORDER_ERRORS[code];
  const raw = audience === "guest" ? spec.guest : spec.staff;
  if (raw === null) return null;
  return raw
    .replace("{Venue}", vars.venue ?? "This venue")
    .replace("{Item}", vars.item ?? "That item")
    .replace("{group}", vars.group ?? "that option")
    .replace("{minimum}", vars.minimum ?? "a small minimum");
}

export function venueOrderErrorStatus(code: VenueOrderErrorCode): number {
  return VENUE_ORDER_ERRORS[code].status;
}

/**
 * The currency a venue charge is actually made in. The Paystack rails charge
 * NGN whatever the brand's pricing currency says (venue-order-create and
 * venue-order-staff both send `currency: "NGN"` to Paystack), so the provider
 * floor is checked in the currency the provider really sees.
 */
export function venueOrderChargeCurrency(
  provider: string,
  settlementCurrency: string,
): string {
  return provider === "paystack" ? "NGN" : settlementCurrency;
}

/**
 * Issue #3645 (18 Nov payments audit, item 7) — the ONE refusal for a venue
 * total above zero but below the payment provider's minimum charge
 * (`_shared/money/providerMinimums.ts`). Guest create and staff bill-to-phone
 * both use it, so the status, the body and each audience's words cannot
 * drift. null = let the charge through (free, at/above the floor, or a
 * currency with no known floor).
 */
export function venueOrderProviderFloorRefusal(
  totalCents: number,
  chargeCurrency: string,
  audience: VenueOrderAudience,
): {
  status: number;
  body: {
    error: "order_below_provider_minimum";
    message: string | null;
    minCents: number;
    currency: string;
  };
} | null {
  const minCents = chargeBelowProviderMinimum(totalCents, chargeCurrency);
  if (minCents === null) return null;
  const currency = chargeCurrency.trim().toUpperCase();
  return {
    status: venueOrderErrorStatus("order_below_provider_minimum"),
    body: {
      error: "order_below_provider_minimum",
      message: venueOrderErrorCopy("order_below_provider_minimum", audience, {
        minimum: providerMinimumText(minCents, currency),
      }),
      minCents,
      currency,
    },
  };
}

/**
 * Issue #3645 (review of #4565) — what a guest order does after its discount
 * reservation priced it again. The reservation checks the guest's own quote
 * digest, so it can return a different discount than the quote every gate
 * above was run on. Charge readiness, the money path and the row's payment
 * state were all decided on "does money move" BEFORE it; when that answer
 * flips, those decisions are stale:
 *   - free → paid would land as a paid, zero-total order with no charge;
 *   - paid → free would send a zero total down the paid path.
 * So a flip sends the guest back to review the new price ("review"), and a
 * paid total is held to the provider minimum on the FINAL amount ("refuse").
 * The caller gives the reserved discount uses back before answering either.
 */
export type VenueOrderRepricedVerdict =
  | { kind: "proceed" }
  | { kind: "review" }
  | {
    kind: "refuse";
    refusal: NonNullable<ReturnType<typeof venueOrderProviderFloorRefusal>>;
  };

export function venueOrderRepricedVerdict(
  movesMoneyBefore: boolean,
  totalCentsAfter: number,
  chargeCurrency: string,
): VenueOrderRepricedVerdict {
  const movesMoneyAfter = totalCentsAfter > 0;
  if (movesMoneyAfter !== movesMoneyBefore) return { kind: "review" };
  if (!movesMoneyAfter) return { kind: "proceed" };
  const refusal = venueOrderProviderFloorRefusal(
    totalCentsAfter,
    chargeCurrency,
    "guest",
  );
  return refusal ? { kind: "refuse", refusal } : { kind: "proceed" };
}

// ---------------------------------------------------------------------------
// Cart validation + line pricing (P-22 gates 4-6, P-4a, P-4b).
// ---------------------------------------------------------------------------
export interface MenuItemRow {
  id: string;
  menu_id: string;
  brand_id: string;
  name: string;
  /** NULL = "price on request". Structurally not orderable (P-4b). */
  price_cents: number | null;
  currency: string;
  is_available: boolean;
  discounts_allowed?: boolean;
  /**
   * #4490 spec 08 O5: units left; NULL (or absent, before migration
   * 20281203724490) = not tracked.
   */
  stock_count?: number | null;
}

export interface MenuModifierRow {
  id: string;
  group_id: string;
  name: string;
  price_delta_cents: number;
  currency: string;
  is_available: boolean;
}

export interface MenuModifierGroupRow {
  id: string;
  menu_item_id: string;
  name: string;
  selection_mode: "single" | "multi";
  min_select: number;
  max_select: number | null;
  is_active: boolean;
}

export interface RequestedLine {
  menuItemId: string;
  quantity: number;
  modifierIds: string[];
  notes: string | null;
}

export interface PricedModifier {
  menuModifierId: string;
  groupNameAtOrder: string;
  modifierNameAtOrder: string;
  priceDeltaCents: number;
  currency: string;
}

export interface PricedLine {
  lineNo: number;
  menuItemId: string;
  itemNameAtOrder: string;
  unitPriceCents: number;
  currency: string;
  quantity: number;
  modifiersTotalCents: number;
  lineTotalCents: number;
  notes: string | null;
  modifiers: PricedModifier[];
}

export interface DiscountedVenueLine extends PricedLine {
  listLineCents: number;
  netLineCents: number;
  discountCents: number;
  netUnitPriceCents: number;
  discounts: DiscountQuote["lines"][number]["applied"];
}

export interface DiscountedVenueCart {
  listSubtotalCents: number;
  discountCents: number;
  netSubtotalCents: number;
  lines: DiscountedVenueLine[];
}

/** Build the SQL engine input without performing any discount arithmetic. */
export function venueDiscountEngineLines(input: {
  lines: readonly PricedLine[];
  itemsById: ReadonlyMap<string, MenuItemRow>;
  venueId: string;
  timezone: string;
}): DiscountEngineLine[] {
  return input.lines.map((line) => ({
    lineRef: String(line.lineNo).padStart(3, "0"),
    itemKind: "menu_item",
    itemId: line.menuItemId,
    listingKind: "venue_order",
    listingId: input.venueId,
    listUnitMinor: line.unitPriceCents + line.modifiersTotalCents,
    qty: line.quantity,
    valueScale: 1,
    countScale: 1,
    allowed: input.itemsById.get(line.menuItemId)?.discounts_allowed !== false,
    tz: input.timezone || "UTC",
  }));
}

/** Join SQL-owned quote lines back to their list-price venue lines. */
export function applyVenueDiscountQuote(
  lines: readonly PricedLine[],
  quote: DiscountQuote,
): DiscountedVenueCart {
  const quoteByRef = new Map(quote.lines.map((line) => [line.lineRef, line]));
  const discountedLines = lines.map((line): DiscountedVenueLine => {
    const quoted = quoteByRef.get(String(line.lineNo).padStart(3, "0"));
    if (quoted === undefined) {
      throw new Error("venue_discount_quote_line_missing");
    }
    return {
      ...line,
      listLineCents: quoted.lineListMinor,
      netLineCents: quoted.lineNetMinor,
      discountCents: quoted.lineDiscountMinor,
      netUnitPriceCents: quoted.netUnitMinor,
      discounts: quoted.applied,
    };
  });
  return {
    listSubtotalCents: quote.listSubtotalMinor,
    discountCents: quote.discountMinor,
    netSubtotalCents: quote.netSubtotalMinor,
    lines: discountedLines,
  };
}

export function venueDiscountSnapshot(
  quote: DiscountQuote,
  currency: string,
): Record<string, unknown> | null {
  if (quote.discountMinor <= 0 || quote.applied.length === 0) return null;
  return {
    currency: currency.toUpperCase(),
    applied: quote.applied,
    lines: quote.lines,
  };
}

export type CartFailure =
  | { code: "item_not_orderable"; item: string }
  | { code: "modifier_selection_invalid"; group: string }
  | { code: "mixed_currency" }
  | { code: "order_total_invalid" };

export type CartResult =
  | { ok: true; lines: PricedLine[]; subtotalCents: number; currency: string }
  | { ok: false; failure: CartFailure };

/**
 * Price a cart against SERVER-READ menu rows. Nothing here reads a price from
 * the request. Fails closed on the first violation, naming the item or group so
 * the user-visible copy can say WHICH one.
 *
 * `orderableItemIds` is the P-13 derivation (menu active, inside its service
 * window in VENUE-LOCAL time, venue verified, ordering enabled and unpaused)
 * computed by the caller, which is the only place that knows the venue's clock.
 * An item absent from that set is `item_not_orderable`, named.
 */
export function priceCart(input: {
  requested: RequestedLine[];
  itemsById: Map<string, MenuItemRow>;
  groupsByItemId: Map<string, MenuModifierGroupRow[]>;
  modifiersById: Map<string, MenuModifierRow>;
  orderableItemIds: Set<string>;
}): CartResult {
  const { requested, itemsById, groupsByItemId, modifiersById } = input;
  if (requested.length === 0) {
    return { ok: false, failure: { code: "order_total_invalid" } };
  }

  const lines: PricedLine[] = [];
  const currencies = new Set<string>();
  let subtotalCents = 0;
  let lineNo = 0;

  for (const req of requested) {
    lineNo += 1;
    const item = itemsById.get(req.menuItemId);
    if (item === undefined) {
      return {
        ok: false,
        failure: { code: "item_not_orderable", item: "That item" },
      };
    }
    // P-4b — a NULL price_cents item is "price on request" and is structurally
    // not orderable: venue_order_items.unit_price_cents is NOT NULL.
    if (
      item.price_cents === null || !item.is_available ||
      !input.orderableItemIds.has(item.id)
    ) {
      return {
        ok: false,
        failure: { code: "item_not_orderable", item: item.name },
      };
    }
    if (
      !Number.isInteger(req.quantity) || req.quantity < 1 || req.quantity > 99
    ) {
      return { ok: false, failure: { code: "order_total_invalid" } };
    }

    currencies.add(item.currency);

    const groups = groupsByItemId.get(item.id) ?? [];
    const chosen: PricedModifier[] = [];
    const chosenIds = new Set(req.modifierIds);
    if (chosenIds.size !== req.modifierIds.length) {
      // A duplicate modifier id would double-charge a delta.
      return { ok: false, failure: { code: "order_total_invalid" } };
    }

    // Every chosen modifier must belong to a group of THIS item and be available.
    const groupIds = new Set(
      groups.filter((g) => g.is_active).map((g) => g.id),
    );
    for (const modifierId of req.modifierIds) {
      const modifier = modifiersById.get(modifierId);
      if (
        modifier === undefined || !modifier.is_available ||
        !groupIds.has(modifier.group_id)
      ) {
        const owning = groups.find((g) => g.id === modifier?.group_id);
        return {
          ok: false,
          failure: {
            code: "modifier_selection_invalid",
            group: owning?.name ?? "that option",
          },
        };
      }
      const group = groups.find((g) => g.id === modifier.group_id)!;
      // P-11a — a modifier priced in another currency IS the cross-sum bug in
      // disguise. Re-asserted here even though a trigger also enforces it.
      currencies.add(modifier.currency);
      chosen.push({
        menuModifierId: modifier.id,
        groupNameAtOrder: group.name,
        modifierNameAtOrder: modifier.name,
        priceDeltaCents: modifier.price_delta_cents,
        currency: modifier.currency,
      });
    }

    // Group satisfaction: min_select met, max_select not exceeded.
    for (const group of groups) {
      if (!group.is_active) continue;
      const count = chosen.filter((c) =>
        modifiersById.get(c.menuModifierId)?.group_id === group.id
      ).length;
      const max = group.max_select ??
        (group.selection_mode === "single" ? 1 : Number.MAX_SAFE_INTEGER);
      if (count < group.min_select || count > max) {
        return {
          ok: false,
          failure: { code: "modifier_selection_invalid", group: group.name },
        };
      }
    }

    const modifiersTotalCents = chosen.reduce(
      (sum, c) => sum + c.priceDeltaCents,
      0,
    );
    const unitPriceCents = item.price_cents;
    if (unitPriceCents + modifiersTotalCents < 0) {
      // A negative-portion modifier can never drive a line below zero.
      return { ok: false, failure: { code: "order_total_invalid" } };
    }
    const lineTotalCents = (unitPriceCents + modifiersTotalCents) *
      req.quantity;

    lines.push({
      lineNo,
      menuItemId: item.id,
      itemNameAtOrder: item.name,
      unitPriceCents,
      currency: item.currency,
      quantity: req.quantity,
      modifiersTotalCents,
      lineTotalCents,
      notes: req.notes,
      modifiers: chosen,
    });
    subtotalCents += lineTotalCents;
  }

  // P-22 gate 6 / I-PROPOSED-1767-NEVER-CROSS-SUM-CURRENCIES.
  if (currencies.size > 1) {
    return { ok: false, failure: { code: "mixed_currency" } };
  }
  if (subtotalCents < 0) {
    return { ok: false, failure: { code: "order_total_invalid" } };
  }

  return {
    ok: true,
    lines,
    subtotalCents,
    currency: [...currencies][0] ?? "",
  };
}

// ---------------------------------------------------------------------------
// The money shape (P-17 / P-18 / P-19 / P-21).
// ---------------------------------------------------------------------------
export interface VenueOrderMoneyInput {
  subtotalCents: number;
  serviceChargeBps: number;
  /** null = the sitting has not been asked yet; 0 = explicitly declined. */
  tipBps: number | null;
  /** A flat tip in minor units, when the guest typed an amount instead of a %. */
  tipFlatCents: number | null;
  switches: PricingSwitches;
  region: PricingRegion;
  currency: string;
  effectiveTakeRateBps: number;
  takeRateSource: "brand_override" | "platform_default";
  serviceFeeBps?: number;
  /** NG only — country_vat_config bps. */
  vatRateBps?: number | null;
  /**
   * #4490 spec 08 O2: a Till card payment carries its share of the check's
   * service charge as an exact amount (never re-derived from bps, unlike
   * billToPhone's `serviceChargeBps: 0`). Inside the fee basis, as always.
   */
  serviceChargeCentsOverride?: number;
}

export interface VenueOrderMoney {
  subtotalCents: number;
  serviceChargeBps: number;
  serviceChargeCents: number;
  /** subtotal + service charge. The ONLY thing the take-rate ever multiplies. */
  feeBasisCents: number;
  minglaFeeCents: number;
  platformServiceFeeCents: number;
  buyerSubtotalCents: number;
  taxAmountCents: number;
  /**
   * Issue #1793 (SPEC #1788 P-19, P-20) — the ONE combined "Fees & tax" line the
   * cart renders, computed HERE.
   *
   * The guest checkout shows four money lines and nothing else: the items'
   * subtotal, the venue's own service charge (its own label, never merged), ONE
   * combined "Fees & tax" line that is Mingla's fees plus any additive tax, and
   * the tip. Before this field existed the only way for a cart to draw that
   * combined line was to subtract server numbers from each other on the client —
   * which is client-side money math wearing a display costume, and precisely
   * what P-20 forbids. So the server states it.
   *
   * The identity that makes the cart unfalsifiable, asserted in the tests:
   *
   *     subtotal + serviceCharge + feesAndTax + tip === total
   *
   * It holds by construction: feesAndTax is `buyerSubtotal - feeBasis + tax`,
   * and feeBasis is `subtotal + serviceCharge`, so the two service-charge terms
   * cancel and what is left is `buyerSubtotal + tax + tip` — the definition of
   * `totalCents`. A surface that renders these four lines therefore cannot show
   * a total that disagrees with what the provider is asked to charge.
   *
   * The TIP IS NOT IN IT. That is the visible half of P-18: Mingla's fee is a
   * function of the fee basis, the fee basis cannot contain a tip, and the line
   * that carries Mingla's fee therefore cannot either.
   */
  feesAndTaxCents: number;
  tipCents: number;
  totalCents: number;
  taxBasis: TaxBasis;
  pricingBreakdown: PricingBreakdown;
}

export function computeVenueOrderMoney(
  input: VenueOrderMoneyInput,
): VenueOrderMoney {
  // (2) the venue's own service charge — VENUE revenue, so it IS inside the fee
  // basis. This is the deliberate contrast with a tip (D-9 / P-19).
  const serviceChargeCents = input.serviceChargeCentsOverride !== undefined
    ? input.serviceChargeCentsOverride
    : feeFromBps(input.subtotalCents, input.serviceChargeBps);
  // (3) THE FEE BASIS.
  const feeBasisCents = input.subtotalCents + serviceChargeCents;

  // (4) the SHARED all-in engine. Never hand-rolled here.
  const engineInput: ComputeAllInInput = {
    baseCents: feeBasisCents,
    switches: input.switches,
    region: input.region,
    currency: input.currency,
    effectiveTakeRateBps: input.effectiveTakeRateBps,
    takeRateSource: input.takeRateSource,
    serviceFeeBps: input.serviceFeeBps ?? MINGLA_SERVICE_FEE_BPS,
  };
  const engine = computeBuyerSubtotal(engineInput);

  // (5) tax. P-21 — the launch posture is the SHIPPED degrade-to-flat-absorb
  // ladder, which produces an honest `unresolved_flat_absorb` rather than a
  // fabricated number. NO F&B Stripe Tax code is chosen here (OQ-3): the
  // per-item tax_code column is a seam, deliberately unpopulated, and any code
  // written into it later must first be verified against live Stripe docs.
  let taxBasis: TaxBasis = "unresolved_flat_absorb";
  let taxCents = 0;
  let amountTotalCents = engine.buyerSubtotalCents;
  if (input.region === "NG") {
    const vat = computeConfigVat(
      engine.buyerSubtotalCents,
      input.vatRateBps ?? 0,
      input.switches.pass_tax,
    );
    taxBasis = "config_vat";
    taxCents = vat.taxCents;
    amountTotalCents = vat.buyerTotalCents;
  } else if (
    input.switches.pass_tax &&
    taxBehaviorForRegion(input.region) === "inclusive"
  ) {
    const divisor = inclusiveVatDivisorForRegion(input.region);
    taxCents = engine.buyerSubtotalCents -
      Math.round(engine.buyerSubtotalCents / divisor);
    taxBasis = "venue_resolved";
    amountTotalCents = engine.buyerSubtotalCents;
  }

  const pricingBreakdown = buildPricingBreakdown({
    input: engineInput,
    amountTotalCents,
    taxCents,
    taxBasis,
    stripeTaxCalculationId: null,
  });

  // (6) THE TIP. Resolved LAST, from the SUBTOTAL only — never from the fee
  // basis, never from the buyer subtotal, and never from anything that has
  // already had a fee applied to it. Added to nothing but the total.
  const tipCents = resolveTipCents(
    input.subtotalCents,
    input.tipBps,
    input.tipFlatCents,
  );

  // (7) DERIVED from the engine's own numbers rather than re-decided here, so
  // this can never drift from buildPricingBreakdown:
  //   * GB/EU/CH inclusive — the VAT is INSIDE buyer_subtotal, so the ADDITIVE
  //     tax on the row is 0. Adding it again would charge the guest twice.
  //     The VAT still renders, from pricing_breakdown.components.tax_cents.
  //   * NG exclusive — VAT rides on top, so the difference is the real tax.
  //   * flat-absorb — 0, honestly.
  const buyerSubtotalCents = engine.buyerSubtotalCents;
  const taxAmountCents = Math.max(
    0,
    pricingBreakdown.buyer_total_cents - buyerSubtotalCents,
  );
  const totalCents = buyerSubtotalCents + taxAmountCents + tipCents;

  // (8) Issue #1793 — the ONE combined "Fees & tax" line, stated by the server
  // so no cart has to subtract one server number from another to draw it. The
  // tip is deliberately outside it: it is not a fee, and Mingla takes none of it.
  const feesAndTaxCents = buyerSubtotalCents - feeBasisCents + taxAmountCents;

  return {
    subtotalCents: input.subtotalCents,
    serviceChargeBps: input.serviceChargeBps,
    serviceChargeCents,
    feeBasisCents,
    minglaFeeCents: engine.miglaFeeCents,
    platformServiceFeeCents: engine.serviceFeeCents,
    buyerSubtotalCents,
    taxAmountCents,
    feesAndTaxCents,
    tipCents,
    totalCents,
    taxBasis,
    // I-PROPOSED-1767-EVERY-CHARGE-IS-VISIBLE — the venue's service charge and
    // the tip are carried as NAMED components alongside the engine's own
    // breakdown, so no checkout surface can render a charge the guest cannot
    // see, and neither is ever folded into the ONE combined "Fees & tax" line
    // (which stays Mingla's fees). ADDITIVE to the shared PricingBreakdown
    // shape — the engine's type is never forked.
    pricingBreakdown: {
      ...pricingBreakdown,
      venue_service_charge_bps: input.serviceChargeBps,
      venue_service_charge_cents: serviceChargeCents,
      tip_cents: tipCents,
    } as PricingBreakdown & {
      venue_service_charge_bps: number;
      venue_service_charge_cents: number;
      tip_cents: number;
    },
  };
}

/**
 * The tip, in minor units. A percentage preset applies to the SUBTOTAL only —
 * not the service charge, not the fees, not the tax — so a venue's own service
 * charge can never inflate the tip the guest thought they were leaving.
 */
export function resolveTipCents(
  subtotalCents: number,
  tipBps: number | null,
  tipFlatCents: number | null,
): number {
  if (
    tipFlatCents !== null && Number.isInteger(tipFlatCents) && tipFlatCents > 0
  ) {
    return tipFlatCents;
  }
  if (tipBps !== null && Number.isInteger(tipBps) && tipBps > 0) {
    return feeFromBps(subtotalCents, tipBps);
  }
  return 0;
}

// ---------------------------------------------------------------------------
// P-23 layer 1 — the deterministic idempotency key.
//
// Deliberately DIFFERENT from the ticket path: it includes the sitting, so a
// table legitimately ordering "two more of the same" in a later sitting is not
// collapsed into the first order. The derived default is the CRASH-SAFETY
// FLOOR, not the primary mechanism — the client MUST send a per-tap key, and
// two identical rounds inside ONE sitting are exactly why.
//
// #1819 H-2 — `buyerKey` is REQUIRED and always mixed in. Before it, a guest
// with no sitting yet fell back to the literal string "new", so two counter-
// pickup guests ordering the same thing at the same venue in the same minute
// derived the SAME key: the second was silently handed the first's order.
// `buyerKey` is the contact triple order-create has already validated by this
// point, so it is genuinely per-caller — and it fixes the same collision INSIDE
// a sitting, where two people at one table ordering an identical round used to
// collapse into one order.
//
// It stays deterministic: the SAME caller retrying the SAME cart still derives
// the same key, which is the whole point of a crash-safety floor.
// ---------------------------------------------------------------------------
export interface VenueOrderIdempotencyInput {
  /** The sitting when one exists, else a per-request constant. */
  scopeId: string;
  /** WHO is ordering. Never empty — the caller validates contact first. */
  buyerKey: string;
  lines: RequestedLine[];
  tipBps: number | null;
  /** Already-normalised. Omitted so code-less keys stay byte-identical. */
  discountCode?: string | null;
}

export function venueOrderIdempotencyFingerprint(
  input: VenueOrderIdempotencyInput,
): string {
  const lineKey = input.lines
    .map((line) =>
      [
        line.menuItemId,
        line.quantity,
        [...line.modifierIds].sort().join("+"),
        (line.notes ?? "").trim(),
      ].join("~")
    )
    .sort()
    .join("|");
  return [
    input.scopeId,
    `buyer:${input.buyerKey.trim().toLowerCase()}`,
    lineKey,
    `tip:${input.tipBps ?? "none"}`,
    ...(input.discountCode ? [`code:${input.discountCode}`] : []),
  ].join(":");
}

export async function venueOrderIdempotencyKey(
  input: VenueOrderIdempotencyInput,
  sha256Hex: (value: string) => Promise<string>,
): Promise<string> {
  const digest = await sha256Hex(venueOrderIdempotencyFingerprint(input));
  return `venue_order:${input.scopeId}:${digest}`;
}

// ---------------------------------------------------------------------------
// P-13 — orderability is DERIVED, never stored. A stored copy of a seven-input
// derivation is a staleness bug with a schema.
//
// `service_window_end < service_window_start` means the window WRAPS MIDNIGHT
// (a late-night menu). A naive BETWEEN gets that wrong, which is why it is
// spelled out here and tested.
// ---------------------------------------------------------------------------
export function menuServiceWindowContains(
  window: {
    start: string | null; // "HH:MM:SS" venue-local
    end: string | null;
    days: number[] | null; // ISO 1..7
  },
  venueLocal: { isoDayOfWeek: number; minutesSinceMidnight: number },
): boolean {
  if (window.days !== null && !window.days.includes(venueLocal.isoDayOfWeek)) {
    return false;
  }
  if (window.start === null || window.end === null) return true; // always available
  const start = hhmmToMinutes(window.start);
  const end = hhmmToMinutes(window.end);
  if (start === null || end === null) return true;
  const now = venueLocal.minutesSinceMidnight;
  if (end >= start) return now >= start && now < end;
  // wraps midnight
  return now >= start || now < end;
}

function hhmmToMinutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(value.trim());
  if (match === null) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h > 23 || m > 59) {
    return null;
  }
  return h * 60 + m;
}

/**
 * N139 (#4490) — reserved domains no payment provider delivers to (RFC 2606 /
 * 6761). Paystack refuses them with a 400, so they are refused before any
 * payment call, in words the guest can act on.
 */
export function venueOrderEmailUndeliverable(email: string): boolean {
  const domain = email.trim().toLowerCase().split("@")[1] ?? "";
  return /(^|\.)(test|invalid|example|localhost|local)$/.test(domain);
}

/** N139 — a provider refusal that is about the email address. */
export function paystackRefusedEmail(message: string): boolean {
  return /email/i.test(message);
}
