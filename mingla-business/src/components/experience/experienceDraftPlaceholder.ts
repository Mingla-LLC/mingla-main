/**
 * issue #3281 — the draft placeholder price, read only by the experience edit
 * route. Kept out of experienceWizardTypes (eager Host web code imports it)
 * and out of experienceWholePrice (the wizard's on-use chunk), so it rides the
 * edit route's own chunk.
 */

import {
  priceMajorToCents,
  UNSHOWN_PRICE_DEFAULT_NAME,
  type ExperiencePriceOptionDraft,
} from "./experienceWizardTypes";

/**
 * issue #3281 — a draft reopened with only the up-front draft's placeholder
 * price (named "Standard" by the server, 0, never sold) shows it as the host's
 * first price with an empty name, so the host names it (and that row is
 * renamed in place) rather than adding their own prices beside a stray
 * "Standard". Anything else (a live experience, a priced or sold row, more
 * than one row) is returned as it is.
 */
export function adoptDraftPlaceholderOption(
  options: readonly ExperiencePriceOptionDraft[],
  isDraft: boolean,
): ExperiencePriceOptionDraft[] {
  if (!isDraft || options.length !== 1) return [...options];
  const only = options[0];
  if (
    only.name.trim() !== UNSHOWN_PRICE_DEFAULT_NAME ||
    priceMajorToCents(only.priceMajor) !== 0 ||
    only.soldCount > 0 ||
    only.ticketTypeId === null
  ) {
    return [...options];
  }
  return [{ ...only, name: "" }];
}
