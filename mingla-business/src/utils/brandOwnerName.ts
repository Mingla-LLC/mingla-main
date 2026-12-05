/**
 * #4736 D3 — the brand owner's display name for every "only the owner can do
 * this" state (Payments, bank setup, GetPaidSheet), from the team directory.
 */
export function brandOwnerDisplayName(
  members: ReadonlyArray<{ role: string | null; displayName: string | null }> | undefined,
  fallback: string,
): string {
  const owner = members?.find((m) => m.role === "brand_owner" && (m.displayName ?? "").trim().length > 0);
  return owner?.displayName?.trim() ?? fallback;
}

/** "Only Ada can …" — the owner-named denial line. */
export const ownerOnlyPayoutsLine = (owner: string): string =>
  `Only ${owner} can add or change the bank for this brand. Payouts go to the owner's bank. Your sales keep coming in, and the money waits safely until a bank is added.`;
