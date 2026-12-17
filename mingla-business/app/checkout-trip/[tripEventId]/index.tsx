/**
 * Trip tickets selection screen. ORCH-0876 [Trip CRUD + Purchase Flow
 * Completion] — mirror of `app/checkout/[eventId]/index.tsx` for trips.
 *
 * Route: /checkout-trip/{tripEventId}
 *
 * Buyer arrives from TripPreview's "Reserve my spot" CTA. They pick which
 * pricing tier(s) + quantities. Subtotal updates live. Continue routes to
 * /checkout-trip/{tripEventId}/buyer.
 *
 * Architecture: trips have their own buyer-checkout chain — event-side
 * `getPublicEventById` hard-rejects trips by audit-test invariant. The
 * underlying `biz_ticket_checkout_create_session` RPC stays shared (Tr3
 * branching). Trip-tier shape adapts to TicketStub for QuantityRow reuse.
 *
 * Per SPEC_ORCH-0876_V2_FULL_PARITY §8.3.
 */

// orch-strict-grep-allow safearea-on-fullscreen-routes — design-intent full-bleed checkout header mirroring /checkout/[eventId]/index.tsx; insets.bottom IS applied (bottom dock) for home-indicator clearance; the top status-bar overlap with back arrow / "Reserve your spot" header / "1 OF 3" pill is the intended banner-style buyer aesthetic. Per ORCH-0876 mirror of ORCH-0859 [Tr2] REWORK 5b operator design ruling.

