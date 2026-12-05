/**
 * issue #3281 — Explorer's trip cart keeps the add-ons picked on the trip page.
 *
 * The cart's tickets come from `usePublicEventTickets` (ticket_types), which
 * carries no add-ons, so the cart had nothing to fit the page's picks against:
 * a Beach transfer picked on a Lantern Room test trip reached the cart as 0
 * and the subtotal read $0.00. The trip offering read already has each
 * package's add-ons (`buyerExtras`); this hands them to the cart by ticket
 * type id. Tickets that already carry add-ons are left as they are.
 */
export function ticketsWithTripAddOns<T extends { id: string; buyerExtras?: unknown }>(
  tickets: readonly T[] | undefined,
  tiers: ReadonlyArray<{ ticketTypeId: string; buyerExtras?: unknown }>,
): T[] | undefined {
  if (tickets === undefined || tickets.length === 0) return undefined;
  const byId = new Map<string, unknown>();
  for (const tier of tiers) {
    if (tier.buyerExtras !== undefined && !byId.has(tier.ticketTypeId)) {
      byId.set(tier.ticketTypeId, tier.buyerExtras);
    }
  }
  if (byId.size === 0) return undefined;
  return tickets.map((ticket) =>
    ticket.buyerExtras === undefined && byId.has(ticket.id)
      ? { ...ticket, buyerExtras: byId.get(ticket.id) }
      : ticket,
  );
}
