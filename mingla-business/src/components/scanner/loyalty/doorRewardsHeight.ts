/** #5022 — how much of the door card's reward list shows at once. */
export interface DoorRowSize {
  height: number;
  /** From the top of the row to the bottom of its title. */
  title: number;
}

/** Room under a title that stops short of whatever comes next in the row. */
const UNDER_TITLE = 4;

/**
 * Whole rows only. When the next one doesn't fit, its title shows and nothing
 * under it, so it's clear there's more and no button is ever cut in half. The
 * first row always shows whole.
 */
export function doorRewardsHeight(rows: DoorRowSize[], gap: number, most: number): number {
  let used = 0;
  for (const [index, row] of rows.entries()) {
    const next = index === 0 ? row.height : used + gap + row.height;
    if (index > 0 && next > most) return Math.ceil(used + gap + row.title + UNDER_TITLE);
    used = next;
  }
  return Math.ceil(used);
}
