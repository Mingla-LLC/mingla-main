/**
 * issue #3281 — on an open-daily experience the buyer can set "How many" per
 * option on the page, then Reserve opens the day → time → party picker. The
 * picker used to start at a party of 2 on the first option and its party size
 * replaced the page's counts, so "1 Adult" on the page became "2 Adults" in the
 * cart. These rules carry the page's counts through: the picker opens on the
 * page's choice, and the cart keeps the page's per-option counts unless the
 * buyer changed the party size in the picker (their latest choice wins).
 */
import type { ExperienceOfferingTicket } from "@mingla/offering-rendering/experienceOfferingTypes";

export type PagePartyCounts = Readonly<Record<string, number>>;

/** The page counts that can seed a party: per-person options with a count. */
export function pagePartyCounts(
  pageCounts: Readonly<Record<string, number>>,
  options: ReadonlyArray<Pick<ExperienceOfferingTicket, "ticketTypeId" | "priceBasis">>,
): PagePartyCounts | undefined {
  const out: Record<string, number> = {};
  for (const option of options) {
    const count = pageCounts[option.ticketTypeId] ?? 0;
    if (!(count > 0)) continue;
    // A group or block option is one booking, not one place per person.
    if (option.priceBasis === "group" || option.priceBasis === "block") return undefined;
    out[option.ticketTypeId] = Math.floor(count);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Where the picker opens: the first counted option and the page's total. */
export function pickerStartFromPage(
  counts: PagePartyCounts | undefined,
  options: ReadonlyArray<Pick<ExperienceOfferingTicket, "ticketTypeId">>,
): { optionId: string; party: number } | undefined {
  if (counts === undefined) return undefined;
  const first = options.find((o) => (counts[o.ticketTypeId] ?? 0) > 0);
  if (first === undefined) return undefined;
  const party = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return { optionId: first.ticketTypeId, party };
}

/**
 * The cart's per-option counts after the picker confirms. The page's counts
 * stand while the buyer kept the picker where the page put it (same option,
 * same party). A party or option the buyer changed in the picker wins, and the
 * cart falls back to that choice.
 */
export function cartCountsAfterPicker(
  counts: PagePartyCounts | undefined,
  start: { optionId: string; party: number } | undefined,
  confirmed: { ticketTypeId?: string; partySize?: number },
): PagePartyCounts | undefined {
  if (counts === undefined || start === undefined) return undefined;
  if (confirmed.partySize !== start.party) return undefined;
  if (confirmed.ticketTypeId !== undefined && confirmed.ticketTypeId !== start.optionId) {
    return undefined;
  }
  return counts;
}
