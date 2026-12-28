import { mintClaimLink } from "./claimLink.ts";
import {
  collapseDaysToRange,
  type ChosenOccurrence,
  resolveChosenOccurrence,
  ticketDaysForOrder,
} from "./chosenOccurrence.ts";
import { formatDateRange, formatMessageTime } from "./messageTime.ts";
import { type OrderMoneyLines, readTicketMoneyLines } from "./orderMoneyLines.ts";

export interface BuyerConfirmationTicket {
  ticketId: string;
  ticketTypeId: string | null;
  ticketName: string;
  status: string;
}

export interface BuyerConfirmationReceipt {
  /** issue #4522 E-8 — `addOn: true` marks an add-on line (not a place). */
  lines: Array<{ qty: number; name: string; amountCents: number; addOn?: true; free?: true }>;
  discountLines: Array<{ label: string; amountCents: number }>;
  feesAndTaxCents: number;
  paidCents: number;
  currency: string;
  dateLine: string | null;
  orderRef: string;
  /** Issue #5022 — the one money shape. Absent when it can't be read. */
  moneyLines?: OrderMoneyLines;
}

/** #3281 3d/3e — who sees a stop's street (experience_stops.address_visibility). */
export type StopAddressVisibility = "public" | "after_booking" | "host_sends";

/** #3281 3d/3e — one stop of an experience booking, as its guest sees it. */
export interface BookedExperienceStop {
  id: string;
  stopOrder: number;
  label: string | null;
  placeName: string | null;
  areaLine: string | null;
  addressVisibility: StopAddressVisibility;
  /** Street and pin: public and after_booking stops only; null for host_sends. */
  address: string | null;
  lat: number | null;
  lng: number | null;
}

/** #3281 3e — the booking's meeting point, for "I'll send it" stops. */
export interface BookedExperienceMeetingPoint {
  state: "not_needed" | "not_sent" | "sent";
  text: string | null;
  sentAt: string | null;
  revision: number | null;
  /** Unsent and the booked start is within 24 hours (or past). */
  dueSoon: boolean;
}

/** #3281 3d/3e — issue_3281_booked_experience_stops, the one booked view. */
export interface BookedExperienceStops {
  orderId: string;
  eventId: string;
  bookedStartAt: string | null;
  stops: BookedExperienceStop[];
  meetingPoint: BookedExperienceMeetingPoint;
}

/** The guest line for an "I'll send it" stop before the meeting point arrives. */
export const EXPERIENCE_HOST_SENDS_MEETING_POINT =
  "Your host will send the meeting point";

export interface BuyerConfirmationPayload {
  buyerContact: { email: string; phoneLast4: string | null };
  receipt: BuyerConfirmationReceipt;
  claim: { shortUrl: string | null; code: string | null };
  attachedToAccount: boolean;
  boughtForSomeoneElse: boolean;
  tickets: BuyerConfirmationTicket[];
  taxAmountCents: number;
  bookedStartAt: string | null;
  /**
   * #3281 3d/3e — the booked view of an experience's stops and meeting point;
   * null for every other offering, and when it could not be read.
   */
  experienceStops: BookedExperienceStops | null;
  /** #3281 3d/3e — true when an experience's stops could not be read. */
  experienceStopsUnavailable: boolean;
}

interface QueryResult<T> {
  data: T | null;
  error: { message?: string } | null;
}

export interface BuyerConfirmationClient {
  // Supabase's recursively generic query builder cannot be expressed here
  // without causing TS2589 in the Edge callers. Results are narrowed below.
  // deno-lint-ignore no-explicit-any
  from(table: string): any;
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
}

/** issue #3281 S4 — the receipt line for an add-on: "Add-on: {name}". */
export function addOnReceiptName(name: string): string {
  return `Add-on: ${name}`;
}

