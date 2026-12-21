/**
 * #4969 — the Host share sheet is one fixed small height from its first frame.
 * No ratio placeholder, no re-snap when rows appear (pixel snaps are > 1 in
 * `sheetSnapHeight.ts`). Showing the QR is the only height change.
 */
/**
 * The bottom safe area the original 272 budgeted for (an iPhone home indicator).
 * SheetMobile pads the body by space[6] + the REAL bottom inset, so the sheet
 * height must be content + the real inset, never a constant that assumes this.
 * Android 3-button navigation is 48dp: a fixed 272 pushed the status line under it.
 */
export const SHARE_HOME_AREA_REF = 34;
/** Handle + header + link row + actions row + status line + resting padding, EXCLUDING the bottom safe area. */
export const SHARE_SHEET_BASE = 238;
/** Same total as before on a 34dp inset (iPhone): base + 34. Used for the web path and the loading body. */
export const SHARE_SHEET_HEIGHT = SHARE_SHEET_BASE + SHARE_HOME_AREA_REF;
/** Extra height while the QR is open (QR 180 + 16 top + padding). */
export const SHARE_QR_EXTRA = 228;

export function shareSheetSnap(qrOpen: boolean, bottomInset: number): number {
  const inset = Math.max(0, Math.round(bottomInset));
  return SHARE_SHEET_BASE + inset + (qrOpen ? SHARE_QR_EXTRA : 0);
}
