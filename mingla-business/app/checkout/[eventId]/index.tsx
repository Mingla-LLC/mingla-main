/**
 * J-C1 — Tickets selection screen.
 *
 * Route: /checkout/{eventId}
 *
 * Buyer arrives from PublicEventPage's "Get tickets" CTA. They pick
 * which ticket types + quantities. Subtotal updates live. Continue
 * routes to /checkout/{eventId}/buyer.
 *
 * Hidden tickets (visibility="hidden") are filtered out at this surface
 * (Cycle 5 contract — direct-link only). Disabled / pre-sale / sales-
 * ended tickets render greyed (handled inside QuantityRow).
 *
 * Per Cycle 8 spec §4.4.
 */

// orch-strict-grep-allow safearea-on-fullscreen-routes — design-intent full-bleed checkout header: insets.bottom IS applied (line 230 + 283) for home-indicator clearance; the top status-bar overlap with back arrow / "Get tickets" header / "1 OF 3" pill is the intended banner-style buyer aesthetic. Per ORCH-0859 [Tr2 Minimum Viable Trip] REWORK 5b operator design ruling 2026-05-17 (QA report §1) + pixel verification on iPhone 17 Pro Max sim (screenshot 18-CHECKOUT-INDEX.png).

import {
  dayLimitedLine,
  perDateLine,
  quantityPerDate,
  ticketCoversAnyDate,
} from "../../../src/components/checkout/byDateQuantities";
import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";

import { radius as radiusTokens, space } from "../../../src/constants/designSystem";
import { checkoutStyles, color } from "../../../src/components/checkout/checkoutTheme";
import {
  decodeCartSeed,
  eventPublicPath,
} from "../../../src/constants/publicUrls";
import { decodeAddOnPicks } from "@mingla/offering-rendering/publicAddOnPicksWire";
import { seedLineAddOns } from "@mingla/offering-rendering/publicAddOnPicks";
import {
  extrasCartDates,
  extrasLineDates,
  extrasParentCount,
} from "@mingla/offering-rendering/ticketExtrasCart";
import type { LiveEvent } from "../../../src/store/liveEventStore";
import type { TicketStub } from "../../../src/store/draftEventStore";
import { usePublicEventById } from "../../../src/hooks/usePublicEvents";
// #4928 S2 — Finish booking: a reminder's link reopens the saved cart and details. The service
// loads only when a link is opened, so an ordinary cart step carries none of it.
import type { UnfinishedResumeAnswer } from "../../../src/services/unfinishedCheckoutService";
const loadUnfinishedCheckoutService = () =>
  import("../../../src/services/unfinishedCheckoutService");
import { useTicketLinkUnlock } from "../../../src/hooks/useTicketLinkUnlock";
// issue #3314 — the organiser's "Hide remaining count" rule, and the query cache
// the public event page filled with the social-proof payload that carries it.
import { QueryClientContext } from "@tanstack/react-query";
import { resolveHideRemainingCount } from "@mingla/offering-rendering/remainingCountVisibility";
// issue #2160 / #2161 — occurrences ride the event payload; there is no
// occurrence query here any more.
import type { PublicEventOccurrence } from "../../../src/services/publicEventOccurrencesService";
import { formatCurrency } from "../../../src/utils/currency";
import {
  quoteTotalA11yLabel,
  quoteTotalText,
  useQuoteFailureNoticeWanted,
  useSteadyQuote,
} from "../../../src/components/checkout/useSteadyQuote";
// issue #4934 — STATIC on purpose: the notice is what an offline buyer sees,
// so it can never depend on fetching a chunk (a lazy chunk failed offline).
import QuoteFailureNotice from "../../../src/components/checkout/QuoteFailureNotice";
import {
  formatChosenDaysLabel,
  resolveChosenDaysLine,
} from "../../../src/utils/eventDateDisplay";
import { withZoneName } from "../../../src/utils/offeringZoneClock";
// ORCH-1162 Bug 3 — brand-accent for the checkout CTA, matching the public page.
import {
  resolveCheckoutBrandAccent,
  resolveCheckoutBrandAccentGradient,
} from "../../../src/utils/checkoutBrandAccent";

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
import { CheckoutCoverFallback } from "../../../src/components/checkout/CheckoutCoverFallback";
import { QuantityRow } from "../../../src/components/checkout/QuantityRow";
import {
  extrasOfferableOnTicket,
  FREE_PARENT_REFUSAL,
  freeParentAddOnsNote,
  withoutPaidAddOnsOnFreeLines,
} from "../../../src/components/checkout/freeParentAddOnsNote";
import { parsePublicTicketExtras } from "@mingla/offering-rendering/ticketExtrasCart";
import {
  extrasRefusalCopy,
  extrasRefusalIn,
} from "@mingla/offering-rendering/ticketExtrasRefusal";
// ORCH-0850 [End-not-start parity systemic]: route the past gate through the
// canonical helper. Pre-0850 local `computeIsPast` used `new Date(event.date)
// + 24h < Date.now()` which fired at 8pm EDT on the start day for any
// US-Eastern event — blocking ticket purchases on still-live events (S0).
import { resolveEventCheckoutLifecycleGate } from "../../../src/utils/eventLifecycle";
import { eventAcquisitionNoticeCopy } from "@mingla/offering-rendering";
// META-ORCH-1187 LEG 2 — buyer-web funnel capture (web-only; native no-op).
import { captureWeb, gaEvent } from "../../../src/analytics/webAnalytics";
import {
  CheckoutColumns,
  CheckoutOrderSummary,
  useCheckoutWideLayout,
} from "../../../src/components/checkout/CheckoutOrderSummary";

