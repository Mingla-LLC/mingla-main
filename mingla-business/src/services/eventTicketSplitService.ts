import { supabase } from "./supabase";

/**
 * Issue #4830 — the server's per-ticket split of valid tickets into paid and
 * free (issue_4830_event_ticket_split, order managers only). The Host shows
 * "N paid, M free" from these numbers and never derives them from lines.
 */
export interface EventTicketSplit {
  paidQty: number;
  freeQty: number;
  freeOutsideCapacityQty: number;
  paidNetCents: number;
}

const whole = (value: unknown): number => {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
};

export const fetchEventTicketSplit = async (
  eventId: string,
): Promise<Map<string, EventTicketSplit>> => {
  const { data, error } = await supabase.rpc("issue_4830_event_ticket_split", {
    p_event_id: eventId,
  });
  if (error !== null) throw new Error(error.message);
  const map = new Map<string, EventTicketSplit>();
  for (const row of (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>) {
    if (typeof row.ticket_type_id !== "string") continue;
    map.set(row.ticket_type_id, {
      paidQty: whole(row.paid_qty),
      freeQty: whole(row.free_qty),
      freeOutsideCapacityQty: whole(row.free_outside_capacity_qty),
      paidNetCents: whole(row.paid_net_cents),
    });
  }
  return map;
};

/** "2 paid, 1 free" — only when the server reports free tickets. */
export const paidFreeLine = (split: EventTicketSplit | null | undefined): string | null =>
  split == null || split.freeQty === 0 ? null : `${split.paidQty} paid, ${split.freeQty} free`;
