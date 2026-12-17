/**
 * #4928 S2 — Finish booking (resume). Loaded on intent by the cart step only when the address
 * carries a resume token, so none of it is in any other checkout's payload.
 */
import { supabase } from "./supabase";

export { rememberResumeWelcome } from "./unfinishedCheckoutTabState";

const FUNCTION_NAME = "unfinished-checkout";

/** A resume link token as the reminder mints it (base64url, 32–200 characters). */
const RESUME_TOKEN_RE = /^[A-Za-z0-9_-]{32,200}$/;

export const isResumeTokenShape = (token: unknown): token is string =>
  typeof token === "string" && RESUME_TOKEN_RE.test(token);

/**
 * What the server hands back for a Finish booking link. Only the cart's ticket ids and quantities,
 * the chosen dates, the details and the host's code: prices and seats are never taken from it.
 */
export type UnfinishedResumeAnswer =
  | {
      kind: "valid";
      eventId: string;
      eventDateId: string | null;
      eventDateIds: string[];
      lines: { ticketTypeId: string; quantity: number }[];
      name: string;
      email: string;
      phone: string;
      discountCode: string | null;
    }
  | { kind: "expired" };

const EXPIRED: UnfinishedResumeAnswer = { kind: "expired" };

const text = (value: unknown, max: number): string =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

/** Reads the edge answer defensively; anything malformed reads as expired. Exported for tests. */
export const parseResumeAnswer = (data: unknown): UnfinishedResumeAnswer => {
  if (data === null || typeof data !== "object") return EXPIRED;
  const answer = data as Record<string, unknown>;
  if (answer.expired !== false || typeof answer.eventId !== "string") return EXPIRED;
  const cart =
    answer.cart !== null && typeof answer.cart === "object"
      ? (answer.cart as Record<string, unknown>)
      : {};
  const rawLines = Array.isArray(cart.lines) ? cart.lines : [];
  const lines: { ticketTypeId: string; quantity: number }[] = [];
  for (const raw of rawLines) {
    if (raw === null || typeof raw !== "object") continue;
    const line = raw as Record<string, unknown>;
    const ticketTypeId = line.ticket_type_id ?? line.ticketTypeId;
    const quantity = Number(line.qty ?? line.quantity);
    if (typeof ticketTypeId !== "string" || ticketTypeId.length === 0) continue;
    if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 100) continue;
    lines.push({ ticketTypeId, quantity });
  }
  if (lines.length === 0) return EXPIRED;
  const rawDates = Array.isArray(cart.event_date_ids) ? cart.event_date_ids : [];
  const code = text(answer.discountCode, 64);
  return {
    kind: "valid",
    eventId: answer.eventId,
    eventDateId: typeof answer.eventDateId === "string" ? answer.eventDateId : null,
    eventDateIds: rawDates.filter((id): id is string => typeof id === "string" && id.length > 0),
    lines,
    name: text(answer.name, 120),
    email: text(answer.email, 254),
    phone: text(answer.phone, 20),
    discountCode: code.length > 0 ? code : null,
  };
};

/**
 * Opens a Finish booking link. Throws on a failed call (the cart step then opens normally, the
 * same as an expired link, so a buyer is never stuck); a bad, used or tampered token is `expired`.
 */
export const resumeUnfinished = async (token: string): Promise<UnfinishedResumeAnswer> => {
  if (!isResumeTokenShape(token)) return EXPIRED;
  const { data, error } = (await supabase.functions.invoke(FUNCTION_NAME, {
    body: { action: "resume", token },
  })) as { data: unknown; error: unknown };
  if (error !== null && error !== undefined) {
    throw new Error("unfinished_resume_failed");
  }
  return parseResumeAnswer(data);
};

/** The public ticket facts the restore needs (a subset of the cart step's TicketStub). */
export interface ResumeTicket {
  id: string;
  visibility: string;
  availableAt: string;
  isUnlimited: boolean;
  capacity: number | null;
  saleEndAt: string | null;
  waitlistEnabled?: boolean;
  maxPurchaseQty?: number | null;
}

