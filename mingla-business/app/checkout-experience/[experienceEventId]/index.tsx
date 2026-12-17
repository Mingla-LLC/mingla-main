/**
 * Experience ticket selection screen. META-ORCH-1059 Sub-D — mirror of
 * `app/checkout-trip/[tripEventId]/index.tsx` for experiences.
 *
 * Route: /checkout-experience/{experienceEventId}
 *
 * Buyer arrives from ExperienceCheckoutFlow's "Get my spot" CTA. An
 * experience sells as ONE ticket (the whole itinerary) — there is NO per-stop
 * or multi-tier selection. The single ticket_types row is shown with a
 * QuantityRow (1+); Continue routes to /buyer.
 *
 * Architecture: experiences have their own buyer-checkout chain (event-side
 * /checkout/[eventId] hard-rejects non-event rows by audit-test invariant).
 * The underlying `ticket-checkout-create` edge fn / RPC stays shared — keyed
 * on the experience's events-row id (COMMS-0014/0016).
 */

// orch-strict-grep-allow safearea-on-fullscreen-routes — design-intent full-bleed checkout header mirroring /checkout-trip/[tripEventId]/index.tsx; insets.bottom IS applied (bottom dock); the top status-bar overlap with the banner header is the intended buyer aesthetic.

import React, { useCallback, useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";

import { radius as radiusTokens, space } from "../../../src/constants/designSystem";
import { checkoutStyles, color } from "../../../src/components/checkout/checkoutTheme";
import { usePublicExperienceById } from "../../../src/hooks/usePublicExperience";
import { formatCurrency } from "../../../src/utils/currency";
import {
  quoteTotalA11yLabel,
  quoteTotalText,
  useQuoteFailureNoticeWanted,
  useSteadyQuote,
} from "../../../src/components/checkout/useSteadyQuote";
import {
  experienceBuyerVenueLine,
  formatExperienceDateSubline,
} from "../../../src/utils/experienceDateSubline";
import type { PublicExperienceTicket } from "../../../src/services/publicExperienceService";
import type {
  TicketAvailableAt,
  TicketStub,
  TicketVisibility,
} from "../../../src/store/draftEventStore";

import { Button } from "../../../src/components/ui/Button";
import { EmptyState } from "../../../src/components/ui/EmptyState";
import { EventCoverMedia } from "../../../src/components/ui/EventCoverMedia";

import {
  useCart,
  useCartQuoteTotals,
} from "../../../src/components/checkout/CartContext";
import { CheckoutHeader } from "../../../src/components/checkout/CheckoutHeader";
import {
  BuyerConnectionNotice,
  preloadBuyerConnectionNotice,
} from "../../../src/components/buyer/BuyerConnectionNotice";
import { isConnectionFailure } from "../../../src/services/connectionFailure";
import { QuantityRow } from "../../../src/components/checkout/QuantityRow";
import { featureFlags } from "../../../src/config/featureFlags";
import {
  experienceCheckoutOptions,
  experienceOptionSoldOut,
  experienceSeedLines,
} from "../../../src/components/experience/experienceCheckoutOptions";
import { decodeCartSeed } from "../../../src/constants/publicUrls";
import { decodeAddOnPicks } from "@mingla/offering-rendering/publicAddOnPicksWire";
import { seedLineAddOns } from "@mingla/offering-rendering/publicAddOnPicks";
// META-ORCH-1187 P2 — buyer-web funnel parity: fire `web_checkout_started` on the
// experience checkout too (the event checkout already does; trips/experiences
// didn't, undercounting started checkouts). Web-only (native no-op via .web split).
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
// only when the add-ons flag is on and a ticket carries add-ons, so nothing
// joins the boot payload or this route until then (the S2 readers carry them).
const CartTicketExtras = React.lazy(() =>
  import("../../../src/components/addOns/addOnsUi").then(
    (module) => ({ default: module.CartTicketExtras }),
  ),
);

/** #3281 — true only when the flag is on and the reader sent add-ons. */
const showAddOnPicker = (buyerExtras: unknown): boolean =>
  featureFlags.extras && Array.isArray(buyerExtras) && buyerExtras.length > 0;

const ticketToStub = (ticket: PublicExperienceTicket): TicketStub => ({
  id: ticket.ticketTypeId,
  name: ticket.name,
  priceGbp: ticket.priceCents > 0 ? ticket.priceCents / 100 : null,
  // ORCH-1147 — pass the server fee-grossed all-in through to the cart seed
  // (which reads stub.priceAllInGbp). Null → seed falls back to priceGbp/base.
  priceAllInGbp: ticket.priceAllInGbp ?? null,
  currency: ticket.currency,
  capacity: ticket.ticketsRemaining ?? ticket.quantityTotal,
  isFree: ticket.priceCents === 0 || ticket.isFree,
  isUnlimited: ticket.isUnlimited,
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
  // #3281 — the ticket's add-ons ride the stub, as on the event cart.
  buyerExtras: ticket.buyerExtras,
});

// #3281 — add-on dates follow the chosen slot; the picker reads the cart's.
const NO_OCCURRENCES: readonly never[] = [];

const allDatesPast = (isos: string[], nowMs: number = Date.now()): boolean => {
  const valid = isos
    .map((iso) => new Date(iso).getTime())
    .filter((ms) => Number.isFinite(ms));
  if (valid.length === 0) return false;
  return valid.every((ms) => ms < nowMs);
};

// issue #4934 — the price-check failure notice loads on demand, never in the
// shared boot chunk; it renders nothing unless a check failed.
const QuoteFailureNotice = React.lazy(
  () => import("../../../src/components/checkout/QuoteFailureNotice"),
);

export default function CheckoutExperienceTicketScreen(): React.ReactElement {
  const insets = useSafeAreaInsets();
  // issue #4420 audit — the sticky bar's real height pads the scroll.
  const [barHeight, setBarHeight] = useState(0);
  // #4304 — wide desktop: tickets left, a static order summary right.
  const wide = useCheckoutWideLayout();
  const router = useRouter();
  // ORCH-1138 Leg 3 — the public /exp/ page threads the buyer's adaptive-Reserve
  // selection via route params: the chosen occurrence (`eventDateId`) + the
  // party-size (`quantity`, open-daily). Both OPTIONAL — single/no-date Reserve
  // sends neither and the checkout stays byte-identical.
  const params = useLocalSearchParams<{
    experienceEventId: string;
    eventDateId?: string;
    quantity?: string;
    bookedStartAt?: string;
    bookedEndAt?: string;
    partySize?: string;
    ticketTypeId?: string;
    // issue #3281 — add-ons picked on the page (`ticketId:addOnId:qty,…`).
    addOns?: string;
    // issue #3281 — counts per option set on a page with no time picker
    // (`optionId:qty,…`, the event checkout's seed format).
    seed?: string;
  }>();
  const experienceEventId =
    typeof params.experienceEventId === "string"
      ? params.experienceEventId
      : null;
  const seedEventDateId =
    typeof params.eventDateId === "string" && params.eventDateId.length > 0
      ? params.eventDateId
      : null;
  const seedQuantity = (() => {
    const n =
      typeof params.quantity === "string" ? Number(params.quantity) : NaN;
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null;
  })();
  const seedBookedStartAt =
    typeof params.bookedStartAt === "string" && params.bookedStartAt.length > 0
      ? params.bookedStartAt
      : null;
  const seedBookedEndAt =
    typeof params.bookedEndAt === "string" && params.bookedEndAt.length > 0
      ? params.bookedEndAt
      : null;
  const seedPartySize = (() => {
    const n =
      typeof params.partySize === "string" ? Number(params.partySize) : NaN;
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null;
  })();
  const seedTicketTypeId =
    typeof params.ticketTypeId === "string" && params.ticketTypeId.length > 0
      ? params.ticketTypeId
      : null;

  const seedAddOns = React.useMemo(
    () =>
      decodeAddOnPicks(typeof params.addOns === "string" ? params.addOns : undefined),
    [params.addOns],
  );

  const query = usePublicExperienceById(experienceEventId);
  const experience = query.data?.experience ?? null;
  const brand = query.data?.brand ?? null;

  const {
    lines,
    eventDateIds,
    quote,
    quoteStatus,
    setLineQuantity,
    setEventDateId,
    setBookedStartAt,
    setBookedEndAt,
    setPartySize,
  } = useCart();
  const totals = useCartQuoteTotals();
  // issue #4934 — the last good total stays on screen while a refresh runs.
  const heldQuote = useSteadyQuote(quote, quoteStatus);
  const quoteNoticeWanted = useQuoteFailureNoticeWanted();

  // META-ORCH-1187 P2 — fire `web_checkout_started` once the buyer lands on the
  // experience cart and the experience event id resolves (begin of the web
  // purchase funnel), matching app/checkout/[eventId]/index.tsx. PostHog + GA4
  // `begin_checkout` for the Ads link. Web-only (no-op on native).
  // offering_type: "experience".
  const checkoutStartedRef = React.useRef<boolean>(false);
  React.useEffect(() => {
    if (checkoutStartedRef.current) return;
    if (experienceEventId === null) return;
    checkoutStartedRef.current = true;
    captureWeb("web_checkout_started", {
      event_id: experienceEventId,
      offering_type: "experience",
    });
    gaEvent("begin_checkout", { event_id: experienceEventId });
  }, [experienceEventId]);

  // ORCH-1147R2 — the selection bottom bar leads with the server fee-grossed
  // all-in (totals.allInTotal), NOT the bare base subtotal (totals.total), so
  // the lead number matches the public page. The combined "Fees & tax" line
  // renders only on a real pass-fee delta (never split service-fee + VAT;
  // feedback_cart_combined_fees_tax_line). I-PROPOSED-1147R2-SELECTION-SHOWS-ALLIN.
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
    totals.hasFeesTaxDelta;

  // ORCH-1138 Leg 3 — seed the chosen occurrence into the cart once the param is
  // present (mirror the trip `plan` seed pattern). null param → no occurrence
  // (single/no-date) → cart.eventDateId stays null → byte-identical checkout.
  React.useEffect(() => {
    setEventDateId(seedEventDateId);
  }, [seedEventDateId, setEventDateId]);

  React.useEffect(() => {
    setBookedStartAt(seedBookedStartAt);
  }, [seedBookedStartAt, setBookedStartAt]);

  React.useEffect(() => {
    setBookedEndAt(seedBookedEndAt);
  }, [seedBookedEndAt, setBookedEndAt]);

  React.useEffect(() => {
    setPartySize(seedPartySize);
  }, [seedPartySize, setPartySize]);

  // ORCH-1138 Leg 3 — seed the party-size quantity (open-daily) onto the one line
  // once the experience + its ticket resolve. Runs once per (event, qty) seed.
  // issue #3281 R2 — prefer the chosen option when ticketTypeId is threaded.
  const seededQtyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (seedQuantity === null || experience?.ticket == null) return;
    const options =
      Array.isArray(experience.options) && experience.options.length > 0
        ? experience.options
        : [experience.ticket];
    const t =
      seedTicketTypeId !== null
        ? (options.find((o) => o.ticketTypeId === seedTicketTypeId) ??
          experience.ticket)
        : experience.ticket;
    const key = `${experienceEventId}:${seedQuantity}:${t.ticketTypeId}`;
    if (seededQtyRef.current === key) return;
    seededQtyRef.current = key;
    // issue #3281 — the add-ons picked under this option on the page, fitted
    // to what this line carries (the picker below can still change them).
    const addOns = featureFlags.extras
      ? seedLineAddOns(
          seedAddOns[t.ticketTypeId],
          t.buyerExtras,
          seedQuantity,
          seedEventDateId !== null ? [seedEventDateId] : [],
        )
      : undefined;
    setLineQuantity({
      ticketTypeId: t.ticketTypeId,
      ticketName: t.name,
      unitPrice: (t.priceCents ?? 0) / 100,
      unitPriceAllIn: t.priceAllInGbp ?? (t.priceCents ?? 0) / 100,
      currency: t.currency ?? "USD",
      isFree: t.isFree,
      quantity: seedQuantity,
      ...(addOns !== undefined ? { addOns } : {}),
    });
  }, [
    seedAddOns,
    seedEventDateId,
    seedQuantity,
    seedTicketTypeId,
    experience,
    experienceEventId,
    setLineQuantity,
  ]);

  // issue #3281 — a page with no time picker hands every option's count
  // (`seed`) and its add-ons; seed each line once the options resolve.
  const optionSeed = React.useMemo(
    () => decodeCartSeed(typeof params.seed === "string" ? params.seed : undefined),
    [params.seed],
  );
  const optionSeededRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (experience === null || Object.keys(optionSeed).length === 0) return;
    const key = `${experienceEventId}:${typeof params.seed === "string" ? params.seed : ""}`;
    if (optionSeededRef.current === key) return;
    optionSeededRef.current = key;
    for (const line of experienceSeedLines(
      experienceCheckoutOptions(experience),
      optionSeed,
      featureFlags.extras ? seedAddOns : {},
      seedEventDateId !== null ? [seedEventDateId] : [],
    )) {
      setLineQuantity(line);
    }
  }, [experience, experienceEventId, optionSeed, params.seed, seedAddOns, seedEventDateId, setLineQuantity]);

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    if (experience !== null) {
      router.replace(
        `/exp/${experience.brandSlug}/${experience.slug}` as never,
      );
      return;
    }
    router.replace("/(tabs)/home" as never);
  }, [router, experience]);

  const handleContinue = useCallback((): void => {
    if (experienceEventId === null || totals.isEmpty) return;
    router.push(`/checkout-experience/${experienceEventId}/buyer` as never);
  }, [router, experienceEventId, totals.isEmpty]);

  // #4518 — fetch the designed notice once the page is idle (best effort).
  useEffect(preloadBuyerConnectionNotice, []);

  // #4518 — one notice when the offering could not load: Try again re-reads
  // (and stays on screen while it does), Back stays as the quiet second
  // action. Checked before the loading branch so a retry shows "Trying
  // again…" instead of swapping to the loading text.
  if (query.isError) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={3}
          title="Get your spot"
          onBack={handleBack}
        />
        <BuyerConnectionNotice
          variant={isConnectionFailure(query.error) ? "connection" : "server"}
          onRetry={() => query.refetch()}
          onBack={handleBack}
          testID="checkout-experience-connection-notice"
        />
      </View>
    );
  }

  if (query.isLoading || query.isFetching) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={3}
          title="Get your spot"
          onBack={handleBack}
        />
        <View style={styles.emptyWrap}>
          <Text style={styles.emptyTitle}>Loading experience…</Text>
        </View>
      </View>
    );
  }

  if (experience === null) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={3}
          title="Get your spot"
          onBack={handleBack}
        />
        <View style={styles.emptyWrap}>
          <EmptyState
            illustration="ticket"
            title="Experience not found"
            description="This experience link may be expired or moved."
            cta={{ label: "Back", onPress: handleBack }}
          />
        </View>
      </View>
    );
  }

  const ticket = experience.ticket;
  const dateIsos = experience.dates.map((d) => d.startAt);
  const isEnded = allDatesPast(dateIsos);
  // issue #3281 Fix 3 — every option the buyer can book, free ones included
  // (Kids ₦0 beside Adult ₦5,000). This step used to list only the default
  // ticket, so every other option was unreachable at checkout.
  const bookableOptions = experienceCheckoutOptions(experience);
  const isSoldOut =
    bookableOptions.length > 0 && bookableOptions.every(experienceOptionSoldOut);

  if (ticket === null || isEnded || isSoldOut) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={3}
          title="Get your spot"
          onBack={handleBack}
        />
        <View style={styles.emptyWrap}>
          <EmptyState
            illustration="ticket"
            title={
              isEnded
                ? "This experience has ended"
                : ticket === null
                  ? "Not on sale yet"
                  : "Sold out"
            }
            description={
              isEnded
                ? "Bookings are closed for this experience."
                : ticket === null
                  ? "Pricing hasn't been set for this experience."
                  : "Every spot on this experience is gone."
            }
            cta={{ label: "Back to experience", onPress: handleBack }}
          />
        </View>
      </View>
    );
  }

  const stub = ticketToStub(ticket);
  const continueLabel = totals.isFree ? "Reserve free spot" : "Continue";
  const subline = formatExperienceDateSubline({
    // #4420 — city and country only before booking, like the public page.
    venueText: experienceBuyerVenueLine(experience.venueText),
    dateStartIsos: dateIsos,
    whenMode: experience.whenMode,
    recurrenceRule: experience.recurrenceRule,
    timeZone: experience.timezone,
    // issue #3281 — the booked start, on the experience's clock.
    bookedStartIso: seedBookedStartAt,
  });

  return (
    <View style={styles.host}>
      <CheckoutHeader
        stepIndex={0}
        totalSteps={3}
        title="Get your spot"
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
          {/* #4420 — on desktop the ticket stub carries this. */}
          <View style={[styles.miniCard, wide ? styles.hiddenOnWide : null]}>
            <EventCoverMedia
              hue={0}
              mediaUrl={experience.coverMediaUrl}
              mediaType={experience.coverMediaType}
              radius={0}
              label=""
              style={styles.miniCover}
            />
            <Text style={styles.miniTitle} numberOfLines={2}>
              {experience.title.trim().length > 0
                ? experience.title
                : "Untitled experience"}
            </Text>
            <Text style={styles.miniSubtitle} numberOfLines={1}>
              {brand?.name ?? "Mingla"}
            </Text>
            {subline.length > 0 ? (
              <Text style={styles.miniSubtitle} numberOfLines={1}>
                {subline}
              </Text>
            ) : null}
          </View>

          <Text style={styles.sectionLabel}>Your spot</Text>

          {bookableOptions.map((option) => {
            const optionStub = ticketToStub(option);
            const optionLine = lines.find((l) => l.ticketTypeId === optionStub.id);
            const currency = optionStub.currency ?? ticket.currency ?? "USD";
            return (
              <View key={optionStub.id} testID={`issue-3281-experience-option-${optionStub.id}`}>
                <QuantityRow
                  ticket={optionStub}
                  quantity={optionLine?.quantity ?? 0}
                  onQuantityChange={(next): void =>
                    setLineQuantity({
                      ticketTypeId: optionStub.id,
                      ticketName: optionStub.name,
                      unitPrice: optionStub.priceGbp ?? 0,
                      // ORCH-1147 — server fee-grossed all-in (priceAllInGbp) as the
                      // headline-Total basis; falls back to base (never fabricate).
                      unitPriceAllIn: optionStub.priceAllInGbp ?? optionStub.priceGbp ?? 0,
                      currency,
                      isFree: optionStub.isFree,
                      quantity: next,
                    })
                  }
                />
                {showAddOnPicker(optionStub.buyerExtras) ? (
                  <React.Suspense fallback={null}>
                    <CartTicketExtras
                      ticket={optionStub}
                      line={optionLine}
                      eventDateIds={eventDateIds}
                      occurrences={NO_OCCURRENCES}
                      allDaysPass={false}
                      currency={currency}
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
          stub={{ title: experience.title.trim().length > 0 ? experience.title : "Untitled experience", eyebrow: typeof subline === "string" && subline.length > 0 ? subline : null, coverUrl: experience.coverMediaUrl ?? null }}
        >
          <React.Suspense fallback={null}>
            <CheckoutDiscountCodeField
              collapsible={!wide}
              surface="web_experience"
              disabled={totals.isEmpty}
              saleNameByLineRef={{
                [stub.id]: ticket.saleName ?? "sale",
              }}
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
            <Text style={styles.subtotalLabel}>Total</Text>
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
                    totals.isFree ? "Free" : headlineAllIn,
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
                ? "Add your spot above"
                : quoteStatus === "error"
                  ? "Price check failed"
                  : quoteStatus !== "ready"
                  ? "Waiting for your latest total"
                  : totals.isFree
                    ? "Reserve free spot"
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
  host: { flex: 1, backgroundColor: color.canvas },
  scroll: { flex: 1 },
  scrollContent: {
    paddingHorizontal: space[6],
    paddingTop: space[4],
  },
  miniCard: { marginBottom: space[6] },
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
  sectionLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: color.text3,
    letterSpacing: 1.4,
    marginBottom: space[2],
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
  // ORCH-1147R2 — quiet combined "Fees & tax" line above the prominent Total.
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
