// Issue #5022: one source of truth for the referral offer writer's worded
// refusals (`referral-offer-upsert` answers the code as `detail` and the host's
// words as `message`). Every refusal rolled the write back, so nothing was
// saved. Pure data, no imports: Deno functions and the apps both read it.

export interface ReferralOfferRefusalCopy {
  /** Shown to the host. */
  host: string;
  /** What Ari says in chat (ends "Nothing was saved."). */
  ari: string;
}

export const REFERRAL_OFFER_REFUSALS: Readonly<
  Record<string, ReferralOfferRefusalCopy>
> = Object.freeze({
  voucher_reward_unavailable: {
    host:
      "Voucher rewards aren't available yet. Change the reward to cash or a perk, then save your changes.",
    ari:
      "Voucher rewards aren't available yet, so changes to this offer can't be saved. Tell me a cash share or a perk to use as the reward, and ask me again. Nothing was saved.",
  },
});

export const REFERRAL_OFFER_ARI_REFUSALS: Readonly<Record<string, string>> =
  Object.freeze(Object.fromEntries(
    Object.entries(REFERRAL_OFFER_REFUSALS).map((
      [code, copy],
    ) => [code, copy.ari]),
  ));
