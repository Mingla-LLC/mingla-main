/**
 * J-C3 — Payment screen.
 *
 * Route: /checkout/{eventId}/payment
 *
 * ORCH-0839-B (2026-05-14): mingla-business pivoted from native Stripe
 * PaymentSheet to hosted Stripe Checkout via expo-web-browser. Do NOT
 * re-add @stripe/stripe-react-native imports here — the iOS 26 + newArch
 * bridgeless TurboModule hang documented in
 * Mingla_Artifacts/reports/INVESTIGATION_ORCH-0833-0834-RESCOPED_STRIPE_CONFIG_AND_ALL_FILTER_NO_TM.md
 * §D-1 still exists in the SDK. CI gate
 * .github/scripts/strict-grep/orch-0839-b-mingla-business-no-native-stripe.mjs
 * forbids re-introduction.
 *
 * Both web and mobile (iOS + Android) buyers now redirect to a PROVIDER-hosted
 * payment page. Web uses window.location.assign; mobile uses
 * expo-web-browser.openAuthSessionAsync, intercepting the
 * mingla-business://checkout/return custom-scheme redirect.
 *
 * issue #2188 (2026-08-17): the web branch is NOT Stripe-only. A Nigerian
 * (Paystack) brand's create returns `requires_paystack_redirect` +
 * `authorizationUrl`; a Stripe brand returns `requires_web_redirect` +
 * `hostedCheckoutUrl`. This screen must NOT branch on which — it asks
 * `ticketCheckoutProviderHandoff` where to send the guest and follows the
 * answer. It previously hard-required Stripe's shape, threw away a live
 * Paystack hand-off, and left the guest re-tapping Pay into the server's
 * (correct) duplicate-checkout 409. Do not reintroduce a provider check here.
 *
 * Free orders never reach this screen.
 *
 * ORCH-0852 (2026-05-17): native PaymentSheet success path is now FIRE-AND-
 * FORGET. Mirrors consumer's pattern at app-mobile/src/components/expanded
 * Card/ExpandedBusinessEventSheet.tsx:264-286. After PaymentSheet returns
 * `succeeded`, the buyer is no longer blocked on synchronous polling for
 * order finalization. Instead we: (a) call `confirmTicketCheckout` with a
 * 3-second client-side timeout — server verifies the Stripe PI directly
 * and idempotently invokes biz_ticket_checkout_finalize so the order is
 * guaranteed to exist; (b) show a success toast; (c) router.replace to
 * the event public page. If the sync confirm errors or times out client-
 * side, the user is STILL navigated — the webhook backup creates the
 * order asynchronously and the buyer's tickets list refetch / Realtime
 * subscription picks it up. There is no stranded post-payment dead-end
 * screen any more. Per SPEC_ORCH-0852_BUYER_WEB_CONFIRMATION_BROKEN.md §M0.
 *
 * Per Cycle 8 spec §4.6 + ORCH-0839-B SPEC §2.6.
 */

// orch-strict-grep-allow safearea-on-fullscreen-routes — design-intent full-bleed checkout header: insets.bottom IS applied (line 483 + 543) for home-indicator clearance; the top status-bar overlap with back arrow / payment-step header / "3 OF 3" pill is the intended banner-style buyer aesthetic (matches /checkout/{id} + /checkout/{id}/buyer pattern). Per ORCH-0859 [Tr2 Minimum Viable Trip] REWORK 5b operator design ruling 2026-05-17 (QA report §1).

import React, {
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";

import { space } from "../../../src/constants/designSystem";
import { checkoutStyles, color, materials } from "../../../src/components/checkout/checkoutTheme";
import { usePublicEventById } from "../../../src/hooks/usePublicEvents";
// ORCH-1162 Bug 3 — brand-accent for the checkout Pay CTA, matching the public page.
import {
  resolveCheckoutBrandAccent,
  resolveCheckoutBrandAccentGradient,
} from "../../../src/utils/checkoutBrandAccent";
import { isRequiredPhoneValid } from "../../../src/utils/phone";
import { eventPublicPath } from "../../../src/constants/publicUrls";
import {
  confirmTicketCheckout,
  createTicketCheckout,
  getTicketCheckoutStatus,
  paidCheckoutErrorMessage,
  PAID_CHECKOUT_FAILED_MESSAGE,
  PAID_CHECKOUT_NO_HANDOFF_MESSAGE,
  ticketCheckoutProviderHandoff,
} from "../../../src/services/ticketCheckoutService";
import { QueryClientContext } from "@tanstack/react-query";
import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";
import type { TicketCheckoutProviderHandoff } from "../../../src/services/ticketCheckoutService";
import { queueContractOptInFields } from "../../../src/services/queueDeviceToken";
import { mixpanelService } from "../../../src/services/mixpanelService";
// ORCH-1192 — native `checkout_started` (mirrors web web_checkout_started),
// fired before purchase_completed. No-op on web / when key absent / opted out.
import { postHogService } from "../../../src/services/postHogService";
// ORCH-0849 (2026-05-15): native PaymentSheet flow replaces the
// ORCH-0839-B WebBrowser.openAuthSessionAsync hosted-checkout pivot.
// Parity with consumer (app-mobile/src/payments/nativeCheckoutFlow.ts).
// Per SPEC_ORCH-0849 §3.4.5 + invariant I-PROPOSED-STRIPE-PAYMENTSHEET-PARITY.
import type { NativeCheckoutExecutor } from "../../../src/payments/NativeCheckoutPaymentBoundary";

import {
  quoteTotalText,
  QUOTE_NOTICE_ROOM,
  useQuoteFailureNoticeWanted,
  useSteadyQuote,
} from "../../../src/components/checkout/useSteadyQuote";
// issue #4934 — STATIC on purpose: the notice is what an offline buyer sees,
// so it can never depend on fetching a chunk (a lazy chunk failed offline).
import QuoteFailureNotice from "../../../src/components/checkout/QuoteFailureNotice";
import { Button } from "../../../src/components/ui/Button";
import { GlassCard } from "../../../src/components/ui/GlassCard";
import { Toast } from "../../../src/components/ui/Toast";

import {
  useCart,
  useCartQuoteTotals,
} from "../../../src/components/checkout/CartContext";
import {
  readCheckoutResumePayload,
  writeCheckoutResumePayload,
} from "../../../src/components/checkout/checkoutPersistence";
import { CheckoutOfferingStrip } from "../../../src/components/checkout/CheckoutOfferingStrip";
import { useCheckoutWideLayout } from "../../../src/components/checkout/CheckoutOrderSummary";
import { resolveChosenDaysLine } from "../../../src/utils/eventDateDisplay";
import { withZoneName } from "../../../src/utils/offeringZoneClock";
import { CheckoutHeader, CheckoutStatusBanner } from "../../../src/components/checkout/CheckoutHeader";
// #3645 — only the tiny decoder is eager; the sentence is its own chunk,
// loaded when a basket is actually under the provider's floor (#3493).
import { decodeProviderMinimum } from "@mingla/offering-rendering/ticketProviderMinimumDecode";
import { BUYER_CONNECTION_COPY } from "../../../src/components/buyer/buyerConnectionCopy";
import { isConnectionFailure } from "../../../src/services/connectionFailure";

// ORCH-0849 (2026-05-15): CHECKOUT_RETURN_URL_SCHEME removed — native
// PaymentSheet handles return-URL internally via the StripeNativeProvider's
// urlScheme prop (scoped to this payment route wrapper). Web path
// retains full-page redirect via window.location.assign; no return-URL
// interception needed on web because Stripe's success_url/cancel_url
// navigate the browser directly.

const formatQuoteMoney = (minor: number, currency: string): string => {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: currency || "USD",
    }).format(minor / 100);
  } catch {
    return `${currency} ${(minor / 100).toFixed(2)}`.trim();
  }
};

