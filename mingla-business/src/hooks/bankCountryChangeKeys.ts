/**
 * #4736 — keys for the "can the bank country still change" answer. Its own
 * module (no auth import) so the payment-state refresh can reach it.
 *
 * Scoped to the signed-in user (the answer depends on who asks: owner or
 * not), so a sign-in as someone else never reads another person's answer.
 */
export const bankCountryChangeKeys = {
  all: ["bank-country-change"] as const,
  user: (userId: string) => [...bankCountryChangeKeys.all, userId] as const,
  status: (userId: string, brandId: string) => [...bankCountryChangeKeys.user(userId), brandId] as const,
};
