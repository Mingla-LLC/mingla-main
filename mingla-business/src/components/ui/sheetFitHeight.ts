import { space } from "../../constants/designSystem";

/**
 * #4764 — the ONE way a bottom sheet is sized to its content.
 *
 * A sheet given a fixed pixel height has to add the kit sheet's own chrome:
 * the 24pt handle band (SHEET_TOP_INSET) above the body, and the body's
 * space[6] plus the bottom safe area (Android navigation bar, iPhone home
 * indicator) below it. A hand-rolled sum that left out the safe area hid the
 * last row of Hub's "Manage event" sheet behind the Android navigation bar
 * (Delete draft, Samsung A72, 14 Dec 2026). Measure the body with onLayout and
 * pass the height here. Before it is measured the sheet opens at "full" (never
 * clipped); the Sheet caps any height at 95% of the screen, where it scrolls.
 */
export const SHEET_FIT_CHROME_TOP = 24;

export function sheetFitHeight(contentHeight: number | null, bottomInset: number): number | "full" {
  if (contentHeight === null || !Number.isFinite(contentHeight) || contentHeight <= 0) return "full";
  const inset = Number.isFinite(bottomInset) && bottomInset > 0 ? bottomInset : 0;
  return Math.ceil(SHEET_FIT_CHROME_TOP + contentHeight + space[6] + inset);
}