// issue #3281 — decision 8: a confirmation names what was bought. Read apart
// from the receipt, so nothing about this read can block a guest's confirmation.
async function readExtraLines(
  client: BuyerConfirmationClient,
  orderId: string,
  logPrefix: string,
): Promise<Array<{ name: string; qty: number; amountCents: number; addOn: true }>> {
  try {
    const result = (await client
      .from("order_add_on_line_items")
      .select("add_on_name_at_order, quantity, total_cents")
      .eq("order_id", orderId)
      .order("created_at", { ascending: true })) as QueryResult<ExtraRow[]>;
    if (result.error !== null) {
      console.error(`${logPrefix} extras lookup failed`, {
        orderId,
        message: result.error.message,
      });
    }
    if (!Array.isArray(result.data)) return [];
    // issue #3281 S4 — receipts label each one "Add-on: {name}", so a free
    // ticket's receipt shows exactly what was paid for.
    return result.data.map((row) => ({
      name: addOnReceiptName(row.add_on_name_at_order),
      qty: Math.max(Math.round(Number(row.quantity ?? 0)), 0),
      amountCents: safeCents(row.total_cents),
      addOn: true as const,
    }));
  } catch (error) {
    console.error(`${logPrefix} extras lookup failed`, { orderId, error });
    return [];
  }
}

export interface BuyerConfirmationOrderRow {
  buyer_email: string | null;
  buyer_phone_e164: string | null;
  buyer_user_id: string | null;
  purchased_by_user_id: string | null;
  total_cents: number | string | null;
  tax_amount_cents: number | string | null;
  buyer_fees_cents: number | string | null;
  tax_cents: number | string | null;
  buyer_total_cents: number | string | null;
  event_date_id: string | null;
  booked_start_at: string | null;
}

interface TicketRow {
  id: string;
  ticket_type_id: string | null;
  status: string;
  ticket_types:
    | { name?: string | null }
    | Array<{ name?: string | null }>
    | null;
}

interface LineRow {
  quantity: number | string | null;
  unit_price_cents: number | string | null;
  list_unit_price_cents: number | string | null;
  total_cents: number | string | null;
  discount_cents: number | string | null;
  /** #4830 — set on a Buy X, get Y free line (always £0). */
  free_with_line_item_id?: string | null;
  ticket_types:
    | { name?: string | null }
    | Array<{ name?: string | null }>
    | null;
}

interface ExtraRow {
  add_on_name_at_order: string;
  quantity: number | string | null;
  total_cents: number | string | null;
}

interface DiscountRow {
  name_snapshot: string | null;
  amount_minor: number | string | null;
}

function safeCents(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.max(Math.round(parsed), 0) : 0;
}

function joinedName(
  joined: { name?: string | null } | Array<{ name?: string | null }> | null,
  fallback: string,
): string {
  const candidate = Array.isArray(joined) ? joined[0]?.name : joined?.name;
  return typeof candidate === "string" && candidate.trim().length > 0
    ? candidate.trim()
    : fallback;
}

