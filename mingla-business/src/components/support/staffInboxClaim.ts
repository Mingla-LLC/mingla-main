/**
 * #4734 SC-21 (claim parity with the Admin desk): opening a chat never claims
 * it. Claim is its own action, in the thread's bar. A chat a teammate has
 * reads only until Take over, which asks first (D13).
 */

/** The claim action a staffer has on a ticket: "Claim" when nobody has it, "Take over" when a teammate does, none when it is theirs. */
export function staffClaimLabel(
  ticket: { assigned_staff_id: string | null },
  myUserId: string | null,
): "Claim" | "Take over" | null {
  if (myUserId !== null && ticket.assigned_staff_id === myUserId) return null;
  return ticket.assigned_staff_id === null ? "Claim" : "Take over";
}

/** #4734 SC-18: the queue's owner chips (Admin's Mine / Unclaimed / everything). */
export type SupportOwnerFilter = "mine" | "unassigned" | "all";
/** #4734 SC-18: the status switch (design 05: Open, Pending, Resolved). */
export type SupportStatusFilter = "open" | "pending" | "resolved";

const STATUS_GROUP: Record<string, SupportStatusFilter> = {
  new: "open",
  open: "open",
  pending: "pending",
  resolved: "resolved",
  closed: "resolved",
};

export function supportStatusGroup(status: string): SupportStatusFilter {
  return STATUS_GROUP[status] ?? "open";
}

/** Still being worked: not resolved and not closed. */
export function supportTicketActive(status: string): boolean {
  return status !== "resolved" && status !== "closed";
}

/** #4734 D8: the needs-reply dot: the host spoke last on a chat still being worked. */
export function supportNeedsReply(ticket: { last_sender_kind: string | null; status: string }): boolean {
  return ticket.last_sender_kind === "customer" && supportTicketActive(ticket.status);
}

/**
 * #4734 SC-18 / SC-21: the counts the Admin desk shows. Mine and Unassigned
 * count chats still being worked; the Support tab's own count is Unassigned.
 */
export function supportQueueCounts(
  tickets: readonly { assigned_staff_id: string | null; status: string }[],
  myUserId: string | null,
): { mine: number; unassigned: number; all: number } {
  let mine = 0;
  let unassigned = 0;
  let all = 0;
  for (const t of tickets) {
    if (!supportTicketActive(t.status)) continue;
    all += 1;
    if (t.assigned_staff_id === null) unassigned += 1;
    else if (myUserId !== null && t.assigned_staff_id === myUserId) mine += 1;
  }
  return { mine, unassigned, all };
}

/** The rows a filter pair shows, in the Admin desk's order (staffQueueOrder). */
export function filterSupportQueue<T extends { id: string; assigned_staff_id: string | null; status: string; last_message_at: string }>(
  tickets: readonly T[],
  filter: { owner: SupportOwnerFilter; status: SupportStatusFilter },
  myUserId: string | null,
): T[] {
  const shown = tickets.filter((t) => {
    if (supportStatusGroup(t.status) !== filter.status) return false;
    if (filter.owner === "mine") return myUserId !== null && t.assigned_staff_id === myUserId;
    if (filter.owner === "unassigned") return t.assigned_staff_id === null;
    return true;
  });
  return staffQueueOrder(shown, myUserId);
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

/**
 * #4734 SC-21: the staff thread's claim state. "claim": nobody has it and it
 * is still being worked (bar with Claim; the reply box stays open, D11).
 * "mine": it is yours. "teammate": someone else has it (read only until Take
 * over, D13). "none": resolved or closed and nobody has it.
 */
export function staffClaimBar(
  holderId: string | null | undefined,
  myUserId: string | null,
  status: string,
): "claim" | "mine" | "teammate" | "none" {
  if (typeof holderId === "string" && holderId.length > 0) {
    return holderId === myUserId ? "mine" : "teammate";
  }
  return supportTicketActive(status) ? "claim" : "none";
}
