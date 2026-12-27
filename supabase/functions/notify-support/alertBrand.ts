/**
 * #4931 — which kind a reply's alert is. The kind decides the view it opens: a
 * host's reply opens the staff view, as the outbox's own alert for it does.
 */
export function alertKind(senderIsStaff: boolean): "business.support_message" | "business.support_ticket_reply" {
  return senderIsStaff ? "business.support_message" : "business.support_ticket_reply";
}

/**
 * #4931 — the brand a reply's alert is saved under. It is the brand's row only
 * when the brand's team is told. Mingla support, and a person who asked for
 * themselves, may not be on that brand, and their list would leave the row out.
 */
export function alertBrandId(
  ticket: { visibility?: unknown; brand_id?: unknown },
  senderIsStaff: boolean,
): string | null {
  return senderIsStaff && ticket.visibility === "brand" && typeof ticket.brand_id === "string"
    ? ticket.brand_id
    : null;
}
