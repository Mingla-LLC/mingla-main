/**
 * issue #3281 Fix 3 — which experience options the checkout cart lists.
 * Pure, so the rule is tested without mounting the route.
 */

import { seedLineAddOns } from "@mingla/offering-rendering/publicAddOnPicks";
import type { CheckoutAddOnRequest } from "@mingla/offering-rendering/ticketCheckoutContract";

import type { PublicExperienceTicket } from "../../services/publicExperienceService";

/**
 * issue #3281 Fix 3 — the options this checkout lists: every option the
 * reader sends (it drops hidden, disabled and deleted ones), free ones
 * included; the single default ticket only when there are none.
 */
export const experienceCheckoutOptions = (experience: {
  ticket: PublicExperienceTicket | null;
  options?: PublicExperienceTicket[];
}): PublicExperienceTicket[] =>
  Array.isArray(experience.options) && experience.options.length > 0
    ? experience.options
    : experience.ticket !== null
      ? [experience.ticket]
      : [];

/** True when a limited option has no places left. */
export const experienceOptionSoldOut = (option: PublicExperienceTicket): boolean =>
  !option.isUnlimited &&
  (option.ticketsRemaining ?? option.quantityTotal ?? 0) <= 0 &&
  (option.quantityTotal !== null || option.ticketsRemaining !== null);

/**
 * issue #3281 — the cart lines a page with no time picker hands to checkout:
 * one per option with a count (capped at places left), each carrying the
 * add-ons picked under it, fitted to that line. Unknown options are dropped.
 */
export const experienceSeedLines = (
  options: readonly PublicExperienceTicket[],
  counts: Readonly<Record<string, number>>,
  picks: Readonly<Record<string, readonly CheckoutAddOnRequest[]>>,
  lineDates: readonly string[],
): Array<{
  ticketTypeId: string;
  ticketName: string;
  unitPrice: number;
  unitPriceAllIn: number;
  currency: string;
  isFree: boolean;
  quantity: number;
  addOns?: CheckoutAddOnRequest[];
}> => {
  const out: ReturnType<typeof experienceSeedLines> = [];
  for (const option of options) {
    const asked = counts[option.ticketTypeId] ?? 0;
    const cap =
      option.isUnlimited || option.ticketsRemaining === null
        ? asked
        : Math.min(asked, Math.max(0, option.ticketsRemaining));
    if (cap <= 0) continue;
    const addOns = seedLineAddOns(picks[option.ticketTypeId], option.buyerExtras, cap, lineDates);
    out.push({
      ticketTypeId: option.ticketTypeId,
      ticketName: option.name,
      unitPrice: (option.priceCents ?? 0) / 100,
      unitPriceAllIn: option.priceAllInGbp ?? (option.priceCents ?? 0) / 100,
      currency: option.currency ?? "USD",
      isFree: option.isFree,
      quantity: cap,
      ...(addOns !== undefined ? { addOns } : {}),
    });
  }
  return out;
};
