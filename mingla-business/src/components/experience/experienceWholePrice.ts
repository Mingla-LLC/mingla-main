/**
 * issue #3281 — the one-price experience helpers only the creator wizard uses
 * (ExperienceCreatorWizard, ExperiencePricingStep): adopting the saved ticket
 * ids, and checking and totalling a paid one-price experience's options. Kept
 * out of experienceWizardTypes, which eager Host web code imports, so they
 * load with the wizard's on-use chunk instead of the boot payload.
 */

import { paidPriceHasMinorUnits } from "../../utils/paidPublishGuards";
import { priceMajorToCents, type ExperiencePriceOptionDraft } from "./experienceWizardTypes";

/**
 * issue #3281 — keep the saved ticket rows' ids on the options on screen.
 *
 * The server answers a create / save with the experience's live ticket rows in
 * the order the options were sent (display_order). An option the server has
 * just written takes that row's id, so the next save edits the same row in
 * place instead of deleting it and making a new one (which would drop every
 * add-on linked to it). The up-front draft is made before any option is named:
 * the server then holds one placeholder row, and the host's first option takes
 * its id, so that row IS the host's first option, renamed on the next save,
 * never a stray "Standard" beside the host's own. Options that already carry
 * an id keep it; extra rows (more rows than options) are ignored.
 */
export function adoptSavedTicketIds(
  options: readonly ExperiencePriceOptionDraft[],
  savedTickets: unknown,
): ExperiencePriceOptionDraft[] {
  if (!Array.isArray(savedTickets) || savedTickets.length === 0) return [...options];
  if (savedTickets.length > options.length) return [...options];
  let changed = false;
  const next = options.map((opt, i) => {
    if (opt.ticketTypeId !== null) return opt;
    const row = savedTickets[i] as { id?: unknown } | null | undefined;
    const id = row !== null && typeof row === "object" ? row.id : undefined;
    if (typeof id !== "string" || id.length === 0) return opt;
    changed = true;
    return { ...opt, ticketTypeId: id };
  });
  return changed ? next : [...options];
}

/**
 * issue #3281 — the amounts of a paid one-price experience, checked in any
 * order. There is at least one option, any option may be free (0 or empty), a
 * typed amount above 0 must be at least one minor unit ("0.004" is no price),
 * and, as the server checks, some option is priced (all at 0 would sell free:
 * the free switch is how a host makes it free). Names and unit fields are
 * checked per option by priceOptionEntryIsValid. The first option is not
 * special: "Kids 0, Adult 5,000" is as valid as "Adult 5,000, Kids 0".
 */
export function wholePriceOptionsValid(
  options: readonly Pick<ExperiencePriceOptionDraft, "priceMajor" | "isHidden">[],
): boolean {
  if (options.length === 0) return false;
  for (const o of options) {
    if (o.isHidden) continue;
    const v = parseFloat(o.priceMajor);
    // #3645 2b: a paid price must round to at least one minor unit (the server's rule).
    if (Number.isFinite(v) && v > 0 && !paidPriceHasMinorUnits(v)) return false;
  }
  return options.some((o) => paidPriceHasMinorUnits(parseFloat(o.priceMajor)));
}

/**
 * issue #3281 — the whole price a paid one-price experience saves
 * (whole_price_cents): what makes it paid for the server's gates (bank,
 * Organiser Terms, experience_price_invalid). The first option's price when it
 * is paid (unchanged); when the first option is free, the saved whole price if
 * an option still costs that, else the lowest paid option. Never 0 while any
 * option is priced, so a free first option cannot make the experience free.
 */
export function wholePriceTotalMajor(
  options: readonly Pick<ExperiencePriceOptionDraft, "priceMajor" | "isHidden">[],
  wholePriceMajor: string,
): number {
  const parse = (s: string): number => {
    const v = parseFloat(s);
    return Number.isFinite(v) && v >= 0 ? v : 0;
  };
  const lead = options[0];
  if (lead === undefined) return parse(wholePriceMajor);
  if (priceMajorToCents(lead.priceMajor) > 0) return parse(lead.priceMajor);
  const pricedCents = (list: readonly { priceMajor: string }[]): number[] =>
    list.map((o) => priceMajorToCents(o.priceMajor)).filter((c) => c > 0);
  const shown = pricedCents(options.filter((o) => !o.isHidden));
  const paid = shown.length > 0 ? shown : pricedCents(options);
  if (paid.length === 0) return 0;
  const saved = priceMajorToCents(wholePriceMajor);
  if (saved > 0 && paid.includes(saved)) return saved / 100;
  return Math.min(...paid) / 100;
}
