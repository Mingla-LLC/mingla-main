/**
 * #4995 — a claim link opened by the account that already holds its pass.
 *
 * Pure: reads the signed-in resolve's ownership fields. An owned link opens the
 * pass or ticket in Purchases (a pending RSVP opens its pending screen there)
 * and never asks for a code; anyone else's link keeps "Is this your ticket?".
 */
import type { PendingClaim } from "../services/attendanceClaimService";

type Ownership = Pick<PendingClaim, "ownedByCaller" | "ownedKind" | "ownedId">;

/** Where an owned link opens; null when the link is not the caller's. */
export function ownedClaimPath(claim: Ownership | null | undefined): string | null {
  if (!claim || claim.ownedByCaller !== true) return null;
  if (
    (claim.ownedKind === "order" || claim.ownedKind === "rsvp") &&
    typeof claim.ownedId === "string" && claim.ownedId.length > 0
  ) {
    return `/purchases/${claim.ownedKind}/${encodeURIComponent(claim.ownedId)}`;
  }
  return "/purchases";
}

export type SignedInClaimLinkOutcome =
  | { action: "open"; path: string }
  | { action: "landed" }
  | { action: "none" };

/**
 * After a signed-in account opens a claim link and the sweep ran: open its own
 * pass, show "Is this your ticket?" only when the sweep found nothing and the
 * pass is not already theirs, else nothing (the sweep's own banner speaks).
 */
export function signedInClaimLinkOutcome(
  claim: (Ownership & { code: string }) | null,
  sweepCount: number | null,
): SignedInClaimLinkOutcome {
  if (claim === null) return { action: "none" };
  const path = ownedClaimPath(claim);
  if (path !== null) return { action: "open", path };
  if (sweepCount === null || sweepCount === 0) return { action: "landed" };
  return { action: "none" };
}
