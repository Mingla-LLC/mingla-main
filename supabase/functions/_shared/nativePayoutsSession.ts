/**
 * #4736 (OD-1 b) — the account session for the payment partner's NATIVE
 * payouts component, opened inside the Host app on a phone to add or change a
 * bank and manage payouts. Shared by brand-stripe-account-session (brand owner
 * only, requirePaymentsManager) and partner-stripe-account-session (the
 * partner's own account).
 *
 * Money rule: instant payouts stay OFF (they carry a fee Mingla would absorb
 * or surprise the host with); standard payouts, the payout schedule and the
 * bank account (external account collection) are on.
 */
import type { AccountSessionComponents } from "./stripeBlueprintClient.ts";

export const NATIVE_PAYOUTS_SURFACE = "payouts" as const;

export function nativePayoutsComponents(): AccountSessionComponents {
  return {
    payouts: {
      enabled: true,
      features: {
        external_account_collection: true,
        edit_payout_schedule: true,
        standard_payouts: true,
        instant_payouts: false,
        disable_stripe_user_authentication: false,
      },
    },
  };
}