import React, { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";

import { radius as radiusTokens, space } from "../../../src/constants/designSystem";
import { checkoutStyles, color } from "../../../src/components/checkout/checkoutTheme";
import { tripPublicPath } from "../../../src/constants/publicUrls";
import { seedLineAddOns } from "@mingla/offering-rendering/publicAddOnPicks";
import { usePublicTripById } from "../../../src/hooks/usePublicTripById";
import {
  addOnsTheServerTakes,
  useAddOnRollout,
  useTripCheckoutAddOns,
  type TripAddOnsByTicketType,
} from "../../../src/hooks/useTripCheckoutAddOns";
import { useTripIntakeSchemasByEvent } from "../../../src/hooks/useIntakeSchema";
import { formatCurrency } from "../../../src/utils/currency";
import {
  quoteTotalA11yLabel,
  quoteTotalText,
  useQuoteFailureNoticeWanted,
  useSteadyQuote,
} from "../../../src/components/checkout/useSteadyQuote";
import { formatTripCalendarRange } from "../../../src/utils/tripCalendarDates";
import { projectInstallmentSchedule } from "../../../src/utils/installmentScheduleProjection";
// ORCH-1181 — the shared per-package installment sub-line copy (business + web +
// consumer identical). The deposit-due-today still comes from the existing
// projectInstallmentSchedule; this only formats the already-computed cents.
import { formatTripTierInstallmentNote } from "@mingla/offering-rendering";
import { tripBookingClosesAt } from "../../../../packages/offering-rendering/tripPlanV2Math";
import type { TripPricingTier } from "../../../src/services/tripsService";
import type {
  TicketAvailableAt,
  TicketStub,
  TicketVisibility,
} from "../../../src/store/draftEventStore";

import { Button } from "../../../src/components/ui/Button";
import { EmptyState } from "../../../src/components/ui/EmptyState";
import { EventCoverMedia } from "../../../src/components/ui/EventCoverMedia";
import { decideAutoSkip } from "./autoSkipDecision";
import { tripFunnelTotalSteps } from "./tripFunnelSteps";
import {
  tripCounterShape,
  tripIntakeState,
  type TripIntakeState,
} from "./tripCheckoutStepOrder";
import {
  parseSeededTripLines,
  resolveSeededCartPlanChoice,
  tierOffersPlan,
} from "../../../src/components/trip/tripCartPlanChoice";

import {
  useCart,
  useCartQuoteTotals,
  type TripPaymentPlanChoice,
} from "../../../src/components/checkout/CartContext";
import { CheckoutHeader } from "../../../src/components/checkout/CheckoutHeader";
import {
  BuyerConnectionNotice,
  preloadBuyerConnectionNotice,
} from "../../../src/components/buyer/BuyerConnectionNotice";
import { isConnectionFailure } from "../../../src/services/connectionFailure";
import { QuantityRow } from "../../../src/components/checkout/QuantityRow";
import { featureFlags } from "../../../src/config/featureFlags";
// META-ORCH-1187 P2 — buyer-web funnel parity: fire `web_checkout_started` on the
// trip checkout too (the event checkout already does; trips/experiences didn't,
// undercounting started checkouts). Web-only (native no-op via the .web split).
import { captureWeb, gaEvent } from "../../../src/analytics/webAnalytics";
import {
  CheckoutColumns,
  CheckoutOrderSummary,
  useCheckoutWideLayout,
} from "../../../src/components/checkout/CheckoutOrderSummary";

const CheckoutDiscountCodeField = React.lazy(() =>
  import("../../../src/components/checkout/DiscountCodeField").then(
    (module) => ({ default: module.CheckoutDiscountCodeField }),
  ),
);

// #3281 — the event cart's add-on picker, loaded on use: its chunk is fetched
// only when the add-ons flag is on and a package carries add-ons, so nothing
// joins the boot payload or this route until then (the S2 readers carry them).
const CartTicketExtras = React.lazy(() =>
  import("../../../src/components/addOns/addOnsUi").then(
    (module) => ({ default: module.CartTicketExtras }),
  ),
);

/** #3281 — true only when the flag is on and the reader sent add-ons. */
const showAddOnPicker = (buyerExtras: unknown): boolean =>
  featureFlags.extras && Array.isArray(buyerExtras) && buyerExtras.length > 0;

/**
 * Convert a TripPricingTier (DB shape) to a TicketStub (QuantityRow's
 * expected shape). Trip tiers are simpler than event tickets — no
 * visibility/door/sale-window mechanics — so we map straight defaults
 * for the buyer-checkout-irrelevant fields.
 */
const tierToTicketStub = (
  tier: TripPricingTier,
  addOns?: TripAddOnsByTicketType,
): TicketStub => ({
  id: tier.ticketTypeId,
  name: tier.tierName,
  priceGbp: tier.priceCents > 0 ? tier.priceCents / 100 : null,
  // ORCH-1147 — pass the server fee-grossed all-in through to the cart seed
  // (which reads stub.priceAllInGbp). Null → seed falls back to priceGbp/base.
  priceAllInGbp: tier.priceAllInGbp ?? null,
  currency: tier.currency,
  // ORCH-0946 — buyer-checkout sold-out gate + QuantityRow "+" cap need
  // remaining bookable seats, not total tier capacity. `quantityTotal`
  // never decreases as tickets sell, so before this fix the buyer could
  // tap "+" all the way to the payment screen on a sold-out trip and only
  // failed at the final 409 `ticket_capacity_exceeded`.
  capacity: tier.ticketsRemaining ?? tier.quantityTotal,
  isFree: tier.priceCents === 0,
  isUnlimited: tier.isUnlimited,
  visibility: "public" as TicketVisibility,
  displayOrder: 0,
  approvalRequired: false,
  passwordProtected: false,
  password: null,
  waitlistEnabled: false,
  minPurchaseQty: 1,
  maxPurchaseQty: null,
  allowTransfers: true,
  description: null,
  saleStartAt: null,
  saleEndAt: null,
  availableAt: "online" as TicketAvailableAt,
  // #3281 — the package's add-ons ride the stub, as on the event cart. The
  // trip-by-id read has none, so they come from the public trip reader.
  buyerExtras: tier.buyerExtras ?? addOns?.[tier.ticketTypeId],
});

// #3281 — a trip is one run: no per-date add-on scoping on its cart.
const NO_EVENT_DATES: readonly string[] = [];
const NO_OCCURRENCES: readonly never[] = [];

// issue #4522 G-6 — a trip stops taking bookings when its departure day
// begins in the trip's zone: the same instant the server refuses from.
const isTripPast = (
  startAtIso: string | null,
  timeZone: string | null,
): boolean => {
  if (startAtIso === null) return false;
  const start = new Date(startAtIso);
  if (!Number.isFinite(start.getTime())) return false;
  return Date.now() >= tripBookingClosesAt(start, timeZone || "UTC").getTime();
};

// #4420 — trip dates are calendar dates; read at UTC like the public page.
const formatTripDateLine = (
  startAtIso: string | null,
  endAtIso: string | null,
): string => formatTripCalendarRange(startAtIso, endAtIso);

// issue #4934 — the price-check failure notice loads on demand, never in the
// shared boot chunk; it renders nothing unless a check failed.
const QuoteFailureNotice = React.lazy(
  () => import("../../../src/components/checkout/QuoteFailureNotice"),
);

export default function CheckoutTripTicketsScreen(): React.ReactElement {
  const insets = useSafeAreaInsets();
  // issue #4420 audit — the sticky bar's real height pads the scroll.
  const [barHeight, setBarHeight] = useState(0);
  // #4304 — wide desktop: tickets left, a static order summary right.
  const wide = useCheckoutWideLayout();
  const router = useRouter();
  const params = useLocalSearchParams<{
    tripEventId: string;
    plan?: string;
    lines?: string;
  }>();
  const tripEventId =
    typeof params.tripEventId === "string" ? params.tripEventId : null;
  // ORCH-1130 — the public-page pay-full vs pay-over-time choice arrives as a
  // route param. Seed CartContext from it once on mount (default "full").
  const planParam: TripPaymentPlanChoice =
    params.plan === "installments" ? "installments" : "full";

  // META-ORCH-1174 Leg B3 — the §10 multi-package SELECTION arrives as a JSON
  // `lines` param `[{ticketTypeId, quantity, paymentPlanChoice?}]` (DEC-B). When
  // present we seed the cart with ALL selected packages (skipping tier-select),
  // mirroring ORCH-1138 "Reserve opens the cart directly". Parsed once (stable
  // string); malformed → empty (the auto-skip / tier-select path takes over).
  // ORCH-1180 — each row may also carry the per-package `paymentPlanChoice`
  // ("full" | "installments"). It is the AUTHORITATIVE pay-over-time signal (the
  // scalar `plan` param can lag the §10 box toggle); the seed effect below uses it
  // to set the cart-level choice so the cart is installment-aware. Absent/unknown
  // values are dropped (the line stays a plain full-price line).
  const seededLinesParam = React.useMemo(
    () => parseSeededTripLines(params.lines),
    [params.lines],
  );

  const publicTripQuery = usePublicTripById(tripEventId);
  const trip = publicTripQuery.data?.trip ?? null;
  const brand = publicTripQuery.data?.brand ?? null;
  // #3281 — each package's add-ons (read only while the add-ons flag is on).
  const tripAddOnsRead = useTripCheckoutAddOns(
    trip?.brandSlug ?? null,
    trip?.slug ?? null,
    featureFlags.extras,
  ).data;
  // #3281 G-9 — only add-ons the server's switches take with that package.
  const addOnRollout = useAddOnRollout(
    trip?.brandSlug ?? null,
    trip?.slug ?? null,
    featureFlags.extras,
  );
  const tripAddOns = React.useMemo(
    () =>
      addOnsTheServerTakes(
        tripAddOnsRead,
        (trip?.pricingTiers ?? []).map((t) => ({
          ticketTypeId: t.ticketTypeId,
          hasPlan: t.installmentSchedule !== null || (t.paymentPlan ?? null) !== null,
          isFree: t.priceCents === 0,
        })),
        addOnRollout,
      ),
    [tripAddOnsRead, trip?.pricingTiers, addOnRollout],
  );

  const {
    lines,
    paymentPlanChoice,
    quote,
    quoteStatus,
    setLineQuantity,
    setPaymentPlanChoice,
  } = useCart();
  const totals = useCartQuoteTotals();
  // issue #4934 — the last good total stays on screen while a refresh runs.
  const heldQuote = useSteadyQuote(quote, quoteStatus);
  const quoteNoticeWanted = useQuoteFailureNoticeWanted();

  // META-ORCH-1187 P2 — fire `web_checkout_started` once the buyer lands on the
  // trip cart and the trip event id resolves (begin of the web purchase funnel),
  // matching app/checkout/[eventId]/index.tsx. PostHog + GA4 `begin_checkout` for
  // the Ads link. Web-only (no-op on native). offering_type: "trip".
  const checkoutStartedRef = useRef<boolean>(false);
  useEffect(() => {
    if (checkoutStartedRef.current) return;
    if (tripEventId === null) return;
    checkoutStartedRef.current = true;
    captureWeb("web_checkout_started", {
      event_id: tripEventId,
      offering_type: "trip",
    });
    gaEvent("begin_checkout", { event_id: tripEventId });
  }, [tripEventId]);

  // ORCH-1178 — the cart step always shows, so the trip funnel is index → buyer
  // → [intake] → payment. Derive the visible total (3 without intake, 4 with) so
  // the "1 OF N" pill reads correctly. The cart is empty on first mount (the
  // buyer hasn't picked a tier yet), so the intake-presence probe keys off ANY
  // of the trip's tiers having a schema with ≥1 question — a stable answer that
  // matches what buyer/payment derive once a selection is committed. Same
  // anon-tolerant by-event query the buyer step uses.
  const intakeSchemasQuery = useTripIntakeSchemasByEvent(tripEventId ?? "", {
    enabled: tripEventId !== null,
  });
  // issue #3351 [free trip intake loop] — presence is read through the step
  // ORDER owner so this screen holds no second hand-rolled predicate over the
  // schema query. The cart is empty on first mount, so the probe runs over ALL
  // the trip's tiers (a stable answer) rather than over cart lines.
  const intakeState = React.useMemo<TripIntakeState>(
    () =>
      tripIntakeState({
        lines: trip === null ? [] : trip.pricingTiers,
        // issue #3351 P2-1 — the cart step's intake facts are settled only once
        // BOTH the trip's tiers and the schema read are in. Passing the schema
        // map while the trip is still loading would report "no questions" for a
        // trip whose tiers are not known yet, and the counter would then grow.
        schemas: trip === null ? undefined : intakeSchemasQuery.data,
        committed: {},
      }),
    [intakeSchemasQuery.data, trip],
  );
  // issue #3351 — the total is `isFree`-aware: a FREE cart never reaches the
  // payment step, so free+intake is 3 and free+no-intake is 2.
  // P2-1 — and it is derived FAIL-CLOSED. This is the screen the defect was
  // visible on: the cart is empty until a tier is picked, `useCartQuoteTotals()`
  // reports an empty cart as NOT free, so a multi-tier free trip opened at
  // "1 OF 4" and flipped to "1 OF 3" on the first tap. With no cart line the
  // trip's own tiers answer it instead.
  const counterShape = tripCounterShape({
    cartIsFree: totals.isFree,
    cartIsEmpty: totals.isEmpty,
    tiers: trip === null ? undefined : trip.pricingTiers,
    intake: intakeState,
  });
  const totalSteps = tripFunnelTotalSteps(counterShape);

  // ORCH-1130 ADDENDUM (Seth-BINDING) — the price shown beside the Continue CTA
  // (the Subtotal) follows the current pay-full vs pay-over-time selection
  // (seeded from the public-page route param). When pay-over-time is selected
  // and the cart holds a plan-active tier, the Subtotal reads the DEPOSIT DUE
  // TODAY (read from the same projected schedule the toggle renders, never
  // recomputed); otherwise it reads the full cart total. No-plan / pay-in-full
  // → full total, unchanged.
  const dueTodayCents =
    quote !== null && quote.dueTodayNetCents !== quote.netSubtotalCents
      ? quote.dueTodayNetCents
      : null;

  // ORCH-1147R2 — the FULL-TOTAL (non-deposit) branch leads with the server
  // fee-grossed all-in (totals.allInTotal), NOT the bare base subtotal
  // (totals.total), so the lead number matches the public page. The combined
  // "Fees & tax" line renders ONLY on the full-total path with a real pass-fee
  // delta — never on the installments "Due today" deposit branch (a partial
  // figure with its own semantics), and never split service-fee + VAT
  // (feedback_cart_combined_fees_tax_line). The deposit branch (dueTodayCents)
  // is unchanged. I-PROPOSED-1147R2-SELECTION-SHOWS-ALLIN.
  // ORCH-1152 — guard the empty cart: on mount the cart is empty and
  // useCartQuoteTotals() returns currency "", which crashed formatCurrency
  // (RangeError: Currency is invalid). Pass a safe code on the empty cart so the
  // computation never feeds "" into Intl. headlineAllIn is only DISPLAYED when
  // !isEmpty anyway. (formatCurrency is ALSO hardened against blank codes —
  // defense in depth; the explicit guard here does not rely on it.)
  const headlineAllIn = formatCurrency(
    totals.allInTotal,
    totals.isEmpty ? "GBP" : totals.currency,
  );
  // #4830 — Fees & tax shows only once the quote has landed.
  const showFeesTaxLine =
    !totals.isEmpty &&
    quoteStatus === "ready" &&
    !totals.isFree &&
    totals.hasFeesTaxDelta &&
    dueTodayCents === null;

  // ORCH-1130 — seed the cart's payment-plan choice from the public-page param.
  // ORCH-1180 — the `lines` JSON is the AUTHORITATIVE pay-over-time source: if ANY
  // seeded package carries paymentPlanChoice="installments", the whole cart leads
  // with the deposit (mirrors the consumer session-wide choice + Fix A's collapse),
  // overriding a possibly-stale scalar `plan` param. No installments line → honor
  // the scalar param (default "full"), so the pay-in-full opt-out is preserved.
  useEffect(() => {
    setPaymentPlanChoice(
      resolveSeededCartPlanChoice(seededLinesParam, planParam),
    );
    // Run once per mount with the inbound params; the Review step is the
    // last-chance editor thereafter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    if (trip !== null && trip.brandSlug !== null) {
      router.replace(
        tripPublicPath({
          brandSlug: trip.brandSlug,
          tripSlug: trip.slug,
        }) as never,
      );
      return;
    }
    router.replace("/(tabs)/home" as never);
  }, [router, trip]);

  const handleContinue = useCallback((): void => {
    if (tripEventId === null || totals.isEmpty) return;
    router.push(`/checkout-trip/${tripEventId}/buyer` as never);
  }, [router, tripEventId, totals.isEmpty]);

  // ORCH-1130 — single-tier auto-skip (the prod-universal 45/45 case). When the
  // trip has exactly ONE bookable tier and is bookable (not past / closed /
  // sold-out / empty), the tier-select step adds nothing: auto-add the sole
  // tier (qty 1) and replace into "Your details" so the funnel reads 2 steps.
  // All bookability guards run BEFORE the auto-skip — a sold-out / closed /
  // past single-tier trip still shows its EmptyState below, never auto-advances.
  // A >1-tier trip (no prod data) falls through to the legacy tier-select.
  //
  // ORCH-1130 Fix #2 — break the index⇄buyer ping-pong ("Maximum update depth").
  // The old effect dispatched setLineQuantity AND router.replace('/buyer') in the
  // SAME synchronous body. On a warm-cache 2nd entry the navigation raced the
  // cart write: /buyer mounted, read an EMPTY cart, and its empty-cart guard
  // bounced back to index → the auto-skip re-fired → infinite loop. The fix
  // is two-fold: (a) a useRef latch that flips true once we navigate, so the
  // effect never fires its navigation more than once per mount; and (b) gating
  // router.replace('/buyer') on the cart write having LANDED — we only navigate
  // on the commit where `lines` actually contains the sole tier (qty>=1), never
  // in the same body as the dispatch. This removes the empty-cart window the
  // pre-existing buyer.tsx guard ping-ponged against.
  // META-ORCH-1174 Leg B3 — seed the cart with the public-page MULTI-PACKAGE
  // selection (DEC-B), then advance to /buyer. Takes precedence over the single-
  // tier auto-skip below (which is gated off when seeded lines are present). Same
  // two-phase pattern as the auto-skip: dispatch the cart writes, and navigate only
  // on a later commit once the cart actually holds them (no ping-pong with the
  // /buyer empty-cart guard). Latched so it fires once per mount.
  const multiSeedNavigatedRef = useRef(false);
  useEffect(() => {
    if (tripEventId === null || trip === null) return;
    if (seededLinesParam.length === 0) return;
    if (multiSeedNavigatedRef.current) return;
    // issue #3281 — add-ons picked on the page wait for this cart's own add-on
    // read, so each is fitted to what the package takes here.
    if (
      featureFlags.extras &&
      tripAddOns === undefined &&
      seededLinesParam.some((line) => (line.addOns?.length ?? 0) > 0)
    ) {
      return;
    }
    // Resolve each requested line against the trip's real tiers (drop unknown ids,
    // clamp to remaining/unlimited). The cart already enforces capacity at commit;
    // this keeps the seed honest (DEC-D per-package capacity).
    const stubById = new Map(
      trip.pricingTiers.map(
        (t) => [t.ticketTypeId, tierToTicketStub(t)] as const,
      ),
    );
    const tierById = new Map(
      trip.pricingTiers.map((t) => [t.ticketTypeId, t] as const),
    );
    const resolved = seededLinesParam.flatMap((line) => {
      const stub = stubById.get(line.ticketTypeId);
      if (stub === undefined) return [];
      const tier = tierById.get(line.ticketTypeId);
      const cap =
        stub.isUnlimited || stub.capacity === null
          ? line.quantity
          : Math.max(0, stub.capacity);
      const qty = Math.min(line.quantity, cap);
      if (qty <= 0) return [];
      const addOns = featureFlags.extras
        ? seedLineAddOns(
            line.addOns,
            tier?.buyerExtras ?? tripAddOns?.[line.ticketTypeId],
            qty,
            NO_EVENT_DATES,
          )
        : undefined;
      return [
        {
          stub,
          qty,
          addOns,
          paymentPlanChoice:
            line.paymentPlanChoice === "installments" &&
            tierOffersPlan(tierById.get(line.ticketTypeId))
              ? ("installments" as const)
              : ("full" as const),
        },
      ];
    });
    if (resolved.length === 0) return;

    // Are all resolved lines already in the cart at the requested qty? If not,
    // dispatch the writes and WAIT for the next commit (do NOT navigate here).
    const allLanded = resolved.every(({ stub, qty, paymentPlanChoice, addOns }) =>
      lines.some(
        (l) =>
          l.ticketTypeId === stub.id &&
          l.quantity === qty &&
          (l.paymentPlanChoice ?? "full") === paymentPlanChoice &&
          (addOns === undefined ||
            JSON.stringify(l.addOns ?? []) === JSON.stringify(addOns)),
      ),
    );
    if (!allLanded) {
      for (const { stub, qty, paymentPlanChoice, addOns } of resolved) {
        setLineQuantity({
          ticketTypeId: stub.id,
          ticketName: stub.name,
          unitPrice: stub.priceGbp ?? 0,
          unitPriceAllIn: stub.priceAllInGbp ?? stub.priceGbp ?? 0,
          currency: stub.currency ?? trip.pricingTiers[0]?.currency ?? "USD",
          isFree: stub.isFree,
          quantity: qty,
          paymentPlanChoice,
          ...(addOns !== undefined ? { addOns } : {}),
        });
      }
      return;
    }
    // ORCH-1178 — the cart/quantity step ALWAYS shows and STAYS for every trip
    // (single AND multi tier). The public-page `lines` selection pre-seeds the
    // cart so the buyer sees their picks, but we NO LONGER auto-advance to /buyer
    // (the old single-tier `router.replace` is removed — it briefly showed the
    // cart then yanked the buyer to "Your details" with no chance to edit qty).
    // Just latch so we stop re-seeding; the buyer taps Continue to advance.
    multiSeedNavigatedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tripEventId, trip, seededLinesParam, lines, tripAddOns]);

  const autoSkipNavigatedRef = useRef(false);
  useEffect(() => {
    if (tripEventId === null || trip === null) return;
    // META-ORCH-1174 Leg B3 — when the public page passed an explicit multi-package
    // selection, the seeding effect above owns the funnel entry; the single-tier
    // auto-skip must NOT also fire (it would add tier[0] over the real selection).
    if (seededLinesParam.length > 0) return;
    const skipTickets = trip.pricingTiers.map((t) => tierToTicketStub(t));
    const sole = skipTickets[0];
    const outcome = decideAutoSkip({
      alreadyNavigated: autoSkipNavigatedRef.current,
      tripPresent: true,
      bookingsClosed: trip.bookingsClosed,
      isPast: isTripPast(trip.businessTrip.startAt, trip.timezone),
      tiers: skipTickets.map((t) => ({
        id: t.id,
        isUnlimited: t.isUnlimited,
        capacity: t.capacity,
      })),
      lines: lines.map((l) => ({
        ticketTypeId: l.ticketTypeId,
        quantity: l.quantity,
      })),
    });
    if (outcome === "noop") return;
    if (outcome === "addLine" && sole !== undefined) {
      // Cart write hasn't landed yet — dispatch and WAIT. We do NOT navigate in
      // this body; the next commit (with `lines` containing the tier) re-runs
      // the effect and yields "navigate". Idempotent: setLineQuantity sets.
      setLineQuantity({
        ticketTypeId: sole.id,
        ticketName: sole.name,
        unitPrice: sole.priceGbp ?? 0,
        // ORCH-1147 — seed the server fee-grossed all-in (priceAllInGbp) as the
        // headline-Total basis; falls back to base until the trip source plumbs
        // the per-tier all-in (never fabricate).
        unitPriceAllIn: sole.priceAllInGbp ?? sole.priceGbp ?? 0,
        currency: sole.currency ?? trip.pricingTiers[0]?.currency ?? "USD",
        isFree: sole.isFree,
        quantity: 1,
        paymentPlanChoice: tierOffersPlan(trip.pricingTiers[0])
          ? paymentPlanChoice
          : "full",
      });
      return;
    }
    // ORCH-1178 — outcome === "navigate": the sole tier's line is present
    // (qty>=1). We PRE-SEED the sole tier (the "addLine" branch above) so it's
    // editable at qty 1, but we NO LONGER auto-`router.replace` to /buyer — the
    // cart/quantity step ALWAYS stays so the buyer can edit quantity and tap
    // Continue. Just latch so the effect goes quiet (the sole tier is seeded,
    // no ping-pong). This supersedes the ORCH-1130 single-tier auto-skip
    // behaviorally (decideAutoSkip the pure fn is intentionally unchanged).
    autoSkipNavigatedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tripEventId, trip, lines]);

  // #4518 — fetch the designed notice once the page is idle (best effort).
  useEffect(preloadBuyerConnectionNotice, []);

  // #4518 — one notice when the offering could not load: Try again re-reads
  // (and stays on screen while it does), Back stays as the quiet second
  // action. Checked before the loading branch so a retry shows "Trying
  // again…" instead of swapping to the loading text.
  if (publicTripQuery.isError) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={totalSteps}
          title="Reserve your spot"
          onBack={handleBack}
        />
        <BuyerConnectionNotice
          variant={isConnectionFailure(publicTripQuery.error) ? "connection" : "server"}
          onRetry={() => publicTripQuery.refetch()}
          onBack={handleBack}
          testID="checkout-trip-connection-notice"
        />
      </View>
    );
  }

  // ----- Trip-not-found / past / closed empty states -----
  if (publicTripQuery.isLoading || publicTripQuery.isFetching) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={totalSteps}
          title="Reserve your spot"
          onBack={handleBack}
        />
        <View style={styles.emptyWrap}>
          <Text style={styles.emptyTitle}>Loading trip…</Text>
        </View>
      </View>
    );
  }

  if (trip === null) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={totalSteps}
          title="Reserve your spot"
          onBack={handleBack}
        />
        <View style={styles.emptyWrap}>
          <EmptyState
            illustration="ticket"
            title="Trip not found"
            description="This trip link may be expired or moved."
            cta={{ label: "Back", onPress: handleBack }}
          />
        </View>
      </View>
    );
  }

  // ORCH-0875 [Tr4 Refund Tiers + Booking Deadline]: respect bookings_closed
  // gate. Tr4 SPEC §3.5.8 amendment will replace this branch with a richer
  // "Bookings closed on <date>" banner.
  if (trip.bookingsClosed) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={totalSteps}
          title="Reserve your spot"
          onBack={handleBack}
        />
        <View style={styles.emptyWrap}>
          <EmptyState
            illustration="ticket"
            title="Bookings closed"
            description="This trip stopped accepting new reservations."
            cta={{ label: "Back", onPress: handleBack }}
          />
        </View>
      </View>
    );
  }

  // Map pricing tiers → TicketStub for QuantityRow reuse.
  const tickets = trip.pricingTiers.map((t) => tierToTicketStub(t, tripAddOns));
  const isPast = isTripPast(trip.businessTrip.startAt, trip.timezone);
  const allSoldOut =
    tickets.length > 0 &&
    tickets.every((t) => !t.isUnlimited && (t.capacity ?? 0) <= 0);

  if (isPast || tickets.length === 0 || allSoldOut) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={totalSteps}
          title="Reserve your spot"
          onBack={handleBack}
        />
        <View style={styles.emptyWrap}>
          <EmptyState
            illustration="ticket"
            title={
              isPast
                ? "Bookings closed"
                : tickets.length === 0
                  ? "Pricing isn't ready yet"
                  : "Sold out"
            }
            description={
              isPast
                ? "Reservations are closed for this trip."
                : tickets.length === 0
                  ? "The trip planner hasn't set pricing tiers yet."
                  : "All spots on this trip are gone."
            }
            cta={{ label: "Back to trip", onPress: handleBack }}
          />
        </View>
      </View>
    );
  }

  const continueLabel = totals.isFree ? "Reserve free spot" : "Continue";
  const dateLine = formatTripDateLine(
    trip.businessTrip.startAt,
    trip.businessTrip.endAt,
  );

  return (
    <View style={styles.host}>
      <CheckoutHeader
        stepIndex={0}
        totalSteps={totalSteps}
        title="Reserve your spot"
        onBack={handleBack}
      />
      <CheckoutColumns wide={wide}>
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.scrollContent,
            {
              paddingBottom: wide
                ? space[7]
                : Math.max(insets.bottom + 140, barHeight + space[4]),
            },
          ]}
          showsVerticalScrollIndicator={false}
        >
          {/* Trip mini-card: cover + title + brand/date line */}
          {/* #4420 — on desktop the ticket stub carries this. */}
          <View style={[styles.miniCard, wide ? styles.hiddenOnWide : null]}>
            <EventCoverMedia
              hue={0}
              mediaUrl={trip.coverMediaUrl}
              mediaType={
                trip.coverMediaType as "image" | "video" | "gif" | null
              }
              radius={0}
              label=""
              style={styles.miniCover}
            />
            <Text style={styles.miniTitle} numberOfLines={2}>
              {trip.title.trim().length > 0 ? trip.title : "Untitled trip"}
            </Text>
            <Text style={styles.miniSubtitle} numberOfLines={1}>
              {brand?.name ?? "Mingla"}
              {dateLine.length > 0 ? ` · ${dateLine}` : ""}
            </Text>
            {trip.businessTrip.destinationLocationText !== null ? (
              <Text style={styles.miniDestination} numberOfLines={1}>
                {trip.businessTrip.destinationLocationText}
              </Text>
            ) : null}
          </View>

          <Text style={styles.sectionLabel}>Select your tier</Text>

          {/* ORCH-1130 — the passive per-tier installment projection is REMOVED.
            The pay-full vs pay-over-time schedule now lives behind the selector
            on the public page + Review step. This legacy multi-tier picker only
            renders for >1-tier trips (no prod data); single-tier auto-skips. */}
          {tickets.map((ticket) => {
            const line = lines.find((l) => l.ticketTypeId === ticket.id);
            const qty = line?.quantity ?? 0;
            // ORCH-1181 — per-package installment sub-line on the tile. Shown ONLY
            // when pay-over-time is this line's choice AND this tier is on a
            // plan AND it has ≥1 selected. The deposit comes from the SAME
            // projectInstallmentSchedule the cart-level "Due today" reads (lines
            // 195-215) — never recomputed/fabricated. No-plan / pay-in-full / cart
            // "full" → null (events untouched: trip-only tiers carry a schedule).
            const sourceTier =
              line?.paymentPlanChoice === "installments"
                ? trip.pricingTiers.find((t) => t.ticketTypeId === ticket.id)
                : undefined;
            const tierDeposit =
              sourceTier !== undefined &&
              sourceTier.installmentSchedule !== null &&
              qty >= 1
                ? (projectInstallmentSchedule(sourceTier, new Date(), qty)
                    ?.depositCents ?? null)
                : null;
            const installmentNote = formatTripTierInstallmentNote(
              tierDeposit,
              ticket.currency ?? trip.pricingTiers[0]?.currency ?? "USD",
              (value, currency) => formatCurrency(value, currency),
            );
            return (
              <View key={ticket.id} style={styles.tierWrap}>
                <QuantityRow
                  ticket={ticket}
                  quantity={qty}
                  installmentNote={installmentNote}
                  onQuantityChange={(next): void =>
                    setLineQuantity({
                      ticketTypeId: ticket.id,
                      ticketName: ticket.name,
                      unitPrice: ticket.priceGbp ?? 0,
                      // ORCH-1147 — server fee-grossed all-in (priceAllInGbp) as
                      // the headline-Total basis; base fallback (never fabricate).
                      unitPriceAllIn:
                        ticket.priceAllInGbp ?? ticket.priceGbp ?? 0,
                      currency:
                        ticket.currency ??
                        trip.pricingTiers[0]?.currency ??
                        "USD",
                      isFree: ticket.isFree,
                      quantity: next,
                      paymentPlanChoice:
                        lines.find((line) => line.ticketTypeId === ticket.id)
                          ?.paymentPlanChoice ??
                        (sourceTier?.installmentSchedule != null
                          ? paymentPlanChoice
                          : "full"),
                    })
                  }
                />
                {showAddOnPicker(ticket.buyerExtras) ? (
                  <React.Suspense fallback={null}>
                    <CartTicketExtras
                      ticket={ticket}
                      line={lines.find(
                        (line) => line.ticketTypeId === ticket.id,
                      )}
                      eventDateIds={NO_EVENT_DATES}
                      occurrences={NO_OCCURRENCES}
                      allDaysPass={false}
                      currency={
                        ticket.currency ??
                        trip.pricingTiers[0]?.currency ??
                        "USD"
                      }
                    />
                  </React.Suspense>
                ) : null}
              </View>
            );
          })}
        </ScrollView>

        {/* Sticky bottom bar (narrow) / order summary (wide) — #4304 */}
        <CheckoutOrderSummary
          wide={wide}
          bottomInset={insets.bottom}
          onBarHeight={setBarHeight}
          // #4420 §4.1 — the desktop ticket stub carries the offering.
          stub={{ title: trip.title.trim().length > 0 ? trip.title : "Untitled trip", eyebrow: dateLine.length > 0 ? dateLine : null, coverUrl: trip.coverMediaUrl ?? null }}
        >
          <React.Suspense fallback={null}>
            <CheckoutDiscountCodeField
              collapsible={!wide}
              surface="web_trip"
              disabled={totals.isEmpty}
              saleNameByLineRef={Object.fromEntries(
                trip.pricingTiers.map((tier) => [
                  tier.ticketTypeId,
                  tier.saleName ?? "sale",
                ]),
              )}
            />
          </React.Suspense>
          {showFeesTaxLine ? (
            <View style={styles.feesTaxRow}>
              <Text style={styles.feesTaxLabel}>Fees &amp; tax</Text>
              <Text style={styles.feesTaxValue}>
                {formatCurrency(totals.feesTaxCents, totals.currency, true)}
              </Text>
            </View>
          ) : null}
          {/* issue #4934 — a failed price check says so, with Try again. */}
          {quoteNoticeWanted ? (
            <React.Suspense fallback={null}>
              <QuoteFailureNotice />
            </React.Suspense>
          ) : null}
          <View style={styles.subtotalRow}>
            <Text style={styles.subtotalLabel}>
              {dueTodayCents !== null && !totals.isEmpty && !totals.isFree
                ? "Due today"
                : "Total"}
            </Text>
            <Text
              style={styles.subtotalValue}
              accessibilityLabel={
                totals.isEmpty ? undefined : quoteTotalA11yLabel(quoteStatus, heldQuote)
              }
            >
              {totals.isEmpty
                ? "—"
                : quoteTotalText(
                    quoteStatus,
                    heldQuote,
                    totals.isFree
                      ? "Free"
                      : dueTodayCents !== null
                        ? formatCurrency(dueTodayCents, totals.currency, true)
                        : headlineAllIn,
                    (held) =>
                      held.buyerTotalCents === 0
                        ? "Free"
                        : formatCurrency(held.buyerTotalCents, held.currency, true),
                  )}
            </Text>
          </View>
          <Button
            label={continueLabel}
            onPress={handleContinue}
            variant="primary"
            size="lg"
            fullWidth
            disabled={totals.isEmpty || quoteStatus !== "ready"}
            accessibilityLabel={
              totals.isEmpty
                ? "Add a tier above"
                : quoteStatus === "error"
                  ? "Price check failed"
                  : quoteStatus !== "ready"
                  ? "Waiting for your latest total"
                  : totals.isFree
                    ? "Reserve free spot"
                    : dueTodayCents !== null
                      ? `Continue to buyer details, due today ${formatCurrency(dueTodayCents, totals.currency, true)}`
                      : `Continue to buyer details, total ${headlineAllIn}`
            }
          />
        </CheckoutOrderSummary>
      </CheckoutColumns>
    </View>
  );
}