// #4518 — loaded on intent (a tap on "Join waitlist"), not at boot: the
// sheet was in the eager shared chunk of every Host web page.
const JoinWaitlistSheet = React.lazy(() =>
  import("../../../src/components/waitlist/JoinWaitlistSheet").then((module) => ({
    default: module.JoinWaitlistSheet,
  })),
);
const CheckoutDiscountCodeField = React.lazy(() =>
  import("../../../src/components/checkout/DiscountCodeField").then(
    (module) => ({ default: module.CheckoutDiscountCodeField }),
  ),
);
// #3281 — the add-on picker loads on use, only for a ticket that carries
// add-ons: one chunk shared with the trip and experience carts, never in the
// boot payload.
const CartTicketExtras = React.lazy(() =>
  import("../../../src/components/addOns/addOnsUi").then(
    (module) => ({ default: module.CartTicketExtras }),
  ),
);
const ticketHasAddOns = (buyerExtras: unknown): boolean =>
  Array.isArray(buyerExtras) && buyerExtras.length > 0;

const sortByDisplayOrder = (a: TicketStub, b: TicketStub): number =>
  a.displayOrder - b.displayOrder;

// Cycle 12 I-30 — door-only tiers excluded from online checkout. SUBTRACT
// before adding pattern: this filter MUST stay in place forever; door-only
// tiers exist for J-D3 (operator door sale flow) only.
const isVisibleForBuyer = (t: TicketStub): boolean =>
  t.visibility !== "hidden" && t.availableAt !== "door";

const ticketSalesEnded = (ticket: TicketStub): boolean => {
  if (ticket.saleEndAt === null) return false;
  const end = new Date(ticket.saleEndAt).getTime();
  return Number.isFinite(end) && end <= Date.now();
};

// issue #2160 — stable empty reference so a checkout with no occurrences never
// produces a new array identity per render.
const EMPTY_OCCURRENCES: readonly PublicEventOccurrence[] = [];

