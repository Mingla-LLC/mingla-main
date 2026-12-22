/**
 * #4962 / #4972 — People's list-cleaning counts and the per-person bounce note.
 * Split by screen from deliverabilityCopy (which re-exports it) so each screen loads only its
 * own words.
 */
import {
  formatCount,
} from "./deliverabilityTime";

// ---------------------------------------------------------------------------
// 4 · List cleaning: counts, never who
// ---------------------------------------------------------------------------

export const LIST_CELL_CANT_RECEIVE = "Can't receive email";
export const LIST_CELL_OPTED_OUT = "Opted out of email";

export function listHealthExplainer(bounced: number): string {
  return `${formatCount(bounced)} ${bounced === 1 ? "address" : "addresses"} bounced, so Mingla stops emailing ${bounced === 1 ? "it" : "them"} automatically. You can still reach them by text or push.`;
}

export function listHealthGroupLabel(bounced: number, optedOut: number): string {
  return `Email list: ${formatCount(bounced)} can't receive email, ${formatCount(optedOut)} opted out`;
}

export const EMAIL_BOUNCED_DETAIL =
  "Their inbox said this address doesn't exist, so Mingla stopped emailing it. If it was a typo, update the address and email works again.";
