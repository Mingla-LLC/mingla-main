/**
 * issue #3281 — the fresh by-slug options onto the shared experience body's
 * contract. One mapper for every option and the headline ticket, so each one
 * carries its add-ons (`buyerExtras`): the screen used to rebuild the options
 * field by field and drop them, and Explorer showed no add-ons at all.
 */
import type {
  ExperienceOfferingData,
  ExperienceOfferingTicket,
} from "@mingla/offering-rendering/experienceOfferingTypes";
import type {
  ConsumerExperienceDetail,
  ConsumerExperienceTicket,
} from "../../hooks/useConsumerExperienceDetail";

export function toExperienceOfferingTicket(
  opt: ConsumerExperienceTicket,
): ExperienceOfferingTicket {
  return {
    ticketTypeId: opt.ticketTypeId,
    name: opt.name,
    priceCents: opt.priceCents,
    priceAllInCents: opt.priceAllInCents,
    salePriceCents: opt.salePriceCents ?? null,
    saleAllInCents: opt.saleAllInCents ?? null,
    saleEndsAt: opt.saleEndsAt ?? null,
    saleName: opt.saleName ?? null,
    saleRemaining: opt.saleRemaining ?? null,
    currency: opt.currency,
    isFree: opt.isFree,
    isUnlimited: opt.isUnlimited,
    ticketsRemaining: opt.ticketsRemaining,
    quantityTotal: opt.quantityTotal,
    ...(opt.buyerExtras !== undefined ? { buyerExtras: opt.buyerExtras } : {}),
    ...(opt.priceBasis !== undefined ? { priceBasis: opt.priceBasis } : {}),
    ...(opt.blockMinutes !== undefined ? { blockMinutes: opt.blockMinutes } : {}),
    ...(opt.minBlocks !== undefined ? { minBlocks: opt.minBlocks } : {}),
    ...(opt.maxBlocks !== undefined ? { maxBlocks: opt.maxBlocks } : {}),
    ...(opt.groupMax !== undefined ? { groupMax: opt.groupMax } : {}),
  };
}

/**
 * Prefer the fresh by-slug options when the public payload emits them; with
 * no options list, the seed's one ticket still takes the fresh ticket's
 * add-ons when it is the same ticket.
 */
export function applyFreshExperienceOptions(
  data: ExperienceOfferingData,
  fresh: Pick<ConsumerExperienceDetail, "options" | "ticket"> | null,
): void {
  if (fresh === null) return;
  if (Array.isArray(fresh.options) && fresh.options.length > 0) {
    data.options = fresh.options.map(toExperienceOfferingTicket);
    if (fresh.ticket != null) {
      data.ticket = toExperienceOfferingTicket(fresh.ticket);
    }
    return;
  }
  if (
    fresh.ticket != null &&
    data.ticket != null &&
    data.ticket.ticketTypeId === fresh.ticket.ticketTypeId &&
    fresh.ticket.buyerExtras !== undefined
  ) {
    data.ticket = { ...data.ticket, buyerExtras: fresh.ticket.buyerExtras };
  }
}

/**
 * issue #3281 — the cart sheet's own ticket read (`usePublicEventTickets`)
 * carries no add-ons, so an add-on picked on the page matched nothing there and
 * `fitExtrasToLine` dropped it without a word: the buyer paid without it. The
 * page already holds each option's add-ons; this hands them to the sheet as its
 * `extrasTickets`, the same way the event screen passes its bundle's tickets.
 * Returns undefined when no ticket has add-ons, so the sheet keeps its own read.
 */
export function cartTicketsWithPageAddOns<T extends { id: string; buyerExtras?: unknown }>(
  tickets: readonly T[] | undefined,
  data: Pick<ExperienceOfferingData, "options" | "ticket">,
): T[] | undefined {
  if (tickets === undefined || tickets.length === 0) return undefined;
  const byId = new Map<string, unknown>();
  for (const option of [...(data.options ?? []), ...(data.ticket != null ? [data.ticket] : [])]) {
    if (option.buyerExtras !== undefined && !byId.has(option.ticketTypeId)) {
      byId.set(option.ticketTypeId, option.buyerExtras);
    }
  }
  if (byId.size === 0) return undefined;
  return tickets.map((ticket) =>
    ticket.buyerExtras === undefined && byId.has(ticket.id)
      ? { ...ticket, buyerExtras: byId.get(ticket.id) }
      : ticket,
  );
}
