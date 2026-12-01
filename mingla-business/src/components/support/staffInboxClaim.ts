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
