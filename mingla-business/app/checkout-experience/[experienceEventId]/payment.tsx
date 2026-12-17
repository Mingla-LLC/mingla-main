/**
 * Experience payment screen. META-ORCH-1059 Sub-D — mirror of
 * `app/checkout-trip/[tripEventId]/payment.tsx`, with the trip-only installment
 * plan steps removed (experiences are single-charge).
 *
 * Route: /checkout-experience/{experienceEventId}/payment
 *
 * Inherits the SHARED money path verbatim: web hosted Checkout
 * (window.location.assign) + native iOS/Android PaymentSheet via
 * NativeCheckoutPaymentBoundary + the ORCH-0852 fire-and-forget confirm with
 * a 3s client timeout + webhook backup. NO native Stripe SDK import here — the
 * CI gate forbids re-introduction. ORCH-1130 Fix #2: the all-in WYSIWYP cart
 * (ORCH-1025) shows the server-computed venue-sourced all-in (incl. tax) via a
 * silent NO-ADDRESS mode:"preview" create; the old CartTaxPreview billing-
 * address / "Calculate tax" form was removed (buyer never types an address).
 *
 * issue #2190 (toward #3645): the web branch is NOT Stripe-only. Mirrors
 * #2188 on the event payment screen — Paystack brands return
 * `requires_paystack_redirect` + `authorizationUrl`; Stripe brands return
 * `requires_web_redirect` + `hostedCheckoutUrl`. This screen asks
 * `ticketCheckoutProviderHandoff` where to send the guest and follows the
 * answer. Do not reintroduce a provider check here.
 *
 * COMMS-0014/0016: `createTicketCheckout` is event_type-agnostic; the
 * experience's events-row id is the eventId. No parallel money fn, no new
 * payment UI.
 */

// orch-strict-grep-allow safearea-on-fullscreen-routes — design-intent full-bleed checkout header mirror of /checkout-trip/[tripEventId]/payment.tsx; insets.bottom IS applied (bottom dock); the top status-bar overlap with the payment-step banner header is the intended buyer aesthetic.

import React, {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLocalSearchParams, useRouter } from "expo-router";

import { space } from "../../../src/constants/designSystem";
import { checkoutStyles, color, materials } from "../../../src/components/checkout/checkoutTheme";
import { usePublicExperienceById } from "../../../src/hooks/usePublicExperience";
import { isRequiredPhoneValid } from "../../../src/utils/phone";
import {
  confirmTicketCheckout,
  createTicketCheckout,
  PAID_CHECKOUT_FAILED_MESSAGE,
  paidCheckoutErrorMessage,
  PAID_CHECKOUT_NO_HANDOFF_MESSAGE,
  ticketCheckoutProviderHandoff,
} from "../../../src/services/ticketCheckoutService";
import type { TicketCheckoutProviderHandoff } from "../../../src/services/ticketCheckoutService";
import type { TicketQuote } from "@mingla/offering-rendering/discountQuote";
import { withCurrencyGlyph } from "@mingla/offering-rendering/currencyGlyph";
import { mixpanelService } from "../../../src/services/mixpanelService";
// ORCH-1192 — native `checkout_started` (mirrors web web_checkout_started),
// fired before purchase_completed. No-op on web / when key absent / opted out.
import { postHogService } from "../../../src/services/postHogService";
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
import { formatExperienceDateSubline } from "../../../src/utils/experienceDateSubline";
import { CheckoutHeader, CheckoutStatusBanner } from "../../../src/components/checkout/CheckoutHeader";
// #3645 — only the tiny decoder is eager; the sentence is its own chunk,
// loaded when a basket is actually under the provider's floor (#3493).
import { decodeProviderMinimum } from "@mingla/offering-rendering/ticketProviderMinimumDecode";
import { BUYER_CONNECTION_COPY } from "../../../src/components/buyer/buyerConnectionCopy";
import { isConnectionFailure } from "../../../src/services/connectionFailure";

const formatQuoteMoney = (minor: number, currency: string): string => {
  try {
    return withCurrencyGlyph(
      new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: currency || "USD",
      }).format(minor / 100),
      currency,
    );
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

