/**
 * issue #3281 Fix 3 — which experience options the checkout cart lists.
 * Pure, so the rule is tested without mounting the route.
 */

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
