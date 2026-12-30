import type { PaystackRefundResult } from "../_shared/paystackRefunds.ts";

/**
 * Is this the refund of the payment that the guest's link is for? #5022: a
 * venue, ticket or RSVP refund stores no Paystack integration, and the page
 * refused every one of them for that. Nothing stored: nothing to compare (the
 * refund was read with our own key). One that is stored must be the same.
 *
 * Paystack names the payment by its number and gives its reference beside it.
 * Its answer to the bank details has the number alone: `verified` is that same
 * refund as it was read, and proved, just before.
 */
export function exactPaystackIdentity(
  authority: Record<string, unknown>,
  provider: PaystackRefundResult,
  verified?: PaystackRefundResult,
): boolean {
  const integration = authority.integrationFingerprint ??
    authority.providerAccountReference ?? null;
  const reference = provider.transactionReference ?? provider.transaction;
  return authority.provider === "paystack" &&
    authority.currency === "NGN" &&
    provider.id === authority.providerRefundId &&
    provider.amount === Number(authority.amountCents) &&
    provider.currency === "NGN" &&
    reference !== null &&
    (reference === authority.providerReference ||
      (verified !== undefined && !provider.transactionReference &&
        verified.id === provider.id &&
        reference === verified.transaction)) &&
    (integration === null || provider.integration === integration) &&
    Number.isSafeInteger(Number(authority.attemptNo)) &&
    Number(authority.attemptNo) > 0 &&
    Number.isSafeInteger(Number(authority.generation)) &&
    Number(authority.generation) > 0;
}
