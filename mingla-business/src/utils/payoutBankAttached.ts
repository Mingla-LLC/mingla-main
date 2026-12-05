/**
 * #4736 — the one rule for "may this screen say a bank is attached?", read by
 * brand setup (F4 and its step rail) and GetPaidSheet. Nigeria: the server's
 * bankConnected (a subaccount or active recipient). Card rail: a bank on
 * record, or the details submitted to the payment partner.
 */
export interface PayoutBankFacts {
  provider: "stripe" | "paystack";
  bankConnected: boolean;
  stripeState: string;
}

export function payoutBankAttached(facts: PayoutBankFacts | null): boolean {
  if (facts === null) return false;
  return facts.provider === "paystack" ? facts.bankConnected : facts.bankConnected || facts.stripeState === "submitted";
}