const NativeCheckoutPaymentBoundary = React.lazy(
  () => import("../../../src/payments/NativeCheckoutPaymentBoundary"),
);
const TicketCheckoutReviewPanel = React.lazy(() =>
  import("../../../src/components/checkout/TicketQuoteSummary").then(
    (module) => ({ default: module.TicketCheckoutReviewPanel }),
  ),
);
const TicketQuoteSummary = React.lazy(() =>
  import("../../../src/components/checkout/TicketQuoteSummary").then(
    (module) => ({ default: module.TicketQuoteSummary }),
  ),
);
const TicketProviderMinimumNotice = React.lazy(() =>
  import("../../../src/components/checkout/TicketProviderMinimumNotice").then(
    (module) => ({ default: module.TicketProviderMinimumNotice }),
  ),
);

// issue #3281 — kept here, not in a shared module, so it stays out of the
// eager chunk; the tickets step says which extra changed.
const EXTRAS_CHANGED_MESSAGE =
  "One of your add-ons changed. Go back to your tickets to update it.";

// issue #3281 — checkout states whose provider page can still take payment.
const RESUMABLE_SESSION_STATUSES = new Set([
  "awaiting_web_redirect",
  "requires_payment",
  "processing_payment",
]);

// #4514 wave 5 — the refusals that reopen the Questions step. Only these: a
// server failure of the check or the stash (brand_form_check_failed /
// brand_form_stash_failed) is the normal retryable error and never opens a step
// the buyer cannot finish. Inline in each route on purpose: a shared module
// would land in the eager bundle (the #4514 bundle budget).
const FORM_REFUSAL = /^(form_answers_required|form_answers_invalid|form_changed)$/;
const formRefusalOf = (code: unknown): string | null =>
  typeof code === "string" && FORM_REFUSAL.test(code) ? code : null;
const BRAND_FORM_SERVER_FAILURE = /^brand_form_(check|stash)_failed$/;

export default function CheckoutPaymentScreen(): React.ReactElement {
  return (
    <Suspense fallback={null}>
      <NativeCheckoutPaymentBoundary>
        {(nativeCheckout) => (
          <CheckoutPaymentScreenContent nativeCheckout={nativeCheckout} />
        )}
      </NativeCheckoutPaymentBoundary>
    </Suspense>
  );
}

interface CheckoutPaymentScreenContentProps {
  nativeCheckout: NativeCheckoutExecutor;
}

