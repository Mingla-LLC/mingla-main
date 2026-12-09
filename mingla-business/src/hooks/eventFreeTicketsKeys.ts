/**
 * #4830 — React Query keys for the server's free-ticket reads. A leaf module
 * (no imports) so useEventOrders can invalidate these keys without importing
 * useEventFreeTickets, which pulls in AuthContext and would add a require
 * cycle (I-PROPOSED-K).
 */
export const eventFreeTicketsKeys = {
  all: ["event-free-tickets"] as const,
  byEvent: (eventId: string) => [...eventFreeTicketsKeys.all, "event", eventId] as const,
  offerUsage: (eventId: string) => [...eventFreeTicketsKeys.all, "offer-usage", eventId] as const,
  guestCapacity: (eventId: string) =>
    [...eventFreeTicketsKeys.all, "guest-capacity", eventId] as const,
  refundPreview: (orderId: string, linesKey: string) =>
    [...eventFreeTicketsKeys.all, "refund-preview", orderId, linesKey] as const,
};
