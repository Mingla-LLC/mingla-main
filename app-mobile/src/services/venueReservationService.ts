/**
 * venueReservationService — META-ORCH-1148 sub-ORCH 2.2b [consumer reserve].
 * ---------------------------------------------------------------------------
 * The consumer-app client of the SHIPPED 2.2a guest-booking backend. Mirrors
 * the consumer ticket service + nativeCheckoutFlow consumption (SPEC §4.C):
 *
 *   createVenueReservation(input) → invokes `venue-reservation-create` with
 *     surface:"native". Returns the response UNION (the success discriminator is
 *     `kind`, NOT thrown). Transport / edge errors throw with a friendly message.
 *
 *   confirmVenueReservation({ reservationDraftId, buyerStatusToken }) → invokes
 *     `venue-reservation-confirm` (the fee finalize, after the native
 *     PaymentSheet succeeds). Returns { status, reservationId, ... }.
 *
 * It NEVER computes fee/tax — the server (the shared all-in engine) owns the
 * money math; this just relays the all-in totals the server returns (WYSIWYP).
 * The app user is ALWAYS signed in (root-gated), so the bearer token carried by
 * supabase.functions.invoke attaches the reservation to the signed-in user
 * (created_via='consumer'); we never build a sign-in step here (2.2b locked).
 */

import { supabase } from "./supabase";
import {
  extractFunctionError,
  extractFunctionErrorFields,
} from "../utils/edgeFunctionError";
import type {
  TicketQuoteCodeOutcome,
  TicketQuoteDiscount,
  TicketQuoteNotice,
} from "@mingla/offering-rendering/discountQuote";
import { getVenueOrganicJourneyToken } from "./venueOrganicCaptureService";
import { tablePickBody } from "@mingla/brand-rendering/venueFloor/guestTables";

export interface VenueReservationBuyer {
  name: string;
  email: string;
  phone: string;
  phoneCountryIso?: string | null;
  marketingOptIn?: boolean;
}

export interface CreateVenueReservationInput {
  /**
   * META-ORCH-1255(C) — the venue_listings row id (from the reservable
   * resolver's additive venue_id column). The edge fn scopes settings/
   * capacity/slots to THIS venue and derives the brand server-side (D-1);
   * the legacy brandId-only body is the shipped-binary shim
   * ([TRANSITIONAL-1]) and 409s `venue_ambiguous` on multi-venue brands.
   */
  venueId: string;
  /** Kept for display/analytics parity; the server re-derives it. */
  brandId: string;
  /** ISO 8601 instant of the chosen slot (UTC). */
  reservedForUtc: string;
  partySize: number;
  buyer: VenueReservationBuyer;
  occasion?: string | null;
  guestNotes?: string | null;
  discountCode?: string | null;
  quoteDigest?: string | null;
  /**
   * #3729 — the tables the guest picked (first chosen first; one table, a
   * preset pair or a group). Sent only when present.
   */
  tableIds?: string[] | null;
  /** #3729 — the seating area the guest chose ("Where would you like to sit?"). */
  spaceId?: string | null;
}

export interface VenueReservationPreview {
  kind: "preview";
  depositListCents: number;
  discountCents: number;
  depositNetCents: number;
  feesAndTaxCents: number;
  totalCents: number;
  currency: string;
  discounts: TicketQuoteDiscount[];
  codeOutcome: TicketQuoteCodeOutcome;
  notices: TicketQuoteNotice[];
  quoteDigest: string | null;
  requiresPayment: boolean;
}

export class VenueReservationReviewError extends Error {
  readonly quote: VenueReservationPreview;

  constructor(quote: VenueReservationPreview) {
    super("checkout_review_required");
    this.name = "VenueReservationReviewError";
    this.quote = quote;
  }
}

/** The all-in pricing breakdown the server returns (display only — WYSIWYP). */
export interface ReservationPricingBreakdown {
  buyer_total_cents: number;
  [key: string]: unknown;
}

/** The `venue-reservation-create` response union (SPEC §4.B). */
export type CreateVenueReservationResult =
  | {
      kind: "free_completed";
      reservationId: string;
      reservedForUtc: string;
      partySize: number;
      brandId: string;
      guestCancelToken?: string;
      receiptUrl?: string;
    }
  | {
      kind: "requires_payment";
      reservationDraftId: string;
      buyerStatusToken: string;
      totalCents: number;
      currency: string;
      clientSecret: string;
      paymentIntentId: string;
      pricingBreakdown: ReservationPricingBreakdown;
      publishableKey: string | null;
      stripeAccountId: string;
      customerId: string | null;
      customerEphemeralKeySecret: string | null;
      guestCancelToken?: string;
    }
  // A native client should never receive a web-redirect; surfaced so the caller
  // can fail cleanly (server/client mismatch).
  | {
      kind: "requires_web_redirect";
      reservationDraftId: string;
      buyerStatusToken: string;
      hostedCheckoutUrl: string | null;
      totalCents: number;
      currency: string;
      guestCancelToken?: string;
    }
  // META-ORCH-1076 — NG brands route through Paystack's hosted checkout. Falls
  // out of the shared reuse; the consumer reserve flow opens it in an in-app
  // browser then confirms via venue-reservation-confirm (the webhook is truth).
  | {
      kind: "requires_paystack_redirect";
      reservationDraftId: string;
      buyerStatusToken: string;
      authorizationUrl: string;
      returnUrl: string;
      reference: string;
      totalCents: number;
      currency: string;
      guestCancelToken?: string;
    };

