/**
 * issue #3281 — the legacy guests screen's row pills and banner sentence, as
 * pure rules for the server roster (GuestRosterExperience) and its tests.
 */
import type { PillVariant } from "../components/ui/Pill";
import type { GuestRosterRow } from "../types/guestRoster";
import { PAYMENT_METHOD_PILLS } from "./paymentMethodLabels";

/**
 * issue #3281 — the legacy guests screen's check-in pill, from the server's
 * own counts: "NOT CHECKED IN", "2 OF 3 CHECKED IN", "ALL CHECKED IN", and
 * "CHECKED IN" for a door sale (checked in when it is sold). null when the row
 * holds no live ticket (an RSVP, a refund), as on the legacy screen.
 */
export const rosterCheckInPill = (
  row: Pick<GuestRosterRow, "rosterKey" | "party" | "paymentMethods">,
): { label: string; variant: PillVariant } | null => {
  const live = row.party.activeTickets;
  const checked = Math.min(row.party.checkedIn, live);
  if (live <= 0) return null;
  if (checked === 0) return { label: "NOT CHECKED IN", variant: "draft" };
  if (checked < live) return { label: `${checked} OF ${live} CHECKED IN`, variant: "accent" };
  const doorOnly = row.rosterKey.startsWith("order:") && (row.paymentMethods ?? []).length > 0;
  return { label: doorOnly ? "CHECKED IN" : "ALL CHECKED IN", variant: "info" };
};

/** issue #3281 — the door payment pill ("CASH", "TAP", …); null when online only. */
export const rosterPaymentPill = (row: Pick<GuestRosterRow, "paymentMethods">): string | null => {
  const labels = (row.paymentMethods ?? [])
    .map((method) => PAYMENT_METHOD_PILLS[method])
    .filter((label): label is string => typeof label === "string");
  return labels.length === 0 ? null : labels.join(" · ");
};

/** issue #3827 — the legacy screen's re-add sentence, unchanged. */
export const legacyReAddText = (count: number): string =>
  `${count} ${count === 1 ? "guest" : "guests"} you added before this update ${count === 1 ? "is" : "are"} saved only on this phone and ${count === 1 ? "has" : "have"} no ticket. Re-add them to send real tickets.`;

/**
 * issue #3281 (tester P0-1) — the export toast never presents a short file as
 * complete: the server's omitted count (biz_get_brand_people_export_job) is
 * named when anyone was left out.
 */
export const guestRosterExportReadyMessage = (omitted: unknown): string => {
  const n = typeof omitted === "number" && Number.isInteger(omitted) && omitted > 0 ? omitted : 0;
  return n === 0
    ? "Guest export ready."
    : `Guest export ready. ${n} ${n === 1 ? "guest is" : "guests are"} not in the file.`;
};
