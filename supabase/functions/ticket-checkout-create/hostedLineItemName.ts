/**
 * issue #4557 — what the card payment page calls the line the buyer pays for.
 *
 * The hosted line read `session.eventName`, which no session RPC returns, so
 * every web purchase showed "Tickets — Tickets". The function now reads the
 * event's title once per request (`events.title`) and names the line from the
 * session's own ticket lines:
 *
 * - one ticket type:   "<ticket type> — <event title>"
 * - several types:     "<total quantity> tickets — <event title>"
 * - several dates:      a session line's quantity is units (tickets × dates)
 *                       and carries no per-day split, so a count would be
 *                       wrong ("6 tickets" for 2 tickets × 3 days): a
 *                       multi-type cart over several dates reads
 *                       "Tickets — <event title>" instead.
 * - title missing:     the ticket part alone, or "Tickets" when that is
 *                      unknown too.
 */

export const HOSTED_LINE_ITEM_FALLBACK = "Tickets";

/** Provider product names are short labels: keep ours well inside any limit. */
export const HOSTED_LINE_ITEM_NAME_MAX = 250;

/** The event's title from an `events` row, trimmed; "" when it has none. */
export function eventTitleFromRow(row: unknown): string {
  if (row === null || typeof row !== "object") return "";
  const title = (row as { title?: unknown }).title;
  return typeof title === "string" ? title.trim() : "";
}

/**
 * The ticket part of the line: the one ticket type's name, or
 * "<n> tickets" across several types. Null when the lines say nothing usable.
 */
function ticketPart(sessionLines: unknown, dateCount: number): string | null {
  if (!Array.isArray(sessionLines)) return null;
  const types = new Map<string, string>();
  let totalQuantity = 0;
  for (const raw of sessionLines) {
    if (raw === null || typeof raw !== "object") continue;
    const line = raw as Record<string, unknown>;
    const quantity = Number(line.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) continue;
    const name = typeof line.ticketName === "string"
      ? line.ticketName.trim()
      : "";
    const typeId = typeof line.ticketTypeId === "string" &&
        line.ticketTypeId.length > 0
      ? line.ticketTypeId
      : `name:${name}`;
    if (!types.has(typeId)) types.set(typeId, name);
    totalQuantity += quantity;
  }
  if (types.size === 0) return null;
  if (types.size === 1) {
    const [onlyName] = types.values();
    if (onlyName.length > 0) return onlyName;
  }
  // Units, not tickets as the buyer chose them: no honest number to show.
  if (dateCount > 1) return null;
  return `${totalQuantity} ${totalQuantity === 1 ? "ticket" : "tickets"}`;
}

/** The hosted payment page's line item name (see the file header). */
export function hostedLineItemName(
  eventTitle: string | null | undefined,
  sessionLines: unknown,
  dateCount = 1,
): string {
  const title = typeof eventTitle === "string" ? eventTitle.trim() : "";
  const tickets = ticketPart(sessionLines, dateCount);
  const name = title.length > 0
    ? `${tickets ?? HOSTED_LINE_ITEM_FALLBACK} — ${title}`
    : tickets ?? HOSTED_LINE_ITEM_FALLBACK;
  return name.length <= HOSTED_LINE_ITEM_NAME_MAX
    ? name
    : `${name.slice(0, HOSTED_LINE_ITEM_NAME_MAX - 1)}…`;
}