export interface ConfirmVenueReservationInput {
  reservationDraftId: string;
  buyerStatusToken: string;
}

export type ConfirmVenueReservationResult =
  | {
      status: "completed";
      reservationId: string;
      reservedForUtc?: string;
      partySize?: number;
      brandId?: string;
      guestCancelToken?: string;
      receiptUrl?: string;
    }
  | { status: "pending"; reservationId: null }
  | { status: "failed"; reservationId: null };

/**
 * Create a venue reservation on the SIGNED-IN user's behalf (native surface).
 * The success discriminator is `kind`; transport/edge errors throw.
 */
export async function createVenueReservation(
  input: CreateVenueReservationInput,
): Promise<CreateVenueReservationResult> {
  const { data, error } = await supabase.functions.invoke<CreateVenueReservationResult>(
    "venue-reservation-create",
    {
      body: {
        // META-ORCH-1255(C): venueId is the scope key (the fn resolves the
        // brand from the venue row); brandId rides along for back-compat
        // logging only — the fn prefers venueId whenever present.
        venueId: input.venueId,
        brandId: input.brandId,
        surface: "native",
        returnContract: "host_v1",
        reservedForUtc: input.reservedForUtc,
        partySize: input.partySize,
        buyer: {
          name: input.buyer.name,
          email: input.buyer.email,
          phone: input.buyer.phone,
          phoneCountryIso: input.buyer.phoneCountryIso,
          marketingOptIn: input.buyer.marketingOptIn === true,
        },
        ...(input.occasion ? { occasion: input.occasion } : {}),
        ...(input.guestNotes ? { guestNotes: input.guestNotes } : {}),
        discountCode: input.discountCode ?? null,
        quoteDigest: input.quoteDigest ?? null,
        ...tablePickBody(input),
        organicJourneyToken: getVenueOrganicJourneyToken({
          brandId: input.brandId,
          venueId: input.venueId,
        }),
      },
    },
  );

  if (error) {
    const fields = await extractFunctionErrorFields(
      error,
      "Couldn't start your reservation. Tap to try again.",
    );
    const reviewQuote = fields.body?.quote;
    if (
      fields.token === "checkout_review_required" &&
      reviewQuote !== null &&
      typeof reviewQuote === "object"
    ) {
      throw new VenueReservationReviewError(
        reviewQuote as VenueReservationPreview,
      );
    }
    throw new Error(fields.token);
  }
  if (!data) {
    throw new Error("Empty reservation response from server.");
  }
  return data;
}

export async function previewVenueReservation(
  input: CreateVenueReservationInput,
): Promise<VenueReservationPreview> {
  const { data, error } = await supabase.functions.invoke<VenueReservationPreview>(
    "venue-reservation-create",
    {
      body: {
        venueId: input.venueId,
        brandId: input.brandId,
        surface: "native",
        mode: "preview",
        returnContract: "host_v1",
        reservedForUtc: input.reservedForUtc,
        partySize: input.partySize,
        buyer: {
          ...input.buyer,
          marketingOptIn: input.buyer.marketingOptIn === true,
        },
        ...(input.occasion ? { occasion: input.occasion } : {}),
        ...(input.guestNotes ? { guestNotes: input.guestNotes } : {}),
        discountCode: input.discountCode ?? null,
        ...tablePickBody(input),
      },
    },
  );
  if (error) {
    throw new Error(
      await extractFunctionError(
        error,
        "Couldn't get the reservation price. Tap to try again.",
      ),
    );
  }
  if (!data) throw new Error("Empty reservation preview from server.");
  return data;
}

/**
 * Finalize a FEE reservation after the native PaymentSheet succeeds. Idempotent
 * server-side (the 2.2a DEFECT-1 fix). Returns the completed/pending/failed
 * status; transport/edge errors throw.
 */
export async function confirmVenueReservation(
  input: ConfirmVenueReservationInput,
): Promise<ConfirmVenueReservationResult> {
  const { data, error } = await supabase.functions.invoke<ConfirmVenueReservationResult>(
    "venue-reservation-confirm",
    {
      body: {
        reservationDraftId: input.reservationDraftId,
        buyerStatusToken: input.buyerStatusToken,
      },
    },
  );
  if (error) {
    const message = await extractFunctionError(
      error,
      "We couldn't confirm your reservation. If you were charged, it will appear shortly.",
    );
    throw new Error(message);
  }
  if (!data) {
    throw new Error("Empty confirmation response from server.");
  }
  return data;
}