export default function CheckoutTicketsScreen(): React.ReactElement {
  const insets = useSafeAreaInsets();
  // issue #4420 audit — the sticky bar's real height pads the scroll.
  const [barHeight, setBarHeight] = useState(0);
  // #4304 — wide desktop: tickets left, a static order summary right.
  const wide = useCheckoutWideLayout();
  const router = useRouter();
  const params = useLocalSearchParams<{
    eventId: string;
    seed?: string;
    // issue #2135 [multi-date public day picker] — the occurrence the guest
    // chose on the public page. Absent on every single-date checkout.
    eventDateId?: string;
    // issue #2160 — the DAY SET, comma-joined. The legacy single param above is
    // still read and treated as a one-element set: links minted between the
    // #2135 and #2160 deploys are live in the wild.
    eventDateIds?: string;
    ticketLink?: string;
    // issue #3281 — add-ons picked on the public page (`ticketId:addOnId:qty,…`).
    addOns?: string;
    // #4928 S2 — a reminder's Finish booking link, and the host's code it carries.
    resume?: string;
    code?: string;
  }>();
  const eventId = typeof params.eventId === "string" ? params.eventId : null;
  // #4928 S2 — read once; the token then leaves the address bar so it is not kept in history or
  // passed on by copy and paste. `?code=` is read only together with it.
  const [resumeToken] = useState<string | null>(() =>
    typeof params.resume === "string" && params.resume.length > 0 ? params.resume : null,
  );
  const [resumeCode] = useState<string | null>(() =>
    resumeToken !== null && typeof params.code === "string" ? params.code : null,
  );
  const ticketLinkToken =
    typeof params.ticketLink === "string" && params.ticketLink.length > 0
      ? params.ticketLink
      : null;
  // issue #2135 — mirrors the checkout-experience index's seed-from-route-param
  // contract exactly. null → cart.eventDateId stays null → the downstream
  // ticket-checkout-create request is byte-identical to today.
  const seedEventDateId =
    typeof params.eventDateId === "string" && params.eventDateId.length > 0
      ? params.eventDateId
      : Array.isArray(params.eventDateId) &&
          typeof params.eventDateId[0] === "string" &&
          params.eventDateId[0].length > 0
        ? params.eventDateId[0]
        : null;
  // issue #2160 — the chosen day SET, with the #2135 single param as the
  // documented legacy fallback (SC-14). Memoised so the seeding effect below
  // does not re-run on every render with a fresh array identity.
  const seedEventDateIdsRaw =
    typeof params.eventDateIds === "string"
      ? params.eventDateIds
      : Array.isArray(params.eventDateIds)
        ? (params.eventDateIds[0] ?? "")
        : "";
  const seedEventDateIds = useMemo<readonly string[]>(() => {
    const fromSet = seedEventDateIdsRaw
      .split(",")
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
    if (fromSet.length > 0) return fromSet;
    return seedEventDateId !== null ? [seedEventDateId] : [];
  }, [seedEventDateIdsRaw, seedEventDateId]);
  // ORCH-1167 [event-page-canonical] — the inline-ticket-box selection carried
  // from the public event page (`seed=id:qty,id:qty`). Seeds the cart ONCE on mount
  // so this cart step (i) lands PRE-POPULATED + editable (replaces the empty
  // tier-PICKER). Decode is null-safe (empty seed → empty map → unchanged path).
  const seedParam =
    typeof params.seed === "string"
      ? params.seed
      : Array.isArray(params.seed)
        ? params.seed[0]
        : undefined;

  // issue #3281 — the add-ons picked under each ticket on the public page.
  // Seeded onto the same lines as `seed`, each fitted to what that line can
  // carry here; the buyer can still change them below.
  const addOnSeedParam =
    typeof params.addOns === "string"
      ? params.addOns
      : Array.isArray(params.addOns)
        ? params.addOns[0]
        : undefined;

  const addOnSeed = useMemo(
    () => decodeAddOnPicks(addOnSeedParam),
    [addOnSeedParam],
  );
  const publicEventQuery = usePublicEventById(eventId);
  const ticketLink = useTicketLinkUnlock(ticketLinkToken, eventId);
  const event = publicEventQuery.data?.event ?? null;
  const brand = publicEventQuery.data?.brand ?? null;
  // issue #3314 — the bundle behind this step does not carry the organiser's
  // settings. The event page a guest arrives from has already read the
  // social-proof payload that does, under `socialProofKeys.summary(eventId)`
  // (= ["socialProof", eventId]); read that cache entry rather than issue a
  // second request. A deep link straight here has no entry: fail-closed, no
  // "N left" caption. `useContext` tolerates a missing provider, like the
  // Recent writer does.
  const queryClient = useContext(QueryClientContext);
  const cachedSocialProof =
    eventId === null
      ? undefined
      : queryClient?.getQueryData<{ hideRemainingCount: boolean } | null>([
          "socialProof",
          eventId,
        ]);
  // Follow-up (migration 20270704003314): the bundle behind this step now carries
  // the setting itself, public or unlisted, so a deep link straight here can show
  // an allowed count without the event page's cache. The cached social proof is
  // the fallback for a payload from before the migration.
  const hideRemainingCount = resolveHideRemainingCount({
    organiserSetting: event?.hideRemainingCount === true ? true : null,
    bundleSetting: publicEventQuery.data?.hideRemainingCount ?? null,
    socialProof: cachedSocialProof,
  });
  // ORCH-1162 Bug 3 — the CTA brand accent (same source/derivation as the public
  // page button: brand theme_color + event theme_color_override). undefined while
  // loading → Button keeps the default Mingla orange (no flash of wrong color).
  const ctaAccent =
    event !== null
      ? (resolveCheckoutBrandAccent({
          brandTheme: brand?.theme ?? null,
          eventThemeOverrides: event.themeOverrides ?? null,
        }) ?? undefined)
      : undefined;
  // issue #1023 — the CTA wears the theme gradient (D-6 reversed).
  const ctaAccentGradient =
    event !== null
      ? resolveCheckoutBrandAccentGradient({
          brandTheme: brand?.theme ?? null,
          eventThemeOverrides: event.themeOverrides ?? null,
        })
      : null;

  const {
    lines,
    quote,
    quoteStatus,
    quoteErrorCode,
    eventDateIds,
    setLineQuantity,
    setEventDateId,
    setEventDateIds,
    setBuyer,
    setDiscountCode,
  } = useCart();
  const totals = useCartQuoteTotals();
  // issue #4934 — the last good total stays on screen while a refresh runs.
  const heldQuote = useSteadyQuote(quote, quoteStatus);
  const quoteNoticeWanted = useQuoteFailureNoticeWanted();
  // issue #3281 — a quote refused over an extra says which choice to change.
  const extrasRefusal =
    quoteStatus === "error"
      ? extrasRefusalCopy(extrasRefusalIn(quoteErrorCode))
      : null;
  // issue #3281 W-8 — the server refuses a paid add-on on a free ticket while
  // the free-parent switch is off. After that answer, stop offering paid add-ons
  // on free tickets and take the paid ones off the cart, so the buyer is never
  // left on "Couldn't get your price".
  const [paidOnFreeRefused, setPaidOnFreeRefused] = useState(false);
  const refusalToken = quoteStatus === "error" ? extrasRefusalIn(quoteErrorCode) : null;
  const eventTickets = event?.tickets;
  useEffect(() => {
    if (refusalToken !== FREE_PARENT_REFUSAL) return;
    setPaidOnFreeRefused(true);
    const byTicket = new Map(
      (eventTickets ?? []).map((ticket) => [ticket.id, parsePublicTicketExtras(ticket.buyerExtras)]),
    );
    const next = withoutPaidAddOnsOnFreeLines(lines, byTicket);
    if (next === null) return;
    for (const line of next) setLineQuantity(line);
  }, [refusalToken, eventTickets, lines, setLineQuantity]);
  const offerable = <T extends { buyerExtras?: unknown; isFree: boolean }>(ticket: T): T => ({
    ...ticket,
    buyerExtras: extrasOfferableOnTicket(ticket.buyerExtras, ticket.isFree, paidOnFreeRefused),
  });
  // issue #3281 S4 — a free ticket with paid add-ons: say what is being paid for.
  const freeParentNote =
    quoteStatus === "ready"
      ? freeParentAddOnsNote(lines, quote?.extrasTotalCents)
      : null;
  const [waitlistTicketId, setWaitlistTicketId] = useState<string | null>(null);
  // #4928 S2 — the sold-out hand-off from a Finish booking link: name and email carried over.
  const [resumeWaitlist, setResumeWaitlist] = useState<{
    ticketId: string;
    name: string;
    email: string;
    notice: string;
  } | null>(null);
  const waitlistSheetOpened = useRef(false);
  if (waitlistTicketId !== null) waitlistSheetOpened.current = true;
  // #3281 / #4204 — this choice belongs only to the deferred ticket-selection
  // route. Keeping it out of the root CartProvider prevents host-only UI state
  // from inflating every Business web boot. Cart lines remain the cross-step
  // authority: a byDate map means uneven quantities; no map means uniform.
  const [sameTicketsForEveryDate, setSameTicketsForEveryDate] = useState(
    () => lines.every((line) => line.byDate === undefined),
  );

  const handleSameTicketsForEveryDate = useCallback(
    (on: boolean): void => {
      setSameTicketsForEveryDate(on);
      for (const line of lines) {
        // issue #3281 — an unlocked private ticket is not among the public
        // tickets; its dates come with the link.
        const validIds = (
          publicEventQuery.data?.event?.tickets.find(
            (ticket) => ticket.id === line.ticketTypeId,
          ) ??
          (ticketLink.ticket?.id === line.ticketTypeId ? ticketLink.ticket : undefined)
        )?.validOccurrenceIds;
        const perDate = quantityPerDate(line);
        setLineQuantity({
          ticketTypeId: line.ticketTypeId,
          ticketName: line.ticketName,
          unitPrice: line.unitPrice,
          unitPriceGbp: line.unitPriceGbp,
          unitPriceAllIn: line.unitPriceAllIn,
          currency: line.currency,
          isFree: line.isFree,
          paymentPlanChoice: line.paymentPlanChoice,
          ...(on
            ? dayLimitedLine(
                validIds,
                perDate,
                eventDateIds,
                publicEventQuery.data?.multiDatePricingMode !== "all_days",
              )
            : perDateLine(validIds, perDate, eventDateIds)),
        });
      }
    },
    [eventDateIds, lines, publicEventQuery.data, setLineQuantity, ticketLink.ticket],
  );

  // issue #2135 — seed the chosen occurrence into the cart (the SAME pattern the
  // experience cart uses). From here the existing chain owns it:
  // CartContext.eventDateId → createTicketCheckout({ eventDateId }) →
  // orders.event_date_id (#1188). No new plumbing was added.
  useEffect(() => {
    setEventDateId(seedEventDateId);
  }, [seedEventDateId, setEventDateId]);

  // issue #2160 — seed the chosen day SET. From here the existing chain owns
  // it: CartContext.eventDateIds -> createTicketCheckout({ eventDateIds }) ->
  // ticket_checkout_session_event_dates -> ticket_event_dates.
  useEffect(() => {
    setEventDateIds(seedEventDateIds);
  }, [seedEventDateIds, setEventDateIds]);

  // issue #2135 — resolve the chosen occurrence so step 1 of 3 shows the day the
  // guest actually picked instead of repeating the master date. `enabled` is
  // false whenever no occurrence was chosen, so a single-date checkout issues
  // ZERO extra network and renders the unchanged master date line.
  // issue #2160 / #2161 — the occurrences ride the event payload now (same
  // reader that served the event), so this step issues NO extra query at all
  // and an UNLISTED event's day label resolves exactly like a public one's.
  const occurrences = publicEventQuery.data?.occurrences ?? EMPTY_OCCURRENCES;
  const chosenOccurrences = useMemo(
    () =>
      occurrences
        .filter((o) => seedEventDateIds.includes(o.id))
        .slice()
        .sort((a, b) => a.startAt.localeCompare(b.startAt)),
    [occurrences, seedEventDateIds],
  );
  // issue #2160 — the mini-card subtitle names the day(s) the guest actually
  // chose. One day -> today's single label; two -> "Sat 22 Aug + Sun 23 Aug";
  // three or more -> "3 days · Sat 22 Aug – Mon 24 Aug".
  //
  // issue #2338 — that wording used to be a PRIVATE useMemo right here, which
  // is why the confirmation screen two steps later could not reuse it and
  // printed "Date TBD" over a guest's own two-day order. It now lives in
  // `eventDateDisplay.ts`, the I-14 single owner of event date display, and
  // BOTH steps call `resolveChosenDaysLine`. The string this renders is
  // unchanged; only its address moved.
  //
  // The fallback also stopped being `formatDraftDateLine(event)` alone: on a
  // multi-date event reached WITHOUT a chosen day (a bare `/checkout/{id}`
  // link) that returned "Date TBD" on this step too, because the public reader
  // strips the organiser's draft `multiDates`. It now falls through to the
  // event's REAL first day — the same line the public page shows — and only
  // reaches "Date TBD" when the event genuinely has no readable date.
  const dayLine =
    event !== null
      ? withZoneName(
          resolveChosenDaysLine(event, occurrences, seedEventDateIds),
          event.timezone,
        )
      : "";
  // issue #2160 §7(c) — say the multiplier in words BEFORE the total. The
  // floating bar must never be the first place the guest learns the price
  // doubled.
  const pricingMode = publicEventQuery.data?.multiDatePricingMode ?? "per_day";
  const dayCount = chosenOccurrences.length;
  const cartHasPaidLine = lines.some((l) => (l.unitPriceAllIn ?? 0) > 0);
  const multiDayNote = useMemo<string | null>(() => {
    if (dayCount < 2) return null;
    if (cartHasPaidLine) {
      return pricingMode === "all_days"
        ? `You're attending ${dayCount} days. One price covers all of them.`
        : `You're attending ${dayCount} days. Tickets are priced per day.`;
    }
    return pricingMode === "all_days"
      ? `You're attending ${dayCount} days. You'll get 1 pass that works on all of them.`
      : `You're attending ${dayCount} days. You'll get ${dayCount} passes, one per day.`;
  }, [dayCount, cartHasPaidLine, pricingMode]);

  // #4928 S2 — Finish booking. The server answers with the saved ticket ids, quantities, dates,
  // details and the host's code; prices and seats come from today's event and the cart's quote.
  const [resumeAnswer, setResumeAnswer] = useState<UnfinishedResumeAnswer | "loading" | null>(
    () => (resumeToken === null ? null : "loading"),
  );
  const [resumeApplied, setResumeApplied] = useState<boolean>(resumeToken === null);
  const resumeService = useRef<Awaited<ReturnType<typeof loadUnfinishedCheckoutService>> | null>(
    null,
  );
  // The token leaves the address bar through the router: expo-router keeps its own copy of the
  // params and writes it back to the URL on its next update, so history.replaceState alone is
  // undone (tester verdict 7788562772, P2-1). Run on arrival and again on every resume outcome.
  const stripResumeParams = useCallback((): void => {
    router.setParams({ resume: undefined, code: undefined } as never);
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
  }, [router]);
  useEffect(() => {
    if (resumeToken === null) return;
    // #4928 S3 (carried P4): on arrival only the router strips the token. A history.replaceState
    // here ran before the router's own update and was undone by it, so the address flipped
    // token -> clean -> token -> clean. The outcome below strips both ways, after it settles.
    router.setParams({ resume: undefined, code: undefined } as never);
    let cancelled = false;
    loadUnfinishedCheckoutService()
      .then((service) => {
        resumeService.current = service;
        // A malformed token never reaches the server: it reads as expired.
        return service.resumeUnfinished(resumeToken);
      })
      .then((answer) => {
        if (!cancelled) setResumeAnswer(answer);
      })
      .catch(() => {
        // A failed lookup opens the normal checkout, exactly like an expired link.
        if (!cancelled) setResumeAnswer({ kind: "expired" });
      });
    return () => {
      cancelled = true;
    };
    // Read once per arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resumeToken]);
  useEffect(() => {
    if (resumeApplied || resumeAnswer === null || resumeAnswer === "loading") return;
    if (publicEventQuery.isLoading || publicEventQuery.isFetching) return;
    const ev = publicEventQuery.data?.event ?? null;
    const service = resumeService.current;
    // Every outcome (restored, sold out, expired, tampered, another event's link) leaves no token.
    stripResumeParams();
    if (ev === null || eventId === null || service === null) {
      setResumeApplied(true);
      return;
    }
    const gate = resolveEventCheckoutLifecycleGate(
      ev,
      publicEventQuery.data?.terminalSource ?? { kind: "occurrences", value: null },
    );
    const plan = service.planResumeRestore({
      answer: resumeAnswer,
      routeEventId: eventId,
      tickets: ev.tickets,
      occurrenceIds: (publicEventQuery.data?.occurrences ?? []).map((o) => o.id),
      salesOpen: gate.kind === "current",
      codeParam: resumeCode,
    });
    setResumeApplied(true);
    if (plan.kind === "waitlist") {
      setResumeWaitlist({
        ticketId: plan.ticketId,
        name: plan.name,
        email: plan.email,
        notice: service.resumeSoldOutCopy(ev.name.trim().length > 0 ? ev.name : "This event"),
      });
      return;
    }
    if (plan.kind !== "restore") return;
    setEventDateIds(plan.eventDateIds);
    setEventDateId(plan.eventDateId);
    for (const line of plan.lines) {
      const ticket = ev.tickets.find((t) => t.id === line.ticketTypeId);
      if (ticket === undefined) continue;
      setLineQuantity({
        ticketTypeId: ticket.id,
        ticketName: ticket.name,
        unitPrice: ticket.priceGbp ?? 0,
        unitPriceAllIn: ticket.priceAllInGbp ?? ticket.priceGbp ?? 0,
        currency: ticket.currency ?? ev.currency ?? "GBP",
        isFree: ticket.isFree,
        quantity: line.quantity,
      });
    }
    setBuyer(plan.buyer);
    if (plan.discountCode !== null) setDiscountCode(plan.discountCode);
    service.rememberResumeWelcome(eventId, plan.firstName, plan.trimmed);
    router.replace(`/checkout/${eventId}/buyer` as never);
  }, [
    eventId,
    publicEventQuery.data,
    publicEventQuery.isFetching,
    publicEventQuery.isLoading,
    resumeAnswer,
    resumeApplied,
    resumeCode,
    router,
    setBuyer,
    setDiscountCode,
    setEventDateId,
    setEventDateIds,
    setLineQuantity,
    stripResumeParams,
  ]);

  // META-ORCH-1187 LEG 2 — fire `web_checkout_started` once the buyer lands on
  // the cart and the event resolves (begin of the web purchase funnel). PostHog
  // + GA4 `begin_checkout` for the Ads link. Web-only (no-op on native).
  const checkoutStartedRef = useRef<boolean>(false);
  useEffect(() => {
    if (checkoutStartedRef.current) return;
    if (eventId === null) return;
    checkoutStartedRef.current = true;
    captureWeb("web_checkout_started", {
      event_id: eventId,
      offering_type: "event",
    });
    gaEvent("begin_checkout", { event_id: eventId });
  }, [eventId]);

  // ORCH-1167 [event-page-canonical] — seed the cart from the inline-box selection
  // carried in the `seed` param, ONCE, after the event (and its tickets) resolve.
  // Quantities remain fully editable here (the QuantityRows below own them). The
  // all-in (priceAllInGbp) is seeded as the headline-Total basis (WYSIWYP), exactly
  // like the QuantityRow onChange path — never fabricated.
  const seededRef = useRef<boolean>(false);
  useEffect(() => {
    if (seededRef.current) return;
    const ev = publicEventQuery.data?.event ?? null;
    if (ev === null) return;
    const seedMap = decodeCartSeed(seedParam);
    seededRef.current = true; // mark even on empty seed so re-renders don't re-seed.
    if (Object.keys(seedMap).length === 0) return;
    const seedTickets =
      ticketLinkToken === null
        ? ev.tickets
        : ticketLink.ticket === null
          ? []
          : [ticketLink.ticket];
    if (ticketLinkToken !== null && ticketLink.loading) return;
    for (const ticket of seedTickets) {
      const qty = seedMap[ticket.id];
      if (qty === undefined || qty <= 0) continue;
      if (ticket.availableAt === "door") continue;
      // issue #3281 — a ticket that no longer covers the chosen dates has no row.
      if (!ticketCoversAnyDate(ticket.validOccurrenceIds, seedEventDateIds)) continue;
      const seededLine = dayLimitedLine(
        ticket.validOccurrenceIds,
        qty,
        seedEventDateIds,
        publicEventQuery.data?.multiDatePricingMode !== "all_days",
      );
      const seededAddOns = seedLineAddOns(
        addOnSeed[ticket.id],
        offerable(ticket).buyerExtras,
        extrasParentCount(seededLine),
        extrasLineDates(
          seededLine,
          ticket.validOccurrenceIds,
          extrasCartDates(
            seedEventDateIds,
            publicEventQuery.data?.occurrences ?? [],
            publicEventQuery.data?.allDaysPass === true,
          ),
        ),
      );
      setLineQuantity({
        ticketTypeId: ticket.id,
        ticketName: ticket.name,
        unitPrice: ticket.priceGbp ?? 0,
        unitPriceAllIn: ticket.priceAllInGbp ?? ticket.priceGbp ?? 0,
        currency: ticket.currency ?? ev.currency ?? "GBP",
        isFree: ticket.isFree,
        ...seededLine,
        ...(seededAddOns !== undefined ? { addOns: seededAddOns } : {}),
      });
    }
  }, [
    addOnSeed,
    offerable,
    publicEventQuery.data,
    seedEventDateIds,
    seedParam,
    setLineQuantity,
    ticketLink.loading,
    ticketLink.ticket,
    ticketLinkToken,
  ]);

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

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    if (event !== null) {
      router.replace(
        eventPublicPath({
          brandSlug: event.brandSlug,
          eventSlug: event.eventSlug,
        }) as never,
      );
      return;
    }
    router.replace("/(tabs)/home" as never);
  }, [router, event]);

  const handleContinue = useCallback((): void => {
    if (eventId === null || totals.isEmpty) return;
    const tokenParam =
      ticketLinkToken === null
        ? ""
        : `?ticketLink=${encodeURIComponent(ticketLinkToken)}`;
    router.push(`/checkout/${eventId}/buyer${tokenParam}` as never);
  }, [router, eventId, ticketLinkToken, totals.isEmpty]);

  // #4518 — fetch the designed notice once the page is idle (best effort).
  useEffect(preloadBuyerConnectionNotice, []);

  // #4518 — one notice when the offering could not load: Try again re-reads
  // (and stays on screen while it does), Back stays as the quiet second
  // action. Checked before the loading branch so a retry shows "Trying
  // again…" instead of swapping to the loading text.
  if (publicEventQuery.isError) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={3}
          title="Get tickets"
          onBack={handleBack}
        />
        <BuyerConnectionNotice
          variant={isConnectionFailure(publicEventQuery.error) ? "connection" : "server"}
          onRetry={() => publicEventQuery.refetch()}
          onBack={handleBack}
          testID="checkout-event-connection-notice"
        />
      </View>
    );
  }

  // ----- Event-not-found / past / cancelled empty state -----
  if (
    publicEventQuery.isLoading ||
    publicEventQuery.isFetching ||
    ticketLink.loading ||
    !resumeApplied
  ) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={3}
          title="Get tickets"
          onBack={handleBack}
        />
        <View style={styles.emptyWrap}>
          <Text style={styles.emptyTitle}>Loading tickets...</Text>
        </View>
      </View>
    );
  }

  if (event === null) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={3}
          title="Get tickets"
          onBack={handleBack}
        />
        <View style={styles.emptyWrap}>
          <EmptyState
            illustration="ticket"
            title="Event not found"
            description="This link may be expired or moved."
            cta={{ label: "Back", onPress: handleBack }}
          />
        </View>
      </View>
    );
  }

  // issue #3281 — says which days a listed ticket covers in the cart too.
  const withDayScope = (ticket: TicketStub): TicketStub & { dayScopeLabel: string | null } => ({
    ...ticket,
    dayScopeLabel:
      ticket.validOccurrenceIds == null ||
      occurrences.every((o) => ticket.validOccurrenceIds?.includes(o.id))
        ? null
        : formatChosenDaysLabel(
            occurrences,
            ticket.validOccurrenceIds,
            event?.timezone,
          ),
  });

  const visibleTickets =
    ticketLinkToken === null
      ? event.tickets.filter(isVisibleForBuyer).slice().sort(sortByDisplayOrder)
      : ticketLink.ticket === null
        ? []
        : [ticketLink.ticket];
  // #4420 — an empty cart totals zero in the event's own currency (the cart
  // has no currency until a ticket is in it). A lone dash read as a bar.
  const emptyTotalCurrency =
    visibleTickets.find((ticket) => typeof ticket.currency === "string" && ticket.currency.length > 0)
      ?.currency ??
    (typeof event.currency === "string" && event.currency.length > 0 ? event.currency : null);
  const emptyTotalLabel =
    emptyTotalCurrency === null ? "—" : formatCurrency(0, emptyTotalCurrency);

  const checkoutLifecycle = resolveEventCheckoutLifecycleGate(
    event,
    publicEventQuery.data?.terminalSource ?? {
      kind: "occurrences",
      value: null,
    },
  );
  const unavailableCopy =
    checkoutLifecycle.kind === "unavailable"
      ? eventAcquisitionNoticeCopy(
          checkoutLifecycle.acquisitionState,
          "event",
          brand?.displayName ?? "Mingla",
        )
      : null;
  const allSoldOut =
    visibleTickets.length > 0 &&
    visibleTickets.every((t) => !t.isUnlimited && (t.capacity ?? 0) <= 0);
  const hasWaitlistSoldOut = visibleTickets.some(
    (t) => !t.isUnlimited && (t.capacity ?? 0) <= 0 && t.waitlistEnabled,
  );
  const allUnavailable =
    visibleTickets.length > 0 &&
    visibleTickets.every(
      (t) =>
        t.visibility === "disabled" ||
        ticketSalesEnded(t) ||
        (!t.isUnlimited && (t.capacity ?? 0) <= 0),
    );
  const waitlistTicket =
    visibleTickets.find((ticket) => ticket.id === waitlistTicketId) ?? null;
  const resumeWaitlistTicket =
    resumeWaitlist === null
      ? null
      : (visibleTickets.find((ticket) => ticket.id === resumeWaitlist.ticketId) ?? null);

  if (checkoutLifecycle.kind === "unavailable" && unavailableCopy !== null) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={3}
          title="Get tickets"
          onBack={handleBack}
        />
        <View style={styles.emptyWrap}>
          <EmptyState
            illustration="ticket"
            title={unavailableCopy.heading}
            description={unavailableCopy.body}
            cta={{ label: "Back to event", onPress: handleBack }}
          />
        </View>
      </View>
    );
  }

  if (
    checkoutLifecycle.kind === "closed" ||
    visibleTickets.length === 0 ||
    (allSoldOut && !hasWaitlistSoldOut) ||
    (allUnavailable && !hasWaitlistSoldOut)
  ) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          stepIndex={0}
          totalSteps={3}
          title="Get tickets"
          onBack={handleBack}
        />
        <View style={styles.emptyWrap}>
          <EmptyState
            illustration="ticket"
            title={
              checkoutLifecycle.kind === "closed" || allUnavailable
                ? "This event isn't taking new tickets"
                : "Sold out"
            }
            description={
              checkoutLifecycle.kind === "closed" || allUnavailable
                ? "Sales are closed for this event."
                : "All tickets for this event are gone."
            }
            cta={{ label: "Back to event", onPress: handleBack }}
          />
        </View>
      </View>
    );
  }

  const continueLabel = totals.isFree ? "Reserve free ticket" : "Continue";
  const saleNameByLineRef = Object.fromEntries(
    visibleTickets.map((ticket) => [ticket.id, ticket.saleName ?? "sale"]),
  );

  return (
    <View style={styles.host}>
      <CheckoutHeader
        stepIndex={0}
        totalSteps={3}
        title="Get tickets"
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
          {/* Event mini-card: cover hue band + name + date line */}
          {/* #4420 — on desktop the ticket stub carries this. */}
          <View style={[styles.miniCard, wide ? styles.hiddenOnWide : null]}>
            {/* #4420 — no cover: the host's colour, as on the public page. */}
            {typeof event.coverMediaUrl === "string" && event.coverMediaUrl.trim().length > 0 ? (
              <EventCoverMedia
                hue={event.coverHue}
                mediaUrl={event.coverMediaUrl}
                mediaType={event.coverMediaType}
                radius={0}
                label=""
                style={styles.miniCover}
              />
            ) : (
              <CheckoutCoverFallback style={styles.miniCover} />
            )}
            <Text style={styles.miniTitle} numberOfLines={2}>
              {event.name.trim().length > 0 ? event.name : "Untitled event"}
            </Text>
            {/* issue #2135 — when the guest picked a day on the public page, step 1
                of 3 names THAT day instead of repeating the master date.
                issue #2338 — and when they did NOT pick one, this now names the
                event's REAL first day rather than "Date TBD": the public reader
                strips the organiser's draft days, so the old fallback was blind on
                exactly the events that have more than one. Still never a
                fabricated day — an event with no readable date says "Date TBD". */}
            <Text
              testID="issue-2338-cart-date-line"
              style={styles.miniSubtitle}
              numberOfLines={1}
            >
              {brand?.displayName ?? "Mingla"}
              {" · "}
              {dayLine}
            </Text>
          </View>

          {resumeWaitlistTicket !== null ? (
            <View style={styles.resumeSoldOut} testID="issue-4928-resume-sold-out">
              <Text style={styles.resumeSoldOutText} accessibilityLiveRegion="polite">
                {resumeWaitlist?.notice}
              </Text>
              <Button
                label="Join the waitlist"
                onPress={() => setWaitlistTicketId(resumeWaitlistTicket.id)}
                variant="secondary"
                size="md"
                fullWidth
              />
            </View>
          ) : null}

          <Text style={styles.sectionLabel}>Select your tickets</Text>

          {eventDateIds.length >= 2 ? (
            <View
              style={styles.sameTicketsRow}
              testID="issue-3281-same-tickets-switch"
            >
              <Text style={styles.sameTicketsLabel}>
                Same tickets for every date
              </Text>
              <Switch
                value={sameTicketsForEveryDate}
                onValueChange={handleSameTicketsForEveryDate}
                accessibilityLabel="Same tickets for every date"
              />
            </View>
          ) : null}

          {eventDateIds.length >= 2 && !sameTicketsForEveryDate
            ? eventDateIds.map((dateId) => {
                const occ = occurrences.find((o) => o.id === dateId);
                const dateLabel =
                  occ != null
                    ? new Date(occ.startAt).toLocaleDateString(undefined, {
                        weekday: "short",
                        month: "short",
                        day: "numeric",
                      })
                    : "This date";
                return (
                  <View key={dateId} style={styles.perDateBlock}>
                    <Text style={styles.perDateHeading}>{dateLabel}</Text>
                    {visibleTickets
                      .filter((ticket) =>
                        ticketCoversAnyDate(ticket.validOccurrenceIds, [dateId]),
                      )
                      .map((ticket) => {
                      const line = lines.find((l) => l.ticketTypeId === ticket.id);
                      const qty = line?.byDate?.[dateId] ?? 0;
                      const maxHint =
                        ticket.maxPurchaseQty != null && ticket.maxPurchaseQty > 0
                          ? `Up to ${ticket.maxPurchaseQty} per date`
                          : null;
                      return (
                        <View key={`${dateId}-${ticket.id}`}>
                          {maxHint != null ? (
                            <Text style={styles.perDateHint}>{maxHint}</Text>
                          ) : null}
                          <QuantityRow
                            ticket={withDayScope(ticket)}
                            quantity={qty}
                            hideRemainingCount={hideRemainingCount}
                            onJoinWaitlist={setWaitlistTicketId}
                            onQuantityChange={(next): void => {
                              const nextByDate = {
                                ...(line?.byDate ?? {}),
                                [dateId]: next,
                              };
                              if (next <= 0) delete nextByDate[dateId];
                              const sum = Object.values(nextByDate).reduce(
                                (a, b) => a + (Number(b) || 0),
                                0,
                              );
                              setLineQuantity({
                                ticketTypeId: ticket.id,
                                ticketName: ticket.name,
                                unitPrice: ticket.priceGbp ?? 0,
                                unitPriceAllIn:
                                  ticket.priceAllInGbp ?? ticket.priceGbp ?? 0,
                                currency:
                                  ticket.currency ?? event.currency ?? "GBP",
                                isFree: ticket.isFree,
                                quantity: sum,
                                byDate: nextByDate,
                              });
                            }}
                          />
                        </View>
                      );
                    })}
                  </View>
                );
              })
            : visibleTickets
                .filter((ticket) =>
                  ticketCoversAnyDate(ticket.validOccurrenceIds, eventDateIds),
                )
                .map((ticket) => {
                const line = lines.find((l) => l.ticketTypeId === ticket.id);
                const qty = line === undefined ? 0 : quantityPerDate(line);
                const maxHint =
                  eventDateIds.length >= 2 &&
                  ticket.maxPurchaseQty != null &&
                  ticket.maxPurchaseQty > 0
                    ? `Up to ${ticket.maxPurchaseQty} per date`
                    : null;
                return (
                  <View key={ticket.id}>
                    {maxHint != null ? (
                      <Text style={styles.perDateHint}>{maxHint}</Text>
                    ) : null}
                    <QuantityRow
                      ticket={withDayScope(ticket)}
                      quantity={qty}
                      hideRemainingCount={hideRemainingCount}
                      onJoinWaitlist={setWaitlistTicketId}
                      onQuantityChange={(next): void =>
                        setLineQuantity({
                          ticketTypeId: ticket.id,
                          ticketName: ticket.name,
                          unitPrice: ticket.priceGbp ?? 0,
                          // ORCH-1147 — seed the server fee-grossed all-in
                          // (priceAllInGbp, from pg_public_event_tier_allin) as the
                          // headline-Total basis; fall back to base when the tier has
                          // no all-in (free / RPC miss — never fabricate).
                          unitPriceAllIn:
                            ticket.priceAllInGbp ?? ticket.priceGbp ?? 0,
                          currency: ticket.currency ?? event.currency ?? "GBP",
                          isFree: ticket.isFree,
                          ...dayLimitedLine(
                            ticket.validOccurrenceIds,
                            next,
                            eventDateIds,
                            pricingMode === "per_day",
                          ),
                        })
                      }
                    />
                    {ticketHasAddOns(offerable(ticket).buyerExtras) ? (
                      <React.Suspense fallback={null}>
                        <CartTicketExtras
                          ticket={offerable(ticket)}
                          line={line}
                          eventDateIds={eventDateIds}
                          occurrences={occurrences}
                          allDaysPass={publicEventQuery.data?.allDaysPass === true}
                          currency={ticket.currency ?? event.currency ?? "GBP"}
                        />
                      </React.Suspense>
                    ) : null}
                  </View>
                );
              })}
          {/* issue #3281 — per-date carts pick extras once per ticket, after the dates. */}
          {eventDateIds.length >= 2 && !sameTicketsForEveryDate
            ? visibleTickets.map((ticket) =>
                ticketHasAddOns(offerable(ticket).buyerExtras) ? (
                  <React.Suspense key={`extras-${ticket.id}`} fallback={null}>
                    <CartTicketExtras
                      ticket={offerable(ticket)}
                      line={lines.find((l) => l.ticketTypeId === ticket.id)}
                      eventDateIds={eventDateIds}
                      occurrences={occurrences}
                      allDaysPass={publicEventQuery.data?.allDaysPass === true}
                      currency={ticket.currency ?? event.currency ?? "GBP"}
                    />
                  </React.Suspense>
                ) : null,
              )
            : null}
          {freeParentNote !== null ? (
            <Text
              style={styles.freeParentNote}
              testID="issue-3281-free-parent-note"
              accessibilityLiveRegion="polite"
            >
              {freeParentNote}
            </Text>
          ) : null}
          {extrasRefusal !== null ? (
            <Text
              style={styles.extrasRefusal}
              testID="issue-3281-extras-refusal"
              accessibilityLiveRegion="polite"
            >
              {extrasRefusal}
            </Text>
          ) : null}
        </ScrollView>

        {/* Sticky bottom bar (narrow) / order summary (wide) — #4304 */}
        <CheckoutOrderSummary
          wide={wide}
          bottomInset={insets.bottom}
          onBarHeight={setBarHeight}
          // #4420 §4.1 — the desktop ticket stub carries the offering.
          stub={{ title: event.name.trim().length > 0 ? event.name : "Untitled event", eyebrow: dayLine.length > 0 ? dayLine : null, coverUrl: event.coverMediaUrl ?? null }}
        >
          <React.Suspense fallback={null}>
            <CheckoutDiscountCodeField
              collapsible={!wide}
              surface="web_event"
              disabled={totals.isEmpty}
              saleNameByLineRef={saleNameByLineRef}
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
            <QuoteFailureNotice />
          ) : null}
          <View style={styles.subtotalRow}>
            <Text style={styles.subtotalLabel}>Total</Text>
            <Text
              style={styles.subtotalValue}
              accessibilityLabel={
                totals.isEmpty ? undefined : quoteTotalA11yLabel(quoteStatus, heldQuote)
              }
            >
              {/* #4420 — an empty cart totals zero in the event's currency
                  (a lone dash read as a bar). */}
              {totals.isEmpty
                ? emptyTotalLabel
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
            accentColor={ctaAccent}
            accentGradient={ctaAccentGradient}
            size="lg"
            fullWidth
            disabled={totals.isEmpty || quoteStatus !== "ready"}
            accessibilityLabel={
              totals.isEmpty
                ? "Add tickets above"
                : quoteStatus === "error"
                  ? "Price check failed"
                  : quoteStatus !== "ready"
                  ? "Waiting for your latest total"
                  : totals.isFree
                    ? "Reserve free ticket"
                    : `Continue to buyer details, total ${headlineAllIn}`
            }
          />
        </CheckoutOrderSummary>
      </CheckoutColumns>

      {/* Mounted from the first open on, so its close animation still runs. */}
      {waitlistTicket !== null || waitlistSheetOpened.current ? (
        <React.Suspense fallback={null}>
          <JoinWaitlistSheet
            visible={waitlistTicket !== null}
            eventId={event.id}
            ticket={waitlistTicket}
            onClose={() => setWaitlistTicketId(null)}
            currency={event.currency ?? null}
            {...(resumeWaitlist !== null && waitlistTicket?.id === resumeWaitlist.ticketId
              ? { initialName: resumeWaitlist.name, initialEmail: resumeWaitlist.email }
              : {})}
          />
        </React.Suspense>
      ) : null}
    </View>
  );
}