export type ResumePlan =
  | {
      kind: "restore";
      lines: { ticketTypeId: string; quantity: number }[];
      eventDateId: string | null;
      eventDateIds: string[];
      buyer: { name: string; email: string; phone: string };
      discountCode: string | null;
      firstName: string | null;
      /**
       * #4928 S3 (carried P3): fewer seats are left than the saved cart asked for, so only what
       * can still be bought was restored (the reminder sender treats fewer-than-the-cart as sold
       * out too). The welcome banner says so.
       */
      trimmed: boolean;
    }
  | { kind: "waitlist"; ticketId: string; name: string; email: string }
  | { kind: "none" };

const ticketOnSale = (ticket: ResumeTicket, nowMs: number): boolean => {
  if (ticket.visibility === "disabled") return false;
  if (!ticket.isUnlimited && (ticket.capacity ?? 0) <= 0) return false;
  if (ticket.saleEndAt !== null) {
    const end = new Date(ticket.saleEndAt).getTime();
    if (Number.isFinite(end) && end <= nowMs) return false;
  }
  return true;
};

/**
 * Decides what a Finish booking link opens, from the server's answer and TODAY's public event:
 *  - restore: the lines still on sale (quantities only; the cart re-quotes every price);
 *  - waitlist: nothing left to buy, but a cart ticket takes a waitlist (name and email carried);
 *  - none: the normal checkout with nothing filled in (expired, tampered, another event's link,
 *    sales closed, or sold out with no waitlist).
 */
export const planResumeRestore = (input: {
  answer: UnfinishedResumeAnswer;
  routeEventId: string;
  tickets: readonly ResumeTicket[];
  occurrenceIds: readonly string[];
  salesOpen: boolean;
  codeParam: string | null;
  nowMs?: number;
}): ResumePlan => {
  const { answer } = input;
  // A link for event A opened on event B's address never fills B with A's details.
  if (answer.kind !== "valid" || answer.eventId !== input.routeEventId) return { kind: "none" };
  if (!input.salesOpen) return { kind: "none" };
  const nowMs = input.nowMs ?? Date.now();
  const byId = new Map(
    input.tickets
      .filter((ticket) => ticket.visibility !== "hidden" && ticket.availableAt !== "door")
      .map((ticket) => [ticket.id, ticket]),
  );
  const inCart = answer.lines
    .map((line) => ({ line, ticket: byId.get(line.ticketTypeId) }))
    .filter(
      (entry): entry is { line: { ticketTypeId: string; quantity: number }; ticket: ResumeTicket } =>
        entry.ticket !== undefined,
    );
  const onSale = inCart.filter((entry) => ticketOnSale(entry.ticket, nowMs));
  if (onSale.length === 0) {
    const waitlist = inCart.find((entry) => entry.ticket.waitlistEnabled === true);
    return waitlist === undefined
      ? { kind: "none" }
      : { kind: "waitlist", ticketId: waitlist.ticket.id, name: answer.name, email: answer.email };
  }
  const known = new Set(input.occurrenceIds);
  const eventDateIds = answer.eventDateIds.filter((id) => known.has(id));
  const eventDateId =
    answer.eventDateId !== null && known.has(answer.eventDateId) ? answer.eventDateId : null;
  const firstName = answer.name.split(/\s+/)[0] ?? "";
  const codeParam = input.codeParam?.trim() ?? "";
  // Only what can still be bought: a ticket with fewer left than the cart asked for keeps the
  // seats that are left (`capacity` is the remaining count on the public event).
  let trimmed = false;
  const lines = onSale.map(({ line, ticket }) => {
    let quantity =
      ticket.maxPurchaseQty != null && ticket.maxPurchaseQty > 0
        ? Math.min(line.quantity, ticket.maxPurchaseQty)
        : line.quantity;
    if (!ticket.isUnlimited && ticket.capacity !== null && ticket.capacity < quantity) {
      quantity = Math.max(0, ticket.capacity);
      trimmed = true;
    }
    return { ticketTypeId: line.ticketTypeId, quantity };
  });
  return {
    kind: "restore",
    lines,
    eventDateId,
    eventDateIds,
    buyer: { name: answer.name, email: answer.email, phone: answer.phone },
    // The host's code attached to this reminder wins; `?code=` from the same link is the fallback.
    discountCode: answer.discountCode ?? (codeParam.length > 0 ? codeParam.slice(0, 64) : null),
    firstName: firstName.length > 0 ? firstName : null,
    trimmed,
  };
};

export const resumeSoldOutCopy = (eventName: string): string =>
  `${eventName} is sold out. Join the waitlist and we'll tell you if seats open up.`;