// #4514 wave 5 — the refusals that reopen the Questions step. Only these: a
// server failure of the check or the stash (brand_form_check_failed /
// brand_form_stash_failed) is the normal retryable error and never opens a step
// the buyer cannot finish. Inline in each route on purpose: a shared module
// would land in the eager bundle (the #4514 bundle budget).
const FORM_REFUSAL = /^(form_answers_required|form_answers_invalid|form_changed)$/;
const formRefusalOf = (code: unknown): string | null =>
  typeof code === "string" && FORM_REFUSAL.test(code) ? code : null;
const BRAND_FORM_SERVER_FAILURE = /^brand_form_(check|stash)_failed$/;

export default function CheckoutExperiencePaymentScreen(): React.ReactElement {
  return (
    <Suspense fallback={null}>
      <NativeCheckoutPaymentBoundary>
        {(nativeCheckout) => (
          <CheckoutExperiencePaymentScreenContent
            nativeCheckout={nativeCheckout}
          />
        )}
      </NativeCheckoutPaymentBoundary>
    </Suspense>
  );
}

interface ContentProps {
  nativeCheckout: NativeCheckoutExecutor;
}

function CheckoutExperiencePaymentScreenContent({
  nativeCheckout,
}: ContentProps): React.ReactElement {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const params = useLocalSearchParams<{ experienceEventId: string }>();
  const experienceEventId =
    typeof params.experienceEventId === "string"
      ? params.experienceEventId
      : null;

  const query = usePublicExperienceById(experienceEventId);
  const experience = query.data?.experience ?? null;
  const stripWide = useCheckoutWideLayout();
  const {
    lines,
    buyer,
    discountCode,
    quote,
    quoteStatus,
    checkoutReview,
    setQuoteState,
    setCheckoutReview,
    setLineQuantity,
    setBuyer,
    eventDateId,
    setEventDateId,
    bookedStartAt,
    setBookedStartAt,
    bookedEndAt,
    setBookedEndAt,
    partySize,
    setPartySize,
    checkoutAttemptIdFor,
    resetCheckoutAttempt,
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
      ? ({ stepIndex: 3, totalSteps: 4, stepNames: ["Your spot", "Details", "Questions", "Payment"] } as const)
      : ({ stepIndex: 2, totalSteps: 3 } as const);

  const [restoreChecked, setRestoreChecked] = useState<boolean>(
    Platform.OS !== "web",
  );
  const [processing, setProcessing] = useState<boolean>(false);
  const [checkoutSessionId, setCheckoutSessionId] = useState<string | null>(
    null,
  );
  const [successToast, setSuccessToast] = useState<boolean>(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);

  // ----- issue #2190 [paid-checkout-redirect]: one create per checkout -----
  // Mirrors #2188 on the event payment screen. Held in a ref (not state)
  // because nothing renders from it and it must be readable synchronously by
  // the very next Pay tap. Keyed by a fingerprint of what is actually being
  // bought, so it can only ever be replayed for the SAME cart.
  const providerHandoffRef = useRef<{
    fingerprint: string;
    handoff: TicketCheckoutProviderHandoff;
  } | null>(null);
  const cartFingerprint = JSON.stringify({
    eventId: experienceEventId,
    eventDateId,
    bookedStartAt,
    email: buyer.email.trim().toLowerCase(),
    phone: buyer.phone.trim(),
    lines: lines.map((l) => [l.ticketTypeId, l.quantity]),
  });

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

  // ----- Web sessionStorage restore (mirror ORCH-0789/0790) -----
  useEffect(() => {
    if (Platform.OS !== "web") return;
    if (experienceEventId === null) return;
    if (restoreChecked) return;
    const storage = (globalThis as unknown as { sessionStorage?: Storage })
      .sessionStorage;
    const payload = readCheckoutResumePayload(storage, experienceEventId);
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
        });
      }
      setBuyer(payload.buyer);
      // issue #3281 — restore occurrence + start together (provider-cancel).
      if (
        payload.eventDateId !== undefined &&
        payload.eventDateId !== null &&
        payload.eventDateId.length > 0
      ) {
        setEventDateId(payload.eventDateId);
      }
      if (
        payload.bookedStartAt !== undefined &&
        payload.bookedStartAt !== null &&
        payload.bookedStartAt.length > 0
      ) {
        setBookedStartAt(payload.bookedStartAt);
      }
      if (
        payload.bookedEndAt !== undefined &&
        payload.bookedEndAt !== null &&
        payload.bookedEndAt.length > 0
      ) {
        setBookedEndAt(payload.bookedEndAt);
      }
      if (
        typeof payload.partySize === "number" &&
        Number.isFinite(payload.partySize) &&
        payload.partySize >= 1
      ) {
        setPartySize(Math.floor(payload.partySize));
      }
    }
    setRestoreChecked(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [experienceEventId]);

  // ----- Defensive guards -----
  useEffect(() => {
    if (experienceEventId === null) return;
    if (!restoreChecked) return;
    if (lines.length === 0) {
      router.replace(`/checkout-experience/${experienceEventId}` as never);
      return;
    }
    if (totals.isFree) {
      router.replace(
        `/checkout-experience/${experienceEventId}/buyer` as never,
      );
      return;
    }
    if (
      buyer.name.trim().length < 2 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyer.email.trim()) ||
      !isRequiredPhoneValid(buyer.phone)
    ) {
      router.replace(
        `/checkout-experience/${experienceEventId}/buyer` as never,
      );
      return;
    }
  }, [
    experienceEventId,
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

  const handleBack = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else if (experienceEventId !== null) {
      router.replace(
        `/checkout-experience/${experienceEventId}/buyer` as never,
      );
    }
  }, [router, experienceEventId]);

  const handlePay = useCallback(
    async (acceptedQuote?: TicketQuote): Promise<void> => {
      if (processing) return;
      if (experienceEventId === null) return;
      const activeQuote = acceptedQuote ?? quote;
      if (
        activeQuote === null ||
        (acceptedQuote === undefined && quoteStatus !== "ready")
      )
        return;
      // #3645 — never start a checkout the provider cannot charge, even from a
      // review accept (its revised quote shows the sentence on this page).
      if (decodeProviderMinimum(activeQuote.providerMinimum) !== undefined) {
        return;
      }
      // ORCH-1192 — fire `checkout_started` ONCE per attempt at the top of
      // handlePay (the `processing` early-return guards re-render/double-tap
      // double-fire), BEFORE the web hosted-redirect or native PaymentSheet opens
      // and BEFORE the purchase_completed success capture. value reflects the
      // server-computed all-in preview when available. capture() no-ops on web
      // (native postHogService is a web no-op) and when opted out / key absent.
      postHogService.capture("checkout_started", {
        event_id: experienceEventId,
        offering_type: "experience",
        value: activeQuote.buyerTotalCents / 100,
        currency: activeQuote.currency,
        surface: "business_app",
      });
      // ORCH-1130 Fix #2 — no "Calculate tax" gate. Pay is available immediately
      // with the server-computed all-in (incl. tax, venue-sourced).

      if (Platform.OS === "web") {
        // ---------- WEB PATH ----------
        const surface: "web" = "web";
        try {
          setProcessing(true);
          setPaymentError(null);
          mixpanelService.track("ticket_checkout_pay_started", {
            surface,
            eventId: experienceEventId,
            eventType: "experience",
          });
          // issue #2190 — ONE create per checkout, structurally (mirrors #2188).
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
          const checkout = await createTicketCheckout({
            eventId: experienceEventId,
            brandId: experience?.brandId,
            buyer,
            lines,
            discountCode,
            quoteDigest: activeQuote.quoteDigest,
            quoteListDigest: activeQuote.quoteListDigest,
            surface,
            checkoutContractVersion: 2,
            checkoutAttemptId: checkoutAttemptIdFor({
              eventId: experienceEventId,
              surface,
            }),
            // ORCH-1138 Leg 3 — forward the chosen occurrence ONLY when the buyer
            // picked a slot (adaptive Reserve); null → request byte-identical.
            ...(eventDateId !== null ? { eventDateId } : {}),
            ...(bookedStartAt !== null ? { bookedStartAt } : {}),
            ...(bookedEndAt !== null ? { bookedEndAt } : {}),
            ...(partySize !== null ? { partySize } : {}),
          });
          // issue #2190 — provider-neutral. Stripe brands answer with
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
          writeCheckoutResumePayload(storage, experienceEventId, {
            checkoutSessionId: handoff.checkoutSessionId,
            buyerStatusToken: handoff.buyerStatusToken,
            lines,
            buyer,
            ...(eventDateId !== null ? { eventDateId } : {}),
            ...(bookedStartAt !== null ? { bookedStartAt } : {}),
            ...(bookedEndAt !== null ? { bookedEndAt } : {}),
            ...(partySize !== null ? { partySize } : {}),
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
          // The real refusal code travels, so the step explains the right thing.
          // A server failure of the check or the stash is NOT a form refusal:
          // it is the normal retryable error below.
          const formCode = formRefusalOf((error as { code?: string } | null)?.code);
          if (formCode !== null) {
            router.replace(
              `/checkout-experience/${experienceEventId}/buyer?questions=${formCode}` as never,
            );
            return;
          }
          // issue #2190 — NEVER render the raw thrown string. supabase-js reports
          // every handled refusal as "Edge Function returned a non-2xx status
          // code"; the mapper is total and turns each bounded case into a
          // sentence that also says whether money moved.
          // #4514 — the form check or stash failed on the server before any
          // charge: the normal retryable error, never the Questions step.
          const message = BRAND_FORM_SERVER_FAILURE.test(
            (error as { code?: string } | null)?.code ?? "",
          )
            ? PAID_CHECKOUT_FAILED_MESSAGE
            : paidCheckoutErrorMessage(error);
          setPaymentError(message);
          mixpanelService.track("ticket_checkout_failed", {
            surface,
            eventId: experienceEventId,
            eventType: "experience",
            reason: "thrown_error",
            message,
          });
        }
        return;
      }

      // ---------- NATIVE PATH ----------
      // ORCH-1130 Fix #2 — no buyer address; tax is venue-sourced server-side.
      // Forward the silently-fetched no-address preview calculationId when
      // available; otherwise the no-address create recomputes the same all-in.
      const surface: "native" = "native";

      try {
        setProcessing(true);
        setPaymentError(null);
        mixpanelService.track("ticket_checkout_pay_started", {
          surface,
          eventId: experienceEventId,
          eventType: "experience",
        });

        const outcome = await nativeCheckout({
          eventId: experienceEventId,
          lines,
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
          // ORCH-1246 (Apple 4.9) — experience title so the Apple Pay sheet line
          // item shows the product, not the company. Fallback "Ticket" if unloaded.
          displayTitle: experience?.title ?? undefined,
          // ORCH-1138 Leg 3 — chosen occurrence ONLY when present; null → identical.
          ...(eventDateId !== null ? { eventDateId } : {}),
          ...(bookedStartAt !== null ? { bookedStartAt } : {}),
          ...(bookedEndAt !== null ? { bookedEndAt } : {}),
          ...(partySize !== null ? { partySize } : {}),
        });

        mixpanelService.track("ticket_checkout_sheet_opened", {
          surface,
          eventId: experienceEventId,
          eventType: "experience",
          outcome: outcome.outcome,
        });

        if (outcome.outcome === "canceled") {
          mixpanelService.track("ticket_checkout_cancelled", {
            surface,
            eventId: experienceEventId,
            eventType: "experience",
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
            eventId: experienceEventId,
            eventType: "experience",
            reason: "native_checkout_failed",
            message: outcome.message,
          });
          setProcessing(false);
          setPaymentError(outcome.message);
          return;
        }

        // ORCH-0852 fire-and-forget pattern (mirror).
        const sessionId = outcome.orderId;
        setCheckoutSessionId(sessionId);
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
          console.warn(
            "[checkout-experience-payment] synchronous confirm failed or timed out; relying on webhook backup",
            confirmErr,
          );
          mixpanelService.track("ticket_checkout_sync_confirm_failed", {
            surface,
            eventId: experienceEventId,
            eventType: "experience",
            checkoutSessionId: sessionId,
            reason:
              confirmErr instanceof Error ? confirmErr.message : "unknown",
          });
        }

        mixpanelService.track("ticket_checkout_succeeded", {
          surface,
          eventId: experienceEventId,
          eventType: "experience",
          checkoutSessionId: sessionId,
        });

        setSuccessToast(true);

        setTimeout(() => {
          router.replace(
            `/checkout-experience/${experienceEventId}/confirm` as never,
          );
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
          eventId: experienceEventId,
          eventType: "experience",
          reason: "thrown_error",
          message,
        });
      } finally {
        setProcessing(false);
      }
    },
    [
      // issue #2190 — the redirect follower + the cart identity the held
      // provider hand-off is keyed by are both read inside this handler.
      assignLocation,
      cartFingerprint,
      buyer,
      discountCode,
      checkoutAttemptIdFor,
      eventDateId,
      bookedStartAt,
      bookedEndAt,
      partySize,
      experienceEventId,
      experience?.brandId,
      experience?.title,
      lines,
      nativeCheckout,
      processing,
      quote,
      quoteStatus,
      setCheckoutReview,
      router,
    ],
  );

  // issue #4934 — the last good total while a refresh runs; "—" on a failure.
  const heldQuote = useSteadyQuote(quote, quoteStatus);
  const quoteNoticeWanted = useQuoteFailureNoticeWanted();
  const displayAllIn =
    quote === null
      ? quoteTotalText(quoteStatus, heldQuote, "Updating…", (held) =>
          formatQuoteMoney(held.buyerTotalCents, held.currency),
        )
      : formatQuoteMoney(quote.buyerTotalCents, quote.currency);

  // Defensive shell while guards redirect.
  if (
    experienceEventId === null ||
    experience === null ||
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
            surface="web_experience"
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
        {experience !== null ? (
          <CheckoutOfferingStrip
            wide={stripWide}
            title={experience.title.trim().length > 0 ? experience.title : "Untitled experience"}
            eyebrow={
              formatExperienceDateSubline({
                venueText: null,
                dateStartIsos: experience.dates.map((d) => d.startAt),
                whenMode: experience.whenMode,
                recurrenceRule: experience.recurrenceRule,
                timeZone: experience.timezone,
              }) ?? null
            }
            byline={query.data?.brand?.name ?? null}
            coverUrl={experience.coverMediaUrl ?? null}
          />
        ) : null}
        {/* Order summary recap */}
        <GlassCard
          variant="base"
          radius="lg"
          padding={space[4]}
          style={styles.summary}
        >
          <Text style={styles.summaryLabel}>ORDER SUMMARY</Text>
          {quote !== null ? <TicketQuoteSummary quote={quote} compact /> : null}
          {belowProviderMinimum ? (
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
          <Text style={styles.paymentCopy}>
            You&apos;ll be taken to our secure payment page to complete your
            purchase.
          </Text>
          {checkoutSessionId !== null ? (
            <Text style={styles.paymentMeta}>
              Session {checkoutSessionId.slice(0, 8)}
            </Text>
          ) : null}
        </GlassCard>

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
      </ScrollView>

      {/* Sticky bottom bar */}
      <View
        style={[
          styles.bottomBar,
          { paddingBottom: insets.bottom + space[4] },
        ]}
      >
        {quoteNoticeWanted ? (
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
          size="lg"
          fullWidth
          loading={processing}
          // ORCH-1130 Fix #2 — no "Calculate tax" gate; Pay is enabled
          // immediately (only blocked while a charge is in flight).
          disabled={
            processing ||
            belowProviderMinimum ||
            quoteStatus !== "ready" ||
            quote === null
          }
          accessibilityLabel={`Pay ${displayAllIn} with card`}
        />
      </View>

      {/* Toast — absolute-positioned wrap per feedback_toast_needs_absolute_wrap.md */}
      <View style={styles.toastWrap} pointerEvents="box-none">
        <Toast
          visible={successToast}
          kind="success"
          message="Spot reserved! Check your tickets list."
          onDismiss={() => setSuccessToast(false)}
        />
      </View>
    </View>
  );
}

const styles = checkoutStyles(() => StyleSheet.create({
  host: { flex: 1, backgroundColor: color.canvas },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: space[6], paddingTop: space[4] },
  summary: { marginBottom: space[6] },
  minimumNotice: { marginTop: space[2] },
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
  summaryTotal: { fontSize: 14, color: color.text1, fontWeight: "600" },
  summaryDivider: {
    marginVertical: space[2],
    height: StyleSheet.hairlineWidth,
    backgroundColor: color.fill.pressed,
  },
  // ORCH-1147 — combined "Fees & tax" line.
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
  paymentCopy: { fontSize: 14, color: color.text2, lineHeight: 20 },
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
  totalLabel: { fontSize: 13, color: color.text3, fontWeight: "500" },
  totalValue: {
    fontSize: 20,
    color: color.text1,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
  toastWrap: { position: "absolute", top: 80, left: 0, right: 0 },
}));
