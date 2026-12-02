/**
 * #4677 live support — the Host app staff inbox never takes a chat someone
 * else has just by opening it (the old claim-on-open did, silently).
 *
 *   - "open":            the chat is mine: open it.
 *   - "claim_then_open": nobody has it: claim it (never a takeover), then open.
 *   - "read_only":       another staff member has it: open it to read (staff
 *                        read every support chat); taking it over is the
 *                        explicit "Take over" action, which asks first.
 */
export type StaffOpenPlan = "open" | "claim_then_open" | "read_only";

export function staffOpenPlan(
  ticket: { assigned_staff_id: string | null },
  myUserId: string | null,
): StaffOpenPlan {
  if (myUserId !== null && ticket.assigned_staff_id === myUserId) return "open";
  if (ticket.assigned_staff_id === null) return "claim_then_open";
  return "read_only";
}

/** The per-ticket claim button: "Claim" when nobody has it, "Take over" when someone else does, none when it is mine. */
export function staffClaimLabel(
  ticket: { assigned_staff_id: string | null },
  myUserId: string | null,
): "Claim" | "Take over" | null {
  if (myUserId !== null && ticket.assigned_staff_id === myUserId) return null;
  return ticket.assigned_staff_id === null ? "Claim" : "Take over";
}

/** "Kunle has this. Take over?" */
export function takeOverTitle(holderName: string | null | undefined): string {
  const first = String(holderName ?? "").trim().split(/\s+/)[0];
  return `${first || "Someone else"} has this. Take over?`;
}

/** "Seth has this" / "Someone else has this" (first name only, never an email). */
export function heldByWords(holderName: string | null | undefined): string {
  const first = String(holderName ?? "").trim().split(/\s+/)[0];
  return `${first && !first.includes("@") ? first : "Someone else"} has this`;
}

/**
 * #4677 polish: newest activity first; requests with the same instant
 * tie-break on id (largest first), exactly as Admin's list does on the server
 * (support_ticket_id DESC), so both lists read the same.
 */
export function compareByNewestThenId(
  a: { last_message_at: string; id: string },
  b: { last_message_at: string; id: string },
): number {
  const byTime = (Date.parse(b.last_message_at) || 0) - (Date.parse(a.last_message_at) || 0);
  if (byTime !== 0) return byTime;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

/**
 * #4677 retest P3-4: the staff inbox orders like Admin's Support panel:
 * unclaimed (nobody has it, still open) first, then the ones assigned to
 * you, then everyone else's; newest activity first inside each group.
 */
export function staffQueueOrder<T extends { id: string; assigned_staff_id: string | null; status: string; last_message_at: string }>(
  tickets: readonly T[],
  myUserId: string | null,
): T[] {
  const group = (t: T): number => {
    if (t.assigned_staff_id === null && t.status !== "resolved" && t.status !== "closed") return 0;
    if (myUserId !== null && t.assigned_staff_id === myUserId) return 1;
    return 2;
  };
  return [...tickets].sort(
    (a, b) => group(a) - group(b) || compareByNewestThenId(a, b),
  );
}

/**
 * #4677 retest P3-3: a staff member reading a chat another staff member has
 * reads it only: no Reply and no Internal note until they Take over.
 */
export function staffThreadReadOnly(
  assignedStaffId: string | null | undefined,
  myUserId: string | null,
): boolean {
  return typeof assignedStaffId === "string" && assignedStaffId.length > 0 && assignedStaffId !== myUserId;
}
