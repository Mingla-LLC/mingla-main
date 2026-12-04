import { useQueryClient } from "@tanstack/react-query";
import {
  isStripeGooglePayTestEnv,
  useStripePaymentSheet,
} from "@mingla/payments-native";
import type { PaymentSheetInitInput } from "@mingla/payments-native";
import { initStripe } from "@stripe/stripe-react-native";
import * as WebBrowser from "expo-web-browser";
import { guestReservationFailureCopy } from "@mingla/brand-rendering/venueGuestReservationErrorCopy";

import {
  createVenueReservation,
  confirmVenueReservation,
  type CreateVenueReservationInput,
  type VenueReservationPreview,
  VenueReservationReviewError,
} from "../services/venueReservationService";
import { buildApplePayCartItems } from "../payments/applePayCartItem";
import { myReservationsKeys } from "./useMyReservations";

/**
 * useReserveTable — META-ORCH-1148 sub-ORCH 2.2b (SPEC §4.D).
 * ---------------------------------------------------------------------------
 * The single consumer reserve commit. Wraps venueReservationService +, for the
 * FEE path, the native Stripe PaymentSheet (the SAME @mingla/payments-native
 * primitive + Connect direct-charge re-init that nativeCheckoutFlow uses — the
 * reuse seam; nativeCheckoutFlow is hardcoded to ticket-checkout-create so we
 * cannot call it directly, but we mirror its proven PaymentSheet wiring exactly
 * rather than re-inventing).
 *
 *   FREE → create → free_completed → succeeded.
 *   FEE (native PaymentIntent) → create → PaymentSheet → on success
 *     venue-reservation-confirm (verify charge → mint) → succeeded.
 *   FEE (NG/Paystack) → create → in-app hosted checkout → confirm → succeeded.
 *
 * The app user is ALWAYS signed in (root auth gate) so the reservation attaches
 * to the signed-in user server-side via the bearer token — NO sign-in step here.
 * On success it invalidates ["myReservations", userId] so the Calendar tab
 * "Reservations" rows refresh.
 */

export type ReserveOutcome =
  | { outcome: "succeeded"; reservationId: string }
  | { outcome: "canceled" }
  | { outcome: "review"; quote: VenueReservationPreview }
  | { outcome: "failed"; message: string; code?: string };

const MERCHANT_DISPLAY_NAME = "Mingla";

// Bounded poll for the Paystack confirm (the webhook is the truth; the redirect
// is unreliable). ~25s budget at 1.5s intervals — mirrors nativeCheckoutFlow.
const PAYSTACK_POLL_INTERVAL_MS = 1500;
const PAYSTACK_POLL_MAX_ATTEMPTS = 17;

