/**
 * Desktop web layout constants for the Mingla Host shell.
 *
 * These values are intentionally kept in a plain `.ts` module so regression
 * tests can import them without pulling JSX through the hook test runner.
 */

/**
 * Fixed left rail width on desktop web. #4420: this is the COLLAPSED sidebar
 * (the 80px icon rail used on wizard and full-screen routes).
 */
export const DESKTOP_RAIL_WIDTH = 80;

/**
 * #4420 Graphite Glass — the grouped desktop sidebar at >= 1024px
 * (kit `--size-sidebar`).
 */
export const DESKTOP_SIDEBAR_WIDTH = 248;

/**
 * Compact bezel between persistent desktop chrome and page content.
 */
export const DESKTOP_BEZEL_MARGIN = 12;

/**
 * Breathing room between the browser chrome/top viewport edge and Mingla's
 * desktop top bar.
 */
export const DESKTOP_TOP_INSET = 16;

/**
 * Hub index screens use four equal columns on desktop web so long event,
 * experience, and trip lists scan like an operations board.
 */
export const DESKTOP_HUB_GRID_COLUMNS = 4;

/**
 * #4928 — the narrowest a Hub card may be drawn. DESKTOP_HUB_GRID_COLUMNS is
 * the maximum; the grid uses fewer columns when the content area is narrow.
 */
export const DESKTOP_HUB_CARD_MIN_WIDTH = 320;

// MINGLA-INVARIANT: I-4928-HUB-GRID-FITS-WIDTH | issue #4928 | Hub desktop grids never draw a card narrower than DESKTOP_HUB_CARD_MIN_WIDTH; columns = clamp(floor(width / min), 1, 4).
export function hubGridColumns(containerWidth: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 1;
  const fit = Math.floor(containerWidth / DESKTOP_HUB_CARD_MIN_WIDTH);
  return Math.min(DESKTOP_HUB_GRID_COLUMNS, Math.max(1, fit));
}

/**
 * Desktop wizard rail gives creation flows a navigable left pane while the
 * form stays in a readable column. #4420: the clickable step list is 280 wide
 * (kit `--size-step-list`) and the form column is 720 (was 260 / 1120).
 */
export const DESKTOP_WIZARD_RAIL_WIDTH = 280;
export const DESKTOP_WIZARD_FORM_MAX_WIDTH = 720;