function CheckoutPaymentScreenContent({
  nativeCheckout,
}: CheckoutPaymentScreenContentProps): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{
    eventId: string;
    ticketLink?: string;
  }>();
  const eventId = typeof params.eventId === "string" ? params.eventId : null;
  const ticketLinkToken =
    typeof params.ticketLink === "string" && params.ticketLink.length > 0
      ? params.ticketLink
      : null;

  const publicEventQuery = usePublicEventById(eventId);
  const stripWide = useCheckoutWideLayout();
  const event = publicEventQuery.data?.event ?? null;
  const brand = publicEventQuery.data?.brand ?? null;
  // ORCH-1162 Bug 3 — CTA brand accent (matches the public page Pay button).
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
  // issue #2135 [multi-date public day picker] — `eventDateId` is the occurrence
  // the guest chose on the public page, seeded into the cart by the cart step.
  // null on every single-date checkout, which keeps the request byte-identical.
  const {
    lines,
    buyer,
    discountCode,
    quote,
    quoteStatus,
    quoteErrorCode,
    checkoutReview,
    setQuoteState,
    setCheckoutReview,
    setLineQuantity,
    setBuyer,
    setEventDateId,
    setEventDateIds,
    eventDateId,
    eventDateIds,
    checkoutAttemptIdFor,
    resetCheckoutAttempt,
    unfinishedKey,
  } = useCart();
  const totals = useCartQuoteTotals();
  // #3645 — the quote held NOW is under the provider's minimum: the sentence
  // shows and Pay stays off. Read from the cart's current quote, which is null
  // while a refresh is in flight or failed, so a stale floor never sticks.
  const belowProviderMinimum =
    decodeProviderMinimum(quote?.providerMinimum) !== undefined;
  // #4514 wave 5 — a page with a Questions step has four steps; the buyer's
  // answers (or null when skipped) are set only by that step.
  const formStepProps =
    buyer.brandForm !== undefined
      ? ({ stepIndex: 3, totalSteps: 4, stepNames: ["Tickets", "Details", "Questions", "Payment"] } as const)
      : ({ stepIndex: 2, totalSteps: 3 } as const);

  // ORCH-0789/0790 REWORK: on web, the buyer may be returning from a
  // Stripe Checkout cancel. Cart context is in-memory and was wiped by
  // the full-page reload. Restore lines + buyer from sessionStorage
  // BEFORE the defensive bounce evaluates, so the buyer doesn't lose
  // their selections after a Stripe-side cancel.
  const [restoreChecked, setRestoreChecked] = useState<boolean>(
    Platform.OS !== "web",
  );

  const [processing, setProcessing] = useState<boolean>(false);
  const [checkoutSessionId, setCheckoutSessionId] = useState<string | null>(
    null,
  );
  // ORCH-0852: shown briefly after PaymentSheet success, before navigation.
  // Mirrors consumer's "Ticket secured!" toast in
  // app-mobile/src/components/expandedCard/ExpandedBusinessEventSheet.tsx.
  const [successToast, setSuccessToast] = useState<boolean>(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);

  // ----- issue #2188 [paid-checkout-redirect]: one create per checkout -----
  //
  // The provider page this cart was already sent to. Held in a ref (not state)
  // because nothing renders from it and it must be readable synchronously by
  // the very next Pay tap.
  //
  // Keyed by a fingerprint of what is actually being bought, so it can only
  // ever be replayed for the SAME cart. Change the tickets, the buyer or the
  // chosen day and the fingerprint moves, the held URL stops matching, and a
  // fresh create runs — which is correct, because that is a different purchase
  // with a different server-side idempotency key.
  const providerHandoffRef = useRef<{
    fingerprint: string;
    handoff: TicketCheckoutProviderHandoff;
  } | null>(null);
  // issue #3281 — re-quotes after an expired handoff is forgotten. Tolerates a
  // missing provider, like the cart step's cache read.
  const queryClient = useContext(QueryClientContext);
  // issue #3281 — the handoff restored after a provider cancel, if any.
  const [resumedHandoff, setResumedHandoff] = useState<{
    fingerprint: string;
    totalCents: number;
    currency: string;
  } | null>(null);
  const cartFingerprint = JSON.stringify({
    eventId,
    ticketLinkToken,
    eventDateId,
    // issue #2160 — THE MULTI-DAY SET BELONGS HERE TOO.
    //
    // #2188's comment above already promises "change ... the chosen day and the
    // fingerprint moves". That was true while `eventDateId` was the only way to
    // carry a day. On a #2160 multi-date cart it is NULL — the days ride
    // `eventDateIds` — so without this line a guest who picked Saturday, tapped
    // Pay, went back, switched to Sunday and tapped Pay again would keep the
    // SAME fingerprint (same lines, same buyer, eventDateId null both times) and
    // be replayed the SATURDAY provider URL. They would pay for the day they did
    // not choose.
    //
    // Neither change is wrong alone; the gap only exists where they meet.
    eventDateIds: [...eventDateIds],
    email: buyer.email.trim().toLowerCase(),
    phone: buyer.phone.trim(),
    // issue #3281 — a change of dates or extras is a different cart.
    lines: lines.map((l) => [
      l.ticketTypeId,
      l.quantity,
      l.byDate ?? null,
      l.addOns ?? null,
    ]),
  });
  // issue #3281 — back from a provider cancel with the cart unchanged, the
  // page re-followed is the one priced at the accepted total. A fresh quote
  // at a different total means the price moved: that cart starts again.
  const resumable =
    resumedHandoff !== null &&
    resumedHandoff.fingerprint === cartFingerprint &&
    (quote === null || quote.buyerTotalCents === resumedHandoff.totalCents);

  /**
   * Full-page navigation to the provider. Returns false ONLY where
   * `location.assign` genuinely does not exist (sandbox / test), so the caller
   * can tell "the guest is on their way" from "the guest is still here".
   */
  const assignLocation = useCallback((url: string): boolean => {
    const w = globalThis as unknown as {
      location?: { assign?: (u: string) => void };
    };
    if (typeof w.location?.assign !== "function") return false;
    w.location.assign(url);
    return true;
  }, []);

  // ----- ORCH-0789/0790 REWORK: web sessionStorage restore -----
  // Runs once on mount (web only). If cart context is empty but we have
  // a resume payload in sessionStorage for this eventId, restore lines
  // + buyer so the defensive bounce below sees the populated cart on
  // its next evaluation. Storage entry is NOT cleared here — only the
  // confirm screen clears on confirmed success (so a buyer who cancels
  // on Stripe can retry without rebuilding the cart).
  useEffect(() => {
    if (Platform.OS !== "web") return;
    if (eventId === null) return;
    if (restoreChecked) return;
    const storage = (globalThis as unknown as { sessionStorage?: Storage })
      .sessionStorage;
    const payload = readCheckoutResumePayload(storage, eventId);
    if (payload !== null && lines.length === 0) {
      for (const l of payload.lines) {
        setLineQuantity({
          ticketTypeId: l.ticketTypeId,
          ticketName: l.ticketName,
          unitPrice: l.unitPrice,
          unitPriceGbp: l.unitPriceGbp,
          currency: l.currency,
          isFree: l.isFree,
          quantity: l.quantity,
          // issue #3281 — a retry pays for the same dates and extras.
          byDate: l.byDate,
        });
        // issue #3281 — then its extras, which only an existing line takes.
        if (Array.isArray(l.addOns)) {
          setLineQuantity({ ...l, addOns: l.addOns });
        }
      }
      setBuyer(payload.buyer);
      // issue #3281 — and the dates they were for, or a per-date cart can't quote.
      if (payload.eventDateIds !== undefined && payload.eventDateIds.length > 0) {
        setEventDateIds(payload.eventDateIds);
      }
      if (typeof payload.eventDateId === "string") {
        setEventDateId(payload.eventDateId);
      }
      // issue #3281 — the page this cart was already handed. Pay re-follows it
      // while the cart is unchanged, so the first checkout's hold stays theirs.
      // Only an https page is ever followed back out of storage.
      const stored = payload.providerHandoff as
        | Record<string, unknown>
        | undefined;
      if (
        stored !== undefined &&
        stored !== null &&
        typeof stored.fingerprint === "string" &&
        typeof stored.redirectUrl === "string" &&
        stored.redirectUrl.startsWith("https://") &&
        Number.isInteger(stored.totalCents) &&
        typeof stored.currency === "string" &&
        payload.providerHandoff !== undefined
      ) {
        providerHandoffRef.current = {
          fingerprint: payload.providerHandoff.fingerprint,
          handoff: {
            checkoutSessionId: payload.checkoutSessionId,
            buyerStatusToken: payload.buyerStatusToken,
            redirectUrl: payload.providerHandoff.redirectUrl,
          },
        };
        setResumedHandoff(payload.providerHandoff);
      }
    }
    setRestoreChecked(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per mount;
    // intentional that we don't re-restore if cart changes after.
  }, [eventId]);

  // ----- Defensive guards ------------------------------------------
  // Free orders never reach this screen (J-C2 skips to /confirm).
  // Cart empty → bounce to J-C1. Buyer details invalid → bounce to /buyer.
  // Gated on restoreChecked so the web Stripe-cancel-return path has a
  // chance to restore cart context before this bounces.
  useEffect(() => {
    if (eventId === null) return;
    if (!restoreChecked) return;
    if (lines.length === 0) {
      router.replace(`/checkout/${eventId}` as never);
      return;
    }
    if (totals.isFree) {
      router.replace(`/checkout/${eventId}/buyer` as never);
      return;
    }
    if (
      buyer.name.trim().length < 2 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyer.email.trim()) ||
      !isRequiredPhoneValid(buyer.phone)
    ) {
      router.replace(`/checkout/${eventId}/buyer` as never);
      return;
    }
  }, [
    eventId,
    lines.length,
    totals.isFree,
    buyer.name,
    buyer.email,
    buyer.phone,
    restoreChecked,
    router,
  ]);

  // #1841 [keyboard-guard-blind-spots] — the keyboard listener, the
  // `keyboardHeight` state and the padding/bottom-bar compensation that read it
  // were DELETED, not migrated. No focusable input exists anywhere in this
  // route's module closure (verified by transitive closure over the orch-0892
  // scan domain, re-run after this edit); card entry is the native Stripe
  // PaymentSheet, which is a separate window. The keyboard cannot appear here,
  // so there is nothing to compensate. Do not re-add keyboard plumbing without
  // first adding a field — and if you add a field, migrate the container to
  // src/wrappers/SmartScrollView instead of reinstating a listener.
  const scrollViewRef = useRef<ScrollView | null>(null);

  // ----- Handlers -------------------------------------------------
  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else if (eventId !== null) {
      router.replace(`/checkout/${eventId}/buyer` as never);
    }
  }, [router, eventId]);

  const handlePay = useCallback(
    async (acceptedQuote?: TicketQuote): Promise<void> => {
      if (processing) return;
      if (eventId === null) return;
      // #3645 — never start a NEW checkout the provider cannot charge, even
      // from a review accept (its revised quote shows the sentence on this
      // page). A restored, still-resumable handoff is an existing checkout:
      // it re-follows its own page below and is never blocked here.
      if (
        !(acceptedQuote === undefined && resumable &&
          providerHandoffRef.current !== null) &&
        decodeProviderMinimum((acceptedQuote ?? quote)?.providerMinimum) !==
          undefined
      )
        return;
      // issue #3281 — an unchanged cart back from a provider cancel re-follows
      // its page; it needs no fresh quote, which would count its own hold. The
      // checkout must still be open: a paid one goes to confirmation, and an
      // expired or failed one is forgotten so this tap creates a new checkout.
      const resumedPage = providerHandoffRef.current;
      if (acceptedQuote === undefined && resumable && resumedPage !== null) {
        let replay = true;
        try {
          setProcessing(true);
          const status = await getTicketCheckoutStatus(
            resumedPage.handoff.checkoutSessionId,
            resumedPage.handoff.buyerStatusToken,
          );
          if (status.order !== null || status.status === "paid_completed") {
            router.replace(`/checkout/${eventId}/confirm` as never);
            return;
          }
          replay = RESUMABLE_SESSION_STATUSES.has(status.status);
        } catch {
          // No answer: the provider page itself says whether it can still pay.
        }
        if (replay) {
          if (assignLocation(resumedPage.handoff.redirectUrl)) return;
          setProcessing(false);
          setPaymentError(PAID_CHECKOUT_NO_HANDOFF_MESSAGE);
          return;
        }
        setProcessing(false);
        providerHandoffRef.current = null;
        setResumedHandoff(null);
        const storage = (globalThis as unknown as { sessionStorage?: Storage })
          .sessionStorage;
        const saved = readCheckoutResumePayload(storage, eventId);
        if (saved !== null) {
          const { providerHandoff: _expired, ...rest } = saved;
          writeCheckoutResumePayload(storage, eventId, rest);
        }
        // A fresh quote now prices this cart; Pay starts a new checkout. The
        // last quote may have failed against that checkout's own hold, and no
        // quote input changed, so ask again.
        void queryClient?.invalidateQueries({
          queryKey: ["ticket-checkout-quote"],
        });
        return;
      }
      // The price moved since that page was handed: it is the old price, so it
      // is forgotten and this cart starts a new checkout below.
      if (acceptedQuote === undefined && resumedHandoff !== null && !resumable) {
        if (providerHandoffRef.current?.fingerprint === cartFingerprint) {
          providerHandoffRef.current = null;
        }
        setResumedHandoff(null);
      }
      const activeQuote = acceptedQuote ?? quote;
      if (
        activeQuote === null ||
        (acceptedQuote === undefined && quoteStatus !== "ready")
      )
        return;
      // ORCH-1192 — fire `checkout_started` ONCE per attempt, at the top of
      // handlePay (the `processing` early-return above guards re-render/double-tap
      // double-fire), BEFORE either the web hosted-redirect or the native
      // PaymentSheet opens and BEFORE the purchase_completed success capture on
      // /confirm. Free orders never reach this screen (J-C2 → /confirm), so this
      // is paid-only; value reflects the server-computed all-in preview when
      // available. capture() no-ops on web (native postHogService is a web no-op)
      // and when opted out / key absent.
      postHogService.capture("checkout_started", {
        event_id: eventId,
        offering_type: "event",
        value: activeQuote.buyerTotalCents / 100,
        currency: activeQuote.currency,
        surface: "business_app",
      });
      // ORCH-1130 Fix #2 — no "Calculate tax" gate. Pay is available immediately
      // with the server-computed all-in (incl. tax, venue-sourced). The buyer
      // never types an address.

      // ORCH-0849: two distinct code paths, retained from ORCH-0839-B for web
      // (Platform.OS === "web"; mingla-business has a web build for the
      // public buyer route) but pivoted on native (iOS + Android) from
      // hosted Stripe Checkout to native PaymentSheet, parity with consumer.
      //
      //   - web: createTicketCheckout({surface:"web"}) → requires_web_redirect
      //     → window.location.assign(hostedCheckoutUrl). Full-page redirect.
      //     Web has no native Stripe SDK; PaymentSheet doesn't render in a
      //     browser. Hosted Checkout remains the right surface there.
      //
      //   - native (iOS + Android): useNativeCheckoutFlow() → invokes
      //     ticket-checkout-create with surface:"native" → requires_payment →
      //     initStripe per-PI + initPaymentSheet + presentPaymentSheet. Same
      //     pattern as consumer (app-mobile/src/payments/nativeCheckoutFlow.ts).
      //     ORCH-0844 fixes (initStripe per-PI with stripeAccountId, Customer
      //     + ephemeralKey, withTimeout removal) are inherited verbatim.

      if (Platform.OS === "web") {
        // ---------- WEB PATH ----------
        const surface: "web" = "web";
        try {
          setProcessing(true);
          setPaymentError(null);
          mixpanelService.track("ticket_checkout_pay_started", {
            surface,
            eventId,
          });
          // issue #2188 — ONE create per checkout, structurally.
          //
          // If this cart has already been handed a provider page, follow THAT
          // instead of asking the server for a second checkout. The server
          // refuses a duplicate create with 409 and it is right to: a second
          // create for a cart with a live provider attempt is never what the
          // guest wants. Re-following the URL we were already given is.
          const held = providerHandoffRef.current;
          if (held !== null && held.fingerprint === cartFingerprint) {
            if (assignLocation(held.handoff.redirectUrl)) return;
            setProcessing(false);
            setPaymentError(PAID_CHECKOUT_NO_HANDOFF_MESSAGE);
            return;
          }
          // #2879 / #2947 slice 3 — web only, single-tier. Multi-tier quiet path;
          // native must not opt in (SPEC Q3).
          const distinctTiers = new Set(lines.map((l) => l.ticketTypeId));
          const queueOptIn =
            (surface === "web" || surface === "mobile-web") &&
            distinctTiers.size === 1 &&
            ticketLinkToken === null
              ? queueContractOptInFields(lines[0]?.ticketTypeId, {
                  enabled: true,
                })
              : {};
          const checkout = await createTicketCheckout({
            eventId,
            brandId: event?.brandId ?? brand?.id,
            ...(ticketLinkToken !== null ? { ticketLinkToken } : {}),
            buyer,
            lines,
            discountCode,
            quoteDigest: activeQuote.quoteDigest,
            quoteListDigest: activeQuote.quoteListDigest,
            surface,
            checkoutContractVersion: 2,
            checkoutAttemptId: checkoutAttemptIdFor({
              eventId,
              surface,
              ticketLinkToken,
            }),
            // issue #2135 — forward the chosen occurrence ONLY when present. The
            // service already omits the field for an empty value, so a single-date
            // request is byte-identical; `orders.event_date_id` (#1188) persists it.
            ...(eventDateId !== null ? { eventDateId } : {}),
            // issue #2160 — forward the chosen day SET. Empty => byte-identical
            // request. The server derives the payout anchor and applies the
            // event's pricing mode; the client never nominates either.
            ...(eventDateIds.length > 0 ? { eventDateIds } : {}),
            // #4928 — links this session to the buyer's unfinished checkout. A private ticket
            // link never saves, so it never links either.
            ...(ticketLinkToken === null ? { unfinishedKey } : {}),
            ...queueOptIn,
          });
          if (checkout.kind === "queued") {
            const storage = (
              globalThis as unknown as { sessionStorage?: Storage }
            ).sessionStorage;
            writeCheckoutResumePayload(storage, eventId, {
              checkoutSessionId: checkout.checkoutSessionId,
              buyerStatusToken: checkout.buyerStatusToken,
              lines,
              buyer,
              ...(eventDateIds.length > 0
                ? { eventDateIds: [...eventDateIds] }
                : {}),
            });
            router.replace(
              `/checkout/${eventId}/queue?ahead=${checkout.aheadOfYou}&wait=${checkout.estimatedWaitSeconds}&gettingOne=${checkout.gettingOne ? "1" : "0"}` as never,
            );
            return;
          }
          if (checkout.kind === "waitlist_offered") {
            router.replace(
              `/checkout/${eventId}/waitlist?position=${checkout.positionInWaitlist}` as never,
            );
            return;
          }
          // issue #2188 — provider-neutral. Stripe brands answer with
          // `hostedCheckoutUrl`, Paystack (NGN) brands with `authorizationUrl`;
          // the resolver owns that distinction so this screen never re-learns it.
          // A null answer means there is genuinely nowhere to send the guest —
          // surface it, never retry (a retry is the duplicate create that the
          // server correctly 409s).
          const handoff = ticketCheckoutProviderHandoff(checkout);
          if (handoff === null) {
            throw new Error(PAID_CHECKOUT_NO_HANDOFF_MESSAGE);
          }
          setCheckoutSessionId(handoff.checkoutSessionId);
          // Remember it BEFORE navigating: if the redirect cannot run, the next
          // Pay tap re-follows this URL rather than creating a second checkout.
          providerHandoffRef.current = {
            fingerprint: cartFingerprint,
            handoff,
          };

          // sessionStorage persist BEFORE redirect so a provider-side cancel
          // returns the buyer to a populated /payment screen and a success
          // returns to /confirm with the order summary intact.
          const storage = (
            globalThis as unknown as { sessionStorage?: Storage }
          ).sessionStorage;
          writeCheckoutResumePayload(storage, eventId, {
            checkoutSessionId: handoff.checkoutSessionId,
            buyerStatusToken: handoff.buyerStatusToken,
            lines,
            buyer,
            // issue #2338 — carry the chosen day SET across the provider
            // redirect. The reload that brings the guest back to /confirm wipes
            // the cart, and without this the order summary on the PAID web leg
            // has no days to name even though the order has two.
            ...(eventDateIds.length > 0
              ? { eventDateIds: [...eventDateIds] }
              : {}),
            eventDateId,
            // issue #3281 — a cancel return re-follows this page (see restore).
            providerHandoff: {
              fingerprint: cartFingerprint,
              redirectUrl: handoff.redirectUrl,
              totalCents: activeQuote.buyerTotalCents,
              currency: activeQuote.currency,
            },
          });
          if (assignLocation(handoff.redirectUrl)) return;
          // Sandbox / test environments where location.assign is unavailable.
          setProcessing(false);
          setPaymentError(PAID_CHECKOUT_NO_HANDOFF_MESSAGE);
        } catch (error) {
          setProcessing(false);
          const review =
            await import("../../../src/services/ticketCheckoutReview").then(
              (module) =>
                module.ticketCheckoutReviewFromError(
                  error,
                  activeQuote.buyerTotalCents,
                ),
            );
          if (review !== null) {
            setCheckoutReview(review);
            setPaymentError(null);
            return;
          }
          // #4514 wave 5 — the server wants the page's questions answered (the
          // form changed after Details): back to the Questions step, nothing charged.
          // The real refusal code travels, so the step explains the right thing;
          // a private ticket link is kept. A server failure of the check or the
          // stash is NOT a form refusal: it is the normal retryable error below.
          const formCode = formRefusalOf((error as { code?: string } | null)?.code);
          if (formCode !== null) {
            router.replace(
              `/checkout/${eventId}/buyer?questions=${formCode}${
                ticketLinkToken === null ? "" : `&ticketLink=${encodeURIComponent(ticketLinkToken)}`
              }` as never,
            );
            return;
          }
          // issue #2188 — NEVER render the raw thrown string. supabase-js reports
          // every handled refusal as "Edge Function returned a non-2xx status
          // code"; the mapper is total and turns each bounded case into a
          // sentence that also says whether money moved.
          // issue #3281 — an extra changed after the quote; the tickets step
          // names which one.
          const message = /^extras?_/.test(
            (error as { code?: string } | null)?.code ?? "",
          )
            ? EXTRAS_CHANGED_MESSAGE
            : BRAND_FORM_SERVER_FAILURE.test((error as { code?: string } | null)?.code ?? "")
              ? // #4514 — the form check or stash failed on the server before any
                // charge: the normal retryable error, never the Questions step.
                PAID_CHECKOUT_FAILED_MESSAGE
              : paidCheckoutErrorMessage(error);
          setPaymentError(message);
          mixpanelService.track("ticket_checkout_failed", {
            surface,
            eventId,
            reason: "thrown_error",
            message,
          });
        }
        return;
      }

      // ---------- NATIVE PATH (ORCH-0849 native PaymentSheet) ----------
      // ORCH-1130 Fix #2 — no buyer address; tax is venue-sourced server-side.
      // Forward the silently-fetched no-address preview calculationId when
      // available (lets the charge reuse the previewed Stripe Tax calculation);
      // otherwise the no-address create recomputes the same venue-sourced all-in.
      const surface: "native" = "native";
      // issue #3281 — set once the order is paid, so Pay stays locked until the
      // screen leaves (a re-tap after the attempt reset would be a new checkout).
      let paid = false;

      try {
        setProcessing(true);
        setPaymentError(null);
        mixpanelService.track("ticket_checkout_pay_started", {
          surface,
          eventId,
        });

        // issue #3281 — checkout contract v2, like buyer web: the attempt id is
        // the cart's identity, so a PaymentSheet cancel or a
        // `checkout_in_progress` retry of the SAME cart reuses it, and a change
        // of tickets, dates, extras, buyer or code mints a new one. A cart the
        // contract refuses fails closed here, before any network call.
        let checkoutAttemptId: string;
        try {
          checkoutAttemptId = checkoutAttemptIdFor({
            eventId,
            surface,
            ticketLinkToken,
          });
        } catch {
          setProcessing(false);
          setPaymentError(PAID_CHECKOUT_FAILED_MESSAGE);
          return;
        }

        const outcome = await nativeCheckout({
          eventId,
          lines,
          checkoutContractVersion: 2,
          checkoutAttemptId,
          purchaseTermsAccepted: buyer.termsAccepted === true,
          ...(ticketLinkToken !== null ? { ticketLinkToken } : {}),
          discountCode,
          quoteDigest: activeQuote.quoteDigest,
          quoteListDigest: activeQuote.quoteListDigest,
          buyer: {
            name: buyer.name,
            email: buyer.email,
            phone: buyer.phone,
            // #4273: buying opts the buyer in; there is no box to untick.
            marketingOptIn: true,
            // #4514 wave 5 — the Questions step's answers (sent top-level).
            brandForm: buyer.brandForm ?? null,
          },
          // ORCH-1246 (Apple 4.9) — event title so the Apple Pay sheet line item
          // shows the product, not the company. Fallback "Ticket" if event unloaded.
          displayTitle: event?.name ?? undefined,
          // issue #2135 — the chosen occurrence, forwarded ONLY when present.
          // `useNativeCheckoutFlow` already accepts and omits it the same way, so
          // a single-date native charge is byte-identical.
          ...(eventDateId !== null ? { eventDateId } : {}),
          // issue #2160 — forward the chosen day SET. Empty => byte-identical
          // request. The server derives the payout anchor and applies the
          // event's pricing mode; the client never nominates either.
          ...(eventDateIds.length > 0 ? { eventDateIds } : {}),
        });

        mixpanelService.track("ticket_checkout_sheet_opened", {
          surface,
          eventId,
          outcome: outcome.outcome,
        });

        if (outcome.outcome === "canceled") {
          mixpanelService.track("ticket_checkout_cancelled", {
            surface,
            eventId,
          });
          setProcessing(false);
          return;
        }

        if (outcome.outcome === "failed") {
          if (outcome.review !== undefined) {
            setCheckoutReview({
              ...outcome.review,
              previousTotalCents: activeQuote.buyerTotalCents,
            });
            setPaymentError(null);
            setProcessing(false);
            return;
          }
          mixpanelService.track("ticket_checkout_failed", {
            surface,
            eventId,
            reason: "native_checkout_failed",
            message: outcome.message,
          });
          setProcessing(false);
          setPaymentError(outcome.message);
          return;
        }

        // ORCH-0852 — outcome.outcome === "succeeded". Fire-and-forget pattern
        // mirroring consumer at app-mobile/src/components/expandedCard/
        // ExpandedBusinessEventSheet.tsx:264-286. We:
        //   1. Call confirmTicketCheckout SYNCHRONOUSLY (server verifies the
        //      Stripe PI directly + invokes idempotent finalize RPC) with a
        //      3-second CLIENT-SIDE timeout so the UI is never blocked on
        //      a slow server. Order is guaranteed to exist server-side after
        //      this — even if our await times out, the RPC ran.
        //   2. Show a success toast.
        //   3. router.replace to the event public page after a brief delay
        //      so the buyer sees the confirmation copy.
        // The webhook backup remains in flight; if the sync confirm threw or
        // timed out, the webhook will still create/finalize the order and
        // the buyer's tickets list refetch / Realtime subscription resolves it.
        // There is no stranded post-payment dead-end any more.
        const sessionId = outcome.orderId;
        setCheckoutSessionId(sessionId);
        // issue #3281 — this attempt is spent; the next purchase is a new one.
        paid = true;
        resetCheckoutAttempt();
        try {
          await Promise.race([
            confirmTicketCheckout(sessionId, ""),
            new Promise((_, reject) =>
              setTimeout(
                () => reject(new Error("client_confirm_timeout")),
                3000,
              ),
            ),
          ]);
        } catch (confirmErr) {
          // Non-fatal — webhook backup will finalize. Log for observability.
          console.warn(
            "[checkout-payment] synchronous confirm failed or timed out; relying on webhook backup",
            confirmErr,
          );
          mixpanelService.track("ticket_checkout_sync_confirm_failed", {
            surface,
            eventId,
            checkoutSessionId: sessionId,
            reason:
              confirmErr instanceof Error ? confirmErr.message : "unknown",
          });
        }

        mixpanelService.track("ticket_checkout_succeeded", {
          surface,
          eventId,
          checkoutSessionId: sessionId,
        });

        setSuccessToast(true);

        // Brief delay so the buyer sees the toast before the screen unmounts
        // via router.replace. 1.2s mirrors the consumer pattern's perceived
        // confirmation window. Event slugs come from the public event query
        // (already fetched above). On the off-chance event is null (race
        // with the publicEventQuery), fall back to /(tabs)/home — same
        // pattern as handleBackToEvent in confirm.tsx.
        setTimeout(() => {
          if (event !== null) {
            router.replace(
              eventPublicPath({
                brandSlug: event.brandSlug,
                eventSlug: event.eventSlug,
              }) as never,
            );
          } else {
            router.replace("/(tabs)/home" as never);
          }
        }, 1200);
      } catch (error) {
        setProcessing(false);
        // #4518 — a request that never got an answer shows the one connection
        // message (never "Failed to fetch"); a server refusal keeps its words.
        const message = isConnectionFailure(error)
          ? BUYER_CONNECTION_COPY.PAYMENT_CONNECTION_ERROR
          : error instanceof Error
            ? error.message
            : "Payment could not be completed. Please try again.";
        setPaymentError(message);
        mixpanelService.track("ticket_checkout_failed", {
          surface,
          eventId,
          reason: "thrown_error",
          message,
        });
      } finally {
        if (!paid) setProcessing(false);
      }
    },
    [
      // issue #2188 — the redirect follower + the cart identity the held
      // provider hand-off is keyed by are both read inside this handler.
      assignLocation,
      cartFingerprint,
      buyer,
      discountCode,
      checkoutAttemptIdFor,
      resetCheckoutAttempt,
      unfinishedKey,
      brand?.id,
      event,
      eventId,
      // issue #2135 — the chosen occurrence is read inside this handler.
      eventDateId,
      eventDateIds,
      lines,
      nativeCheckout,
      processing,
      quote,
      quoteStatus,
      queryClient,
      resumable,
      resumedHandoff,
      setCheckoutReview,
      router,
      ticketLinkToken,
    ],
  );


  // issue #4934 — the last good total while a refresh runs; "—" on a failure.
  const heldQuote = useSteadyQuote(quote, quoteStatus);
  const quoteNoticeWanted = useQuoteFailureNoticeWanted();
  const displayAllIn =
    quote === null
      ? resumable
        ? formatQuoteMoney(resumedHandoff.totalCents, resumedHandoff.currency)
        : quoteTotalText(quoteStatus, heldQuote, "Updating…", (held) =>
            formatQuoteMoney(held.buyerTotalCents, held.currency),
          )
      : formatQuoteMoney(quote.buyerTotalCents, quote.currency);

  // Render an empty shell while defensive guards redirect.
  if (
    eventId === null ||
    event === null ||
    lines.length === 0 ||
    totals.isFree ||
    buyer.name.trim().length < 2
  ) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          {...formStepProps}
          title="Payment"
          onBack={handleBack}
        />
      </View>
    );
  }

  if (checkoutReview !== null) {
    return (
      <View style={styles.host}>
        <CheckoutHeader
          {...formStepProps}
          title="Review changes"
          onBack={handleBack}
        />
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
        >
          <TicketCheckoutReviewPanel
            surface="web_event"
            review={checkoutReview}
            accepting={processing}
            onBack={handleBack}
            onAccept={() => {
              const revisedQuote = checkoutReview.quote;
              if (revisedQuote === null) return;
              setQuoteState(revisedQuote, "ready");
              setCheckoutReview(null);
              resetCheckoutAttempt();
              void handlePay(revisedQuote);
            }}
          />
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.host}>
      <CheckoutHeader
        {...formStepProps}
        title="Payment"
        onBack={handleBack}
      />
      <ScrollView
        ref={scrollViewRef}
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          {
            // issue #4934 — room for the failure notice in the bottom bar,
            // so it never covers the last lines of the form.
            paddingBottom:
              insets.bottom + 140 + (quoteNoticeWanted ? QUOTE_NOTICE_ROOM : 0),
          },
        ]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {/* #4420 wave 2 (§4.1) — phone: the offering this step belongs to. */}
        <CheckoutOfferingStrip
          wide={stripWide}
          title={event.name.trim().length > 0 ? event.name : "Untitled event"}
          eyebrow={withZoneName(
            resolveChosenDaysLine(
              event,
              publicEventQuery.data?.occurrences ?? [],
              eventDateIds,
            ),
            event.timezone,
          )}
          byline={brand?.displayName ?? null}
          coverUrl={event.coverMediaUrl ?? null}
        />
        {/* Order summary recap */}
        <GlassCard
          variant="base"
          radius="lg"
          padding={space[4]}
          style={styles.summary}
        >
          <Text style={styles.summaryLabel}>ORDER SUMMARY</Text>
          {quote !== null ? <TicketQuoteSummary quote={quote} compact /> : null}
          {belowProviderMinimum && !resumable ? (
            <React.Suspense fallback={null}>
              <TicketProviderMinimumNotice quote={quote} style={styles.minimumNotice} />
            </React.Suspense>
          ) : null}
        </GlassCard>

        {/* ORCH-1130 Fix #2 — the CartTaxPreview billing-address + "Calculate
            tax" form was REMOVED. Tax is venue-sourced server-side and the
            all-in (incl. tax) is shown above (WYSIWYP); the buyer types no
            address. */}

        <GlassCard variant="base" radius="lg" padding={space[4]}>
          <Text style={styles.summaryLabel}>PAYMENT</Text>
          {/* issue #2188 — provider-NEUTRAL. This screen serves Stripe brands
              and Nigerian Paystack brands from the same code path, and a Lagos
              guest was being told they were going to Stripe. Naming the
              provider here would be wrong for whichever half it isn't. */}
          <Text style={styles.paymentCopy}>
            You’ll be taken to our secure payment page to complete your
            purchase.
          </Text>
          {checkoutSessionId !== null ? (
            <Text style={styles.paymentMeta}>
              Session {checkoutSessionId.slice(0, 8)}
            </Text>
          ) : null}
        </GlassCard>

        {/* ORCH-0852: the prior post-payment blocking GlassCard was removed.
            PaymentSheet success no longer parks the buyer on this screen;
            the success toast + auto-navigate happen inside handlePay so
            this surface stays minimal. */}

        {/* #4420 §4.2 — "Payment not completed": the step's own message,
            framed as an alert banner in the host's status colours. */}
        {paymentError !== null ? (
          <CheckoutStatusBanner
            tone="error"
            title="Payment not completed"
            body={paymentError}
            testID="checkout-payment-not-completed"
          />
        ) : null}
        {/* issue #3281 — the quote refused an extra (it sold out, say), so the
            button stays off; say why and take the guest back to change it. */}
        {!resumable &&
        quoteStatus === "error" &&
        /extras?_/.test(quoteErrorCode ?? "") ? (
          <Text
            style={styles.errorText}
            accessibilityRole="button"
            testID="issue-3281-extras-changed"
            onPress={(): void =>
              router.replace(
                // The tickets step reads the chosen dates from its route.
                `/checkout/${eventId}?${new URLSearchParams({
                  ...(eventDateIds.length > 0
                    ? { eventDateIds: eventDateIds.join(",") }
                    : eventDateId !== null
                      ? { eventDateId }
                      : {}),
                  ...(ticketLinkToken !== null
                    ? { ticketLink: ticketLinkToken }
                    : {}),
                }).toString()}` as never,
              )
            }
          >
            {EXTRAS_CHANGED_MESSAGE}
          </Text>
        ) : null}
      </ScrollView>

      {/* Sticky bottom bar */}
      <View
        style={[
          styles.bottomBar,
          { paddingBottom: insets.bottom + space[4] },
        ]}
      >
        {!resumable && quoteNoticeWanted ? (
          <QuoteFailureNotice />
        ) : null}
        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>Total</Text>
          <Text style={styles.totalValue}>{displayAllIn}</Text>
        </View>
        <Button
          label={`Pay ${displayAllIn}`}
          onPress={() => void handlePay()}
          variant="primary"
          accentColor={ctaAccent}
              accentGradient={ctaAccentGradient}
          size="lg"
          fullWidth
          loading={processing}
          // ORCH-1130 Fix #2 — no "Calculate tax" gate; Pay is enabled
          // immediately (only blocked while a charge is in flight).
          disabled={
            processing ||
            (belowProviderMinimum && !resumable) ||
            (!resumable && (quoteStatus !== "ready" || quote === null))
          }
          accessibilityLabel={`Pay ${displayAllIn} with card`}
        />
      </View>

      {/* Toast — top-anchored absolute wrapper (Cycle 8a lesson per
          feedback_toast_needs_absolute_wrap.md). ORCH-0852: success toast
          fires on PaymentSheet success before navigation. issue #4420 wave 2
          (D-C4): the dormant decline toast is gone; a failed payment shows
          its message in the payment step (paymentError). */}
      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast
          visible={successToast}
          kind="success"
          message="Ticket secured! Check your tickets list."
          onDismiss={() => setSuccessToast(false)}
        />
      </View>
    </View>
  );
}

