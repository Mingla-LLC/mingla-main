/**
 * #5022 — the words of "Counts toward your loyalty card" on the buyer pages,
 * built from the deal's own numbers. The buyer site speaks English only; the
 * Explorer app has the same line in every language. The server's own English
 * line is never read.
 */
import type { LoyaltyOffer } from "@mingla/loyalty-contract";

export const BUYER_LOYALTY_TITLE = "Counts toward your loyalty card";
/** The event adds nothing, but they have something from this host already. */
export const buyerLoyaltyOwned = (brandName: string): string => `You have a reward with ${brandName}`;
export const BUYER_LOYALTY_KEEP = "Get the app to keep this visit.";
export const BUYER_LOYALTY_FRIENDS = "Send your friends their tickets so they earn too.";

function nth(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

/** "A free cocktail on your 6th visit", or null when the numbers aren't there.
 *  The number and its word stay on one line. */
export function buyerLoyaltyDeal(offer: LoyaltyOffer): string | null {
  const deal = offer.programs[0];
  if (deal === undefined) return null;
  if (deal.kind === "visits") {
    const reward = deal.rewards[0];
    return reward !== undefined && deal.visitsNeeded !== null
      ? `${reward.title} on your ${nth(deal.visitsNeeded)}\u00a0visit`
      : null;
  }
  const nearest = deal.rewards
    .filter((reward) => reward.price !== null)
    .sort((a, b) => Number(a.price) - Number(b.price))[0];
  return nearest === undefined
    ? null
    : `${nearest.title} at ${Number(nearest.price).toLocaleString("en")}\u00a0points`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** YYYY-MM-DD on the host's calendar, never shifted by a zone. */
function dayWords(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${MONTHS[m - 1]}\u00a0${d}${y === new Date().getFullYear() ? "" : `, ${y}`}`;
}

/** The reward they already have and whether it can be used now. Null when they have none. */
export function buyerLoyaltyReward({ mine }: LoyaltyOffer): string[] | null {
  const now =
    mine?.state === "ready"
      ? "Ready to use"
      : mine?.state === "held"
        ? "You’re using a reward"
        : mine?.state !== "not_today"
          ? null
          : mine.reason === "clock_stopped"
            ? "This host is paused"
            : mine.nextOn
              ? `You can use it from ${dayWords(mine.nextOn)}`
              : "Can’t be used today";
  if (now === null) return null;
  return mine?.rewardTitle && mine.state !== "held" ? [mine.rewardTitle, now] : [now];
}

interface Receipt {
  lines: readonly { qty: number; addOn?: true }[];
}

/** People this order or RSVP covers, the buyer included; or the receipt that says. */
export type BuyerLoyaltyConfirmed = { people: number } | { receipt: Receipt | null | undefined };

/** Places an order holds: add-ons aren't people. */
export const placesInReceipt = (receipt: Receipt | null | undefined): number =>
  (receipt?.lines ?? []).reduce((sum, line) => (line.addOn === true ? sum : sum + line.qty), 0);

/** The lines under the title: their own reward or the deal on a page, what to do after buying. */
export function buyerLoyaltyLines(
  offer: LoyaltyOffer,
  confirmed: BuyerLoyaltyConfirmed | null,
): string[] {
  const owned = buyerLoyaltyReward(offer);
  // Nothing to keep from a visit that adds nothing.
  if (!offer.counts) return owned ?? [];
  if (confirmed !== null) {
    const people = "people" in confirmed ? confirmed.people : placesInReceipt(confirmed.receipt);
    return people > 1
      ? [BUYER_LOYALTY_KEEP, BUYER_LOYALTY_FRIENDS]
      : [BUYER_LOYALTY_KEEP];
  }
  if (owned !== null) return owned;
  const deal = buyerLoyaltyDeal(offer);
  return deal === null ? [] : [deal];
}
