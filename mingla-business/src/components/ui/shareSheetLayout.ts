/**
 * #4969 — the Host share sheet is one fixed small height from its first frame.
 * No ratio placeholder, no re-snap when rows appear (pixel snaps are > 1 in
 * `sheetSnapHeight.ts`). Showing the QR is the only height change.
 */
/** Handle + header + link row + actions row + status line + home area. */
export const SHARE_SHEET_HEIGHT = 272;
/** Extra height while the QR is open (QR 180 + 16 top + padding). */
export const SHARE_QR_EXTRA = 228;

export function shareSheetSnap(qrOpen: boolean): number {
  return SHARE_SHEET_HEIGHT + (qrOpen ? SHARE_QR_EXTRA : 0);
}