const styles = checkoutStyles(() => StyleSheet.create({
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
  summary: {
    marginBottom: space[6],
  },
  minimumNotice: {
    marginTop: space[2],
  },
  summaryLabel: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1.4,
    color: color.text3,
    marginBottom: space[2],
  },
  summaryLine: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 4,
    gap: space[2],
  },
  summaryQty: {
    fontSize: 14,
    color: color.text3,
    fontWeight: "500",
    minWidth: 28,
  },
  summaryName: {
    flex: 1,
    fontSize: 14,
    color: color.text1,
    fontWeight: "500",
  },
  summaryTotal: {
    fontSize: 14,
    color: color.text1,
    fontWeight: "600",
  },
  summaryDivider: {
    marginVertical: space[2],
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.fill.pressed,
  },
  // ORCH-1147 — combined "Fees & tax" line in the order summary.
  summaryFeesTaxRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    marginBottom: space[1],
  },
  summaryFeesTaxLabel: {
    fontSize: 13,
    color: color.text3,
    fontWeight: "500",
  },
  summaryFeesTaxValue: {
    fontSize: 14,
    color: color.text2,
    fontWeight: "600",
  },
  summaryTotalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
  },
  summaryTotalLabel: {
    fontSize: 13,
    color: color.text3,
    fontWeight: "500",
  },
  summaryTotalValue: {
    fontSize: 17,
    color: color.text1,
    fontWeight: "700",
    letterSpacing: -0.2,
  },
  paymentCopy: {
    fontSize: 14,
    color: color.text2,
    lineHeight: 20,
  },
  paymentMeta: {
    marginTop: space[2],
    fontSize: 11,
    color: color.text4,
  },
  errorText: {
    marginTop: space[2],
    fontSize: 12,
    color: color.errorText,
    fontWeight: "500",
  },
  bottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: space[4],
    paddingHorizontal: space[6],
    backgroundColor: materials.chrome.glassFill,
    borderTopWidth: 1,
    borderTopColor: color.line,
  },
  // #1841 — `bottomBarHidden` deleted with the keyboard plumbing that was its
  // only consumer. A style whose sole purpose was hiding the bar behind a
  // keyboard that cannot appear on this route is dead code, and leaving it is
  // an invitation to re-wire the listener.
  totalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    marginBottom: space[2],
  },
  totalLabel: {
    fontSize: 13,
    color: color.text3,
    fontWeight: "500",
  },
  totalValue: {
    fontSize: 20,
    color: color.text1,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
  // Top-anchored toast wrap — Toast slides down 40px from above this
  // wrap into its natural position.
  toastWrap: {
    position: "absolute",
    top: 80,
    left: 0,
    right: 0,
  },
}));
