/**
 * Query keys for useBrandStripeStatus (Const #4: keys from a factory). A
 * keyless leaf module so src/realtime/stripeStatusChannel.ts can invalidate
 * them without importing the hook (and its AuthContext graph).
 */
export const brandStripeStatusKeys = {
  all: ["brand-stripe-status"] as const,
  detail: (brandId: string): readonly ["brand-stripe-status", string] =>
    [...brandStripeStatusKeys.all, brandId] as const,
};