const styles = checkoutStyles(() => StyleSheet.create({
  hiddenOnWide: { display: "none" },
  host: {
    flex: 1,
    backgroundColor: color.canvas,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: space[6],
    paddingTop: space[4],
  },
  miniCard: {
    marginBottom: space[6],
  },
  miniCover: {
    height: 64,
    borderRadius: radiusTokens.md,
    marginBottom: space[2],
  },
  miniTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: color.text1,
    letterSpacing: -0.3,
  },
  miniSubtitle: {
    fontSize: 13,
    color: color.text3,
    marginTop: 2,
  },
  miniDestination: {
    fontSize: 12,
    color: color.text3,
    marginTop: 2,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: color.text3,
    letterSpacing: 1.4,
    marginBottom: space[2],
  },
  // Wrap each QuantityRow so spacing between tier rows stays consistent.
  // (ORCH-1130 — the per-tier passive plan card was removed.)
  tierWrap: {
    width: "100%",
  },
  emptyWrap: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: space[6],
  },
  emptyTitle: {
    color: color.text2,
    fontSize: 14,
    textAlign: "center",
  },
  subtotalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    marginBottom: space[2],
  },
  // ORCH-1147R2 — quiet combined "Fees & tax" line above the prominent Total
  // (full-total path only; never on the installments deposit branch).
  feesTaxRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    marginBottom: space[1],
  },
  feesTaxLabel: {
    fontSize: 12,
    color: color.text3,
    fontWeight: "500",
  },
  feesTaxValue: {
    fontSize: 13,
    color: color.text3,
    fontWeight: "600",
  },
  subtotalLabel: {
    fontSize: 13,
    color: color.text3,
    fontWeight: "500",
  },
  subtotalValue: {
    fontSize: 20,
    color: color.text1,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
}));