export const useReserveTable = (
  userId: string | null | undefined,
): ((
  input: CreateVenueReservationInput,
  // ORCH-1244 (Apple 4.9) — the on-screen venue/reservation name. Becomes the
  // Apple Pay summary line label so the sheet shows the reservation, not the
  // bare company name "Mingla". Optional; empty → "Reservation" fallback.
  displayTitle?: string,
) => Promise<ReserveOutcome>) => {
  const queryClient = useQueryClient();
  const { initPaymentSheet, presentPaymentSheet, isPaymentSheetSupported } =
    useStripePaymentSheet();

  return async (
    input: CreateVenueReservationInput,
    displayTitle?: string,
  ): Promise<ReserveOutcome> => {
    let created;
    try {
      created = await createVenueReservation(input);
    } catch (err) {
      if (err instanceof VenueReservationReviewError) {
        return { outcome: "review", quote: err.quote };
      }
      const originalMessage = err instanceof Error ? err.message : "Reservation failed.";
      return {
        outcome: "failed",
        message: guestReservationFailureCopy(originalMessage) ?? originalMessage,
        // #3729: the server's code, so the sheet can recover a table race
        // (nothing was charged: the create failed before any payment).
        code: originalMessage,
      };
    }

    const invalidate = (): void => {
      if (userId) {
        void queryClient.invalidateQueries({
          queryKey: myReservationsKeys.byUser(userId),
        });
      }
    };

    // ── FREE — already minted server-side. ─────────────────────────────────
    if (created.kind === "free_completed") {
      invalidate();
      return { outcome: "succeeded", reservationId: created.reservationId };
    }

    // ── FEE (native PaymentIntent) — present the Stripe PaymentSheet. ───────
    if (created.kind === "requires_payment") {
      if (!isPaymentSheetSupported) {
        return {
          outcome: "failed",
          message: "Native payment is not available on this device.",
        };
      }
      // Connect direct-charge: re-init the SDK for THIS PI's connected account
      // (ORCH-0844). Without it the mid-sheet confirm hits the platform context
      // and the connected-account client_secret is rejected with a 404.
      if (created.publishableKey && created.stripeAccountId) {
        await initStripe({
          publishableKey: created.publishableKey,
          stripeAccountId: created.stripeAccountId,
          merchantIdentifier: "merchant.com.mingla.app.v2",
          urlScheme: "com.mingla.app.v2",
        });
      }

      // The wallet config (applePay/googlePay) is required for the wallet
      // buttons to render in PaymentSheet (ORCH-0849). Since ORCH-1387 both
      // keys are first-class, vendor-typed members of the shared
      // @mingla/payments-native PaymentSheetInitInput, so the config is typed
      // against the real contract — no cast needed to reach the SDK.
      const walletConfig: Pick<
        PaymentSheetInitInput,
        "applePay" | "googlePay"
      > = {
        // ORCH-1244 (Apple 4.9): explicit cartItems whose label is the venue/
        // reservation name so the Apple Pay summary line shows the reservation,
        // not the bare company name "Mingla". Empty title → "Reservation"
        // fallback, never the merchant name.
        applePay: {
          merchantCountryCode: "US",
          cartItems: buildApplePayCartItems(
            displayTitle,
            created.totalCents,
            "Reservation",
          ),
        },
        googlePay: {
          merchantCountryCode: "US",
          testEnv: isStripeGooglePayTestEnv(created.publishableKey),
          currencyCode: created.currency.toLowerCase(),
        },
      };
      const initResult = await initPaymentSheet({
        merchantDisplayName: MERCHANT_DISPLAY_NAME,
        paymentIntentClientSecret: created.clientSecret,
        returnURL: "com.mingla.app.v2://stripe-redirect",
        ...(created.customerId && created.customerEphemeralKeySecret
          ? {
              customerId: created.customerId,
              customerEphemeralKeySecret: created.customerEphemeralKeySecret,
            }
          : {}),
        ...walletConfig,
      });
      if (initResult.error) {
        return {
          outcome: "failed",
          message:
            initResult.error.localizedMessage ??
            initResult.error.message ??
            "Couldn't open payment sheet.",
        };
      }

      const presentResult = await presentPaymentSheet();
      if (presentResult.error) {
        if (presentResult.error.code === "Canceled") {
          return { outcome: "canceled" };
        }
        return {
          outcome: "failed",
          message:
            presentResult.error.localizedMessage ??
            presentResult.error.message ??
            "Payment failed.",
        };
      }

      // Charge succeeded → synchronously finalize (verify charge → mint). The
      // confirm RPC is idempotent (2.2a DEFECT-1 fix) — never two rows per PI.
      return finalizeFee(
        created.reservationDraftId,
        created.buyerStatusToken,
        invalidate,
      );
    }

    // ── FEE (NG/Paystack) — hosted checkout in an in-app browser, then confirm.
    if (created.kind === "requires_paystack_redirect") {
      // #2227 — openBrowserAsync, NOT openAuthSessionAsync. The redirect
      // argument here was the server's https returnUrl, which makes
      // expo-web-browser >= 15 ask iOS >= 17.4 for an
      // ASWebAuthenticationSession .https callback; that requires a
      // `webcredentials:` Associated Domain the app does not have, so iOS
      // destroyed the session in <100ms and logged "cancelled by user" — the
      // buyer never saw Paystack. The server still needs returnUrl for
      // Paystack's own callback_url and for the web rail; only this native
      // interception argument was fatal. Never reintroduce it.
      // Invariant: I-PROPOSED-NATIVE-BROWSER-NO-HTTPS-AUTHSESSION.
      try {
        await WebBrowser.openBrowserAsync(created.authorizationUrl);
      } catch {
        // Still confirm — the buyer may have paid before the browser errored.
      }
      return finalizeFeePolled(
        created.reservationDraftId,
        created.buyerStatusToken,
        invalidate,
      );
    }

    // A native client should never receive a web redirect.
    return {
      outcome: "failed",
      message: "Unexpected web checkout response on native client.",
    };
  };
};

/** Single synchronous finalize attempt (Stripe path — PI is verifiable now). */
async function finalizeFee(
  reservationDraftId: string,
  buyerStatusToken: string,
  invalidate: () => void,
): Promise<ReserveOutcome> {
  try {
    const result = await confirmVenueReservation({
      reservationDraftId,
      buyerStatusToken,
    });
    if (result.status === "completed") {
      invalidate();
      return { outcome: "succeeded", reservationId: result.reservationId };
    }
    // pending → the charge is verified-soon; surface a soft message (the row
    // will appear via refetch-on-focus). failed → terminal.
    return {
      outcome: "failed",
      message:
        result.status === "pending"
          ? "We're confirming your payment. Your reservation will appear shortly."
          : "Your payment didn't go through.",
    };
  } catch (err) {
    return {
      outcome: "failed",
      message: err instanceof Error ? err.message : "Confirmation failed.",
    };
  }
}

/** Bounded-poll finalize (Paystack path — the webhook drives the charge). */
async function finalizeFeePolled(
  reservationDraftId: string,
  buyerStatusToken: string,
  invalidate: () => void,
): Promise<ReserveOutcome> {
  for (let attempt = 0; attempt < PAYSTACK_POLL_MAX_ATTEMPTS; attempt++) {
    try {
      const result = await confirmVenueReservation({
        reservationDraftId,
        buyerStatusToken,
      });
      if (result.status === "completed") {
        invalidate();
        return { outcome: "succeeded", reservationId: result.reservationId };
      }
      if (result.status === "failed") {
        return { outcome: "failed", message: "Your payment didn't go through." };
      }
    } catch {
      // transient — keep polling within the budget.
    }
    await new Promise((r) => setTimeout(r, PAYSTACK_POLL_INTERVAL_MS));
  }
  return {
    outcome: "failed",
    message:
      "We couldn't confirm your payment yet. If you completed it, your reservation will appear shortly.",
  };
}