export function buyerPhoneLast4(phoneE164: unknown): string | null {
  if (typeof phoneE164 !== "string") return null;
  const digits = phoneE164.replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

export function compactOrderRef(orderId: string): string {
  return orderId.replaceAll("-", "").slice(0, 8).toUpperCase();
}

export function receiptDateLine(
  occurrence: ChosenOccurrence | readonly ChosenOccurrence[] | null,
): string | null {
  if (Array.isArray(occurrence)) {
    const dates = occurrence
      .map((day) =>
        typeof day.start_at === "string"
          ? (formatMessageTime(day.start_at, day.timezone ?? null)?.date ??
            null)
          : null,
      )
      .filter((date): date is string => date !== null);
    if (dates.length === 0) return null;
    return [...new Set(dates)].join(" + ");
  }
  const singleOccurrence = occurrence as ChosenOccurrence | null;
  if (typeof singleOccurrence?.start_at !== "string") return null;
  const formatted = formatMessageTime(
    singleOccurrence.start_at,
    singleOccurrence.timezone ?? null,
  );
  return formatted === null ? null : `${formatted.date}, ${formatted.time}`;
}

/**
 * issue #4522 E-7 — a trip's dates are its stored calendar dates (UTC
 * midnight, #4420): "Fri 12 Mar 2027 – Tue 16 Mar 2027", never the start
 * instant in the trip zone ("Thu 11 Mar 2027, 7:00 PM" in New York).
 */
export function tripReceiptDateLine(
  occurrence: ChosenOccurrence | null,
): string | null {
  if (typeof occurrence?.start_at !== "string") return null;
  const line = formatDateRange(
    occurrence.start_at,
    typeof occurrence.end_at === "string" ? occurrence.end_at : null,
    "UTC",
  );
  return line.length > 0 ? line : null;
}

async function offeringEventType(
  client: BuyerConfirmationClient,
  eventId: string,
): Promise<string | null> {
  const { data, error } = (await client
    .from("events")
    .select("event_type")
    .eq("id", eventId)
    .maybeSingle()) as QueryResult<{ event_type: string | null }>;
  return error === null && typeof data?.event_type === "string"
    ? data.event_type
    : null;
}

const STOP_VISIBILITIES = new Set(["public", "after_booking", "host_sends"]);

function nullableText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * #3281 3d/3e — narrows the issue_3281_booked_experience_stops answer. A stop
 * whose setting is unknown is treated as "I'll send it" for its street (no
 * street, no pin): fail closed.
 */
export function parseBookedExperienceStops(
  raw: unknown,
): BookedExperienceStops | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const stops = Array.isArray(value.stops) ? value.stops : [];
  const mp = (value.meetingPoint ?? {}) as Record<string, unknown>;
  const state = mp.state === "sent" || mp.state === "not_sent"
    ? mp.state
    : "not_needed";
  return {
    orderId: String(value.orderId ?? ""),
    eventId: String(value.eventId ?? ""),
    bookedStartAt: nullableText(value.bookedStartAt),
    stops: stops
      .filter((stop): stop is Record<string, unknown> =>
        stop !== null && typeof stop === "object" && !Array.isArray(stop)
      )
      .map((stop) => {
        const visibility = STOP_VISIBILITIES.has(String(stop.addressVisibility))
          ? stop.addressVisibility as StopAddressVisibility
          : "host_sends";
        const withheld = visibility === "host_sends";
        return {
          id: String(stop.id ?? ""),
          stopOrder: Number(stop.stopOrder ?? 0),
          label: nullableText(stop.label),
          placeName: nullableText(stop.placeName),
          areaLine: nullableText(stop.areaLine),
          addressVisibility: visibility,
          address: withheld ? null : nullableText(stop.address),
          lat: withheld ? null : nullableNumber(stop.lat),
          lng: withheld ? null : nullableNumber(stop.lng),
        };
      }),
    meetingPoint: {
      state,
      text: state === "sent" ? nullableText(mp.text) : null,
      sentAt: state === "sent" ? nullableText(mp.sentAt) : null,
      revision: state === "sent" && typeof mp.revision === "number"
        ? mp.revision
        : null,
      dueSoon: state === "not_sent" && mp.dueSoon === true,
    },
  };
}

/**
 * #3281 3d/3e release order — true when the database does not have the booked
 * view yet (the 3e migration is not applied): PostgREST's "function not in the
 * schema cache", or Postgres' undefined function naming it.
 */
export function bookedStopsReaderMissing(
  error: { code?: unknown; message?: unknown } | null,
): boolean {
  if (error === null) return false;
  if (error.code === "PGRST202") return true;
  return error.code === "42883" &&
    typeof error.message === "string" &&
    error.message.includes("issue_3281_booked_experience_stops");
}

async function readBookedExperienceStops(
  client: BuyerConfirmationClient,
  orderId: string,
  logPrefix: string,
): Promise<{ stops: BookedExperienceStops | null; unavailable: boolean }> {
  try {
    const { data, error } = await client.rpc(
      "issue_3281_booked_experience_stops",
      { p_order_id: orderId },
    );
    if (bookedStopsReaderMissing(error as { code?: unknown; message?: unknown } | null)) {
      // Before the migrations run no stop can be "I'll send it": the email
      // keeps the experience's own location line (no stop streets) instead
      // of failing every confirmation.
      console.warn(`${logPrefix} experience stops reader not deployed yet`, { orderId });
      return { stops: null, unavailable: false };
    }
    const stops = error === null ? parseBookedExperienceStops(data) : null;
    if (stops === null) {
      console.error(`${logPrefix} experience stops lookup failed`, {
        orderId,
        message: error?.message ?? "experience_stops_missing",
      });
      return { stops: null, unavailable: true };
    }
    return { stops, unavailable: false };
  } catch (error) {
    console.error(`${logPrefix} experience stops lookup failed`, { orderId, error });
    return { stops: null, unavailable: true };
  }
}

/**
 * #3281 3d/3e — the confirmation's one "where" line for an experience: the
 * first stop's street, its place name when it has none, or the "I'll send it"
 * line. Never a street for a host_sends stop.
 */
export function experienceConfirmationPlace(
  booked: BookedExperienceStops | null,
): string | null {
  const first = booked?.stops[0];
  if (!first) return null;
  if (first.addressVisibility === "host_sends") {
    return booked?.meetingPoint.state === "sent" && booked.meetingPoint.text
      ? booked.meetingPoint.text
      : EXPERIENCE_HOST_SENDS_MEETING_POINT;
  }
  return first.address?.trim() || first.placeName?.trim() || null;
}

