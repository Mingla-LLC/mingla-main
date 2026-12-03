/**
 * issue #3281 — only the public trip page (app/t/[brandSlug]/[tripSlug])
 * reads this, so it rides that route's chunk; tripCartPlanChoice is in the
 * Host web boot payload.
 */

/**
 * issue #3281 — the page's Reserve lines with the add-ons picked under each
 * package attached, so checkout opens with them. A package with none picked
 * keeps its line as it was (the `lines` JSON stays byte-identical).
 */
export const withPackageAddOns = <L extends { ticketTypeId: string }>(
  lines: readonly L[],
  picks: Readonly<Record<string, ReadonlyArray<{ addOnId: string; quantity: number }>>>,
): Array<L & { addOns?: ReadonlyArray<{ addOnId: string; quantity: number }> }> =>
  lines.map((line) => {
    const addOns = picks[line.ticketTypeId];
    return addOns !== undefined && addOns.length > 0 ? { ...line, addOns } : line;
  });