const styles = checkoutStyles(() => StyleSheet.create({
  hiddenOnWide: { display: "none" },
  // #4928 S2 — "Back, but it's gone" (design §1): the warning wash, then the waitlist action.
  resumeSoldOut: {
    backgroundColor: color.warningTint,
    borderColor: color.warningLine,
    borderWidth: 1,
    borderRadius: radiusTokens.md,
    paddingHorizontal: space[3],
    paddingVertical: space[3],
    marginBottom: space[6],
    gap: space[3],
  },
  resumeSoldOutText: {
    color: color.warningText,
    fontSize: 13,
    lineHeight: 18,
  },
  extrasRefusal: {
    color: color.danger,
    fontSize: 14,
    marginTop: space[2],
  },
  freeParentNote: {
    color: color.text2,
    fontSize: 14,
    marginTop: space[2],
  },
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
  sectionLabel: {
    fontSize: 11,
    fontWeight: "600",
    color: color.text3,
    letterSpacing: 1.4,
    marginBottom: space[2],
  },
  sameTicketsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: space[4],
    paddingVertical: space[1],
  },
  sameTicketsLabel: {
    flex: 1,
    paddingRight: space[4],
    fontSize: 14,
    fontWeight: "600",
    color: color.text1,
  },
  perDateBlock: {
    marginBottom: space[4],
  },
  perDateHeading: {
    fontSize: 14,
    fontWeight: "700",
    color: color.text1,
    marginBottom: space[1],
  },
  perDateHint: {
    fontSize: 12,
    color: color.text3,
    marginBottom: 4,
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