/**
 * #3281 3d/3e — the email itinerary for an experience with more than one stop:
 * "{place}: {street}" per stop, or "{place}: Your host will send the meeting
 * point" for an "I'll send it" stop.
 */
export function experienceItineraryLines(
  booked: BookedExperienceStops | null,
): string[] {
  if (!booked || booked.stops.length < 2) return [];
  return booked.stops.map((stop, index) => {
    const name = stop.placeName?.trim() || `Stop ${index + 1}`;
    const where = stop.addressVisibility === "host_sends"
      ? (booked.meetingPoint.state === "sent" && booked.meetingPoint.text
        ? `Meeting point: ${booked.meetingPoint.text}`
        : EXPERIENCE_HOST_SENDS_MEETING_POINT)
      : stop.address?.trim() || stop.areaLine?.trim() || "";
    return where ? `${name}: ${where}` : name;
  });
}

function receiptLines(
  rows: readonly LineRow[],
): BuyerConfirmationReceipt["lines"] {
  const grouped = new Map<string, { qty: number; amountCents: number }>();
  // #4830 — free tickets (Buy X, get Y free) get their own £0 line, after
  // the paid lines, and never fold into a paid line's quantity.
  const free = new Map<string, number>();
  for (const row of rows) {
    const name = joinedName(row.ticket_types, "Ticket");
    const qty = Math.max(Math.round(Number(row.quantity ?? 0)), 0);
    if (qty === 0) continue;
    if (typeof row.free_with_line_item_id === "string" && row.free_with_line_item_id.length > 0) {
      free.set(name, (free.get(name) ?? 0) + qty);
      continue;
    }
    const chargedPlusDiscount =
      safeCents(row.total_cents) + safeCents(row.discount_cents);
    const listUnit = safeCents(row.list_unit_price_cents);
    const unit = safeCents(row.unit_price_cents);
    const amountCents =
      chargedPlusDiscount > 0
        ? chargedPlusDiscount
        : (listUnit > 0 ? listUnit : unit) * qty;
    const current = grouped.get(name) ?? { qty: 0, amountCents: 0 };
    current.qty += qty;
    current.amountCents += amountCents;
    grouped.set(name, current);
  }
  return [
    ...[...grouped.entries()].map(([name, value]) => ({ name, ...value })),
    ...[...free.entries()].map(([name, qty]) => ({
      name,
      qty,
      amountCents: 0,
      free: true as const,
    })),
  ];
}

function discountLines(
  rows: readonly DiscountRow[],
): BuyerConfirmationReceipt["discountLines"] {
  const grouped = new Map<string, number>();
  for (const row of rows) {
    const label =
      typeof row.name_snapshot === "string" &&
      row.name_snapshot.trim().length > 0
        ? row.name_snapshot.trim()
        : "Discount";
    grouped.set(label, (grouped.get(label) ?? 0) + safeCents(row.amount_minor));
  }
  return [...grouped.entries()].map(([label, amountCents]) => ({
    label,
    amountCents,
  }));
}

async function masterOccurrence(
  client: BuyerConfirmationClient,
  eventId: string,
): Promise<ChosenOccurrence | null> {
  const { data, error } = (await client
    .from("event_dates")
    .select("id, start_at, end_at, timezone")
    .eq("event_id", eventId)
    .eq("is_master", true)
    .maybeSingle()) as QueryResult<ChosenOccurrence>;
  if (error !== null) return null;
  return data ?? null;
}

export async function buildBuyerConfirmationPayload(
  client: BuyerConfirmationClient,
  input: {
    orderId: string;
    eventId: string;
    currency: string;
    logPrefix: string;
    order?: BuyerConfirmationOrderRow;
  },
): Promise<BuyerConfirmationPayload | null> {
  const { orderId, eventId, currency, logPrefix } = input;
  const orderLookup =
    input.order === undefined
      ? client
          .from("orders")
          .select(
            "buyer_email, buyer_phone_e164, buyer_user_id, purchased_by_user_id, total_cents, tax_amount_cents, buyer_fees_cents, tax_cents, buyer_total_cents, event_date_id, booked_start_at",
          )
          .eq("id", orderId)
          .maybeSingle()
      : Promise.resolve({ data: input.order, error: null });
  const [orderResult, ticketResult, lineResult, discountResult] =
    (await Promise.all([
      orderLookup,
      client
        .from("tickets")
        .select("id, ticket_type_id, status, ticket_types(name)")
        .eq("order_id", orderId)
        .order("created_at", { ascending: true }),
      client
        .from("order_line_items")
        .select(
          "quantity, unit_price_cents, list_unit_price_cents, total_cents, discount_cents, free_with_line_item_id, ticket_types(name)",
        )
        .eq("order_id", orderId)
        .order("id", { ascending: true }),
      client
        .from("order_discount_lines")
        .select("name_snapshot, amount_minor")
        .eq("order_kind", "ticket")
        .eq("order_id", orderId)
        .order("applied_seq", { ascending: true }),
    ])) as [
      QueryResult<BuyerConfirmationOrderRow>,
      QueryResult<TicketRow[]>,
      QueryResult<LineRow[]>,
      QueryResult<DiscountRow[]>,
    ];

  const extraLines = await readExtraLines(client, orderId, logPrefix);
  const moneyLines = await readTicketMoneyLines(client, orderId);

  if (orderResult.error !== null || orderResult.data === null) {
    console.error(`${logPrefix} order receipt lookup failed`, {
      orderId,
      message: orderResult.error?.message ?? "order_missing",
    });
    return null;
  }
  for (const [label, result] of [
    ["tickets", ticketResult],
    ["line items", lineResult],
    ["discount lines", discountResult],
  ] as const) {
    if (result.error !== null) {
      console.error(`${logPrefix} ${label} lookup failed`, {
        orderId,
        message: result.error.message ?? "query_failed",
      });
      return null;
    }
  }

  const order = orderResult.data;
  const chosenDays = await ticketDaysForOrder(client, orderId, logPrefix);
  const chosen =
    collapseDaysToRange(chosenDays ?? []) ??
    (await resolveChosenOccurrence(
      client,
      orderId,
      eventId,
      order.event_date_id,
      logPrefix,
      order.booked_start_at,
    ));
  const occurrence = chosen ?? (await masterOccurrence(client, eventId));
  const eventType = await offeringEventType(client, eventId);
  const trip = eventType === "trip";
  // #3281 3d/3e — an experience booking carries the booked view of its stops.
  const booked = eventType === "experience"
    ? await readBookedExperienceStops(client, orderId, logPrefix)
    : { stops: null, unavailable: false };
  const claim = await mintClaimLink(client, "order", orderId);

  return {
    buyerContact: {
      email: typeof order.buyer_email === "string" ? order.buyer_email : "",
      phoneLast4: buyerPhoneLast4(order.buyer_phone_e164),
    },
    receipt: {
      lines: [...receiptLines(lineResult.data ?? []), ...extraLines],
      discountLines: discountLines(discountResult.data ?? []),
      feesAndTaxCents:
        safeCents(order.buyer_fees_cents) + safeCents(order.tax_cents),
      paidCents:
        order.buyer_total_cents === null
          ? safeCents(order.total_cents) + safeCents(order.tax_amount_cents)
          : safeCents(order.buyer_total_cents),
      currency: currency.trim(),
      dateLine: trip
        ? tripReceiptDateLine(occurrence)
        : chosenDays !== null && chosenDays.length >= 2
          ? receiptDateLine(chosenDays)
          : receiptDateLine(occurrence),
      orderRef: compactOrderRef(orderId),
      ...(moneyLines === null ? {} : { moneyLines }),
    },
    claim: {
      shortUrl: claim?.url ?? null,
      code: claim?.code ?? null,
    },
    attachedToAccount: order.buyer_user_id !== null,
    boughtForSomeoneElse: order.purchased_by_user_id !== null,
    tickets: (ticketResult.data ?? [])
      .map((row) => ({
        ticketId: String(row.id ?? ""),
        ticketTypeId:
          typeof row.ticket_type_id === "string" ? row.ticket_type_id : null,
        ticketName: joinedName(row.ticket_types, "Ticket"),
        status: typeof row.status === "string" ? row.status : "valid",
      }))
      .filter((row) => row.ticketId.length > 0),
    taxAmountCents: safeCents(order.tax_amount_cents),
    bookedStartAt:
      typeof order.booked_start_at === "string" &&
      order.booked_start_at.length > 0
        ? order.booked_start_at
        : null,
    experienceStops: booked.stops,
    experienceStopsUnavailable: booked.unavailable,
  };
}
