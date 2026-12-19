import { supabase } from "./supabase";
import type {
  OrderMeetingPoint,
  OrderRecord,
  OrderSource,
  RefundRecord,
} from "../store/orderStore";
import { reportNonFatal } from "../diagnostics/reportNonFatal";
import {
  assertOrderCurrencyForMoney,
  assertRefundCurrencyForMoney,
  orderCurrencyOrNull,
  OrderCurrencyContractError,
} from "../utils/orderCurrencyContract";

// #4830 page-size pass — the pure aggregates over loaded orders (sold counts,
// revenue, activity, lookups) live in eventOrdersAggregates.ts, which screens
// import directly. This file keeps the server read and row mapping, which
// useEventOrders loads on first use, so it stays out of the eager web
// __common chunk. Re-exported so existing callers and tests keep one path.
export * from "./eventOrdersAggregates";

// ORCH-0787: Order shape now includes server-truth refunds + line-level refund accounting
// + cancellation columns. The hardcoded `refunds: []` stub is gone.

interface OrderLineItemRow {
  id: string;
  ticket_type_id: string;
  quantity: number;
  unit_price_cents: number;
  list_unit_price_cents?: number | null;
  discount_cents?: number | null;
  total_cents: number;
  /** #4830: set on a free line (the paid line it came with); null otherwise. */
  free_with_line_item_id?: string | null;
  ticket_types: { name: string; is_free: boolean } | null;
}

interface RefundLineItemRow {
  order_line_item_id: string;
  ticket_type_id: string;
  quantity: number;
  amount_cents: number;
}

export interface RefundRow {
  id: string;
  amount_cents: number;
  currency: string | null;
  reason: string | null;
  status: string;
  processed_at: string | null;
  created_at: string;
  stripe_refund_id: string | null;
  application_fee_refunded_cents: number | null;
  application_fee_refund_status: RefundRecord["applicationFeeRefundStatus"];
  refund_line_items: RefundLineItemRow[];
}

interface MeetingPointRow {
  meeting_point: string | null;
  sent_at: string | null;
  revision: number | null;
}

/** issue #3281 3e — the embedded meeting point, or null when none was sent. */
export const meetingPointFromRow = (
  embed: OrderRow["experience_meeting_points"],
): OrderMeetingPoint | null => {
  const row = Array.isArray(embed) ? embed[0] : embed;
  if (row === null || row === undefined) return null;
  if (typeof row.meeting_point !== "string" || row.meeting_point.trim().length === 0) return null;
  return {
    text: row.meeting_point,
    sentAt: typeof row.sent_at === "string" ? row.sent_at : "",
    revision: typeof row.revision === "number" ? row.revision : 1,
  };
};

export interface OrderRow {
  id: string;
  event_id: string;
  buyer_email: string | null;
  buyer_name: string | null;
  buyer_phone_e164: string | null;
  buyer_phone: string | null;
  total_cents: number;
  list_subtotal_cents?: number | null;
  net_subtotal_cents?: number | null;
  discount_cents?: number | null;
  buyer_fees_cents?: number | null;
  tax_cents?: number | null;
  buyer_total_cents?: number | null;
  currency: string | null;
  payment_method: string;
  /** issue #4271 — set on every door sale, including card money at the door. */
  door_payment_method?: string | null;
  /** #4830 — the provider-reported instrument (Stripe PM type / Paystack channel). */
  stripe_payment_method_type?: string | null;
  payment_status: string;
  confirmed_at: string | null;
  booked_start_at?: string | null;
  /** issue #3281 3e — one row per order (PK); PostgREST may return an object or a list. */
  experience_meeting_points?:
    | MeetingPointRow
    | MeetingPointRow[]
    | null;
  created_at: string;
  // ORCH-0787 cancellation columns
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancellation_reason: string | null;
  refunded_amount_cents: number;
  stripe_application_fee_amount_cents: number | null;
  // ORCH-1006 — canonical per-order money split (jsonb). NULL on legacy orders.
  pricing_breakdown: unknown | null;
  // issue #3827 — guest-list (comp) fields. Optional: older fixtures omit them.
  source?: string | null;
  comp_reason?: string | null;
  comp_party_lead_order_id?: string | null;
  party_lead_name?: string | null;
  ticket_link_id?: string | null;
  ticket_link_signup_id?: string | null;
  ticket_type_links?: { label: string } | { label: string }[] | null;
  events: { brand_id: null | string } | null;
  order_line_items: OrderLineItemRow[];
  /** issue #2160 — each pass of this order and the days it admits. */
  tickets?: Array<{
    id: string;
    /** issue #3313 — lets the organiser count sold places per night per ticket type. */
    ticket_type_id?: string | null;
    /** issue #3281 — people admitted by this pass (couple/group tickets > 1). */
    admits_count?: number | null;
    status: string | null;
    used_at: string | null;
    ticket_event_dates?: Array<{ event_date_id: string }> | null;
  }> | null;
  refunds: RefundRow[];
}

// ORCH-0787: split the conflated 'failed' → 'cancelled' mapping per I-PROPOSED-(new)
// ORDER-CANCELLED-VS-FAILED-SEPARATION. 'failed' is a Stripe gateway failure (rare for
// finalized orders — pre-finalization failures live in ticket_checkout_sessions). 'cancelled'
// is intentional organiser cancellation via biz_cancel_order. OrderStatus does not include
// 'failed' today (orderStore.ts:56-60 union); we map failed orders to 'cancelled' status
// at the surface level only for visibility — they remain DB-distinct via payment_status.
// TODO ORCH-0788 / follow-up: extend OrderStatus union with 'failed' once UI is ready.
const statusFromPayment = (status: string): OrderRecord["status"] => {
  if (status === "refunded") return "refunded_full";
  if (status === "partial_refund") return "refunded_partial";
  if (status === "cancelled") return "cancelled";
  // 'failed' orders are gateway failures that finalized into the orders table. Today the
  // orders list filters won't surface them; if they appear, surface as paid (default) and
  // rely on the next ORCH to add explicit Failed visibility. Tickets are still 'valid' for
  // failed orders so scanner gates remain correct.
  if (status === "failed") return "paid";
  return "paid";
};

const mapRefundRow = (row: RefundRow): RefundRecord => {
  const amountMajor = row.amount_cents / 100;
  return {
    id: row.id,
    orderId: "", // populated by caller
    amountGbp: amountMajor,
    amount: amountMajor,
    currency: orderCurrencyOrNull(row.currency),
    reason: row.reason ?? "",
    refundedAt: row.processed_at ?? row.created_at,
    lines: (row.refund_line_items ?? []).map((rli) => ({
      ticketTypeId: rli.ticket_type_id,
      quantity: rli.quantity,
      amountGbp: rli.amount_cents / 100,
      amount: rli.amount_cents / 100,
    })),
    applicationFeeRefundedCents: row.application_fee_refunded_cents,
    applicationFeeRefundStatus: row.application_fee_refund_status,
  };
};

/**
 * #4830 — the instrument the provider reported. `card_present` (Tap to Pay)
 * is a card; unknown values read "other" (shown as Card); null stays null.
 */
export const paymentInstrumentFromRow = (
  type: string | null | undefined,
): OrderRecord["paymentInstrument"] => {
  if (type === null || type === undefined || type === "") return null;
  if (type === "card_present") return "card";
  return type === "card" ||
    type === "bank_transfer" ||
    type === "bank" ||
    type === "ussd" ||
    type === "direct_debit"
    ? type
    : "other";
};

export const paymentMethodFromRow = (
  method: string,
  doorMethod?: string | null,
): OrderRecord["paymentMethod"] => {
  // issue #4271 — card money taken at the door is an online-rail order; its
  // door method (Buyer's phone / Tap to Pay) is what the host recognises.
  if (doorMethod === "pay_code" || doorMethod === "tap_to_pay") return doorMethod;
  if (method === "online_card") return "card";
  if (method === "apple_pay" || method === "google_pay" || method === "free") return method;
  if (method === "card_reader" || method === "cash" || method === "manual") {
    return method;
  }
  return "card";
};

// ORCH-1006 — safely extract the brand-absorbed split from orders.pricing_breakdown.
// Returns undefined for legacy/NULL/malformed breakdowns (Surface 5 then omits
// the line rather than showing a misleading £0.00).
const parseAbsorbedCents = (
  breakdown: unknown,
): OrderRecord["absorbedCostsCents"] => {
  if (typeof breakdown !== "object" || breakdown === null) return undefined;
  const absorbed = (breakdown as { absorbed?: unknown }).absorbed;
  if (typeof absorbed !== "object" || absorbed === null) return undefined;
  const a = absorbed as Record<string, unknown>;
  const num = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) ? v : 0;
  return {
    taxCents: num(a.tax_cents),
    miglaFeeCents: num(a.mingla_fee_cents),
    serviceFeeCents: num(a.service_fee_cents),
  };
};

/**
 * issue #3281 3e — the meeting point embed. It names a table the 3e migration
 * creates, so it is kept apart: if the web runs before that migration (release
 * order), PostgREST refuses the whole read with PGRST200 and the orders list
 * would not load at all.
 */
const ORDERS_MEETING_POINT_EMBED = `
      experience_meeting_points ( meeting_point, sent_at, revision ),`;

/** True when PostgREST does not know the meeting point table yet (PGRST200). */
export const meetingPointEmbedMissing = (
  error: { code?: unknown; message?: unknown; details?: unknown } | null,
): boolean =>
  error !== null &&
  error.code === "PGRST200" &&
  `${String(error.message ?? "")} ${String(error.details ?? "")}`.includes(
    "experience_meeting_points",
  );

const ORDERS_SELECT_HEAD = `
      id,
      event_id,
      buyer_email,
      buyer_name,
      buyer_phone,
      buyer_phone_e164,
      total_cents,
      list_subtotal_cents,
      net_subtotal_cents,
      discount_cents,
      buyer_fees_cents,
      tax_cents,
      buyer_total_cents,
      currency,
      payment_method,
      door_payment_method,
      stripe_payment_method_type,
      payment_status,
      confirmed_at,
      booked_start_at,`;
const ORDERS_SELECT_TAIL = `
      created_at,
      cancelled_at,
      cancelled_by,
      cancellation_reason,
      refunded_amount_cents,
      stripe_application_fee_amount_cents,
      pricing_breakdown,
      source,
      comp_reason,
      comp_party_lead_order_id,
      ticket_link_id,
      ticket_link_signup_id,
      ticket_type_links ( label ),
      party_lead_name:metadata->>party_lead_name,
      events!inner ( brand_id ),
      tickets (
        id,
        ticket_type_id,
        admits_count,
        status,
        used_at,
        ticket_event_dates ( event_date_id )
      ),
      order_line_items (
        id,
        ticket_type_id,
        quantity,
        unit_price_cents,
        list_unit_price_cents,
        discount_cents,
        total_cents,
        free_with_line_item_id,
        ticket_types (name, is_free)
      ),
      refunds (
        id,
        amount_cents,
        currency,
        reason,
        status,
        processed_at,
        created_at,
        stripe_refund_id,
        application_fee_refunded_cents,
        application_fee_refund_status,
        refund_line_items (
          order_line_item_id,
          ticket_type_id,
          quantity,
          amount_cents
        )
      )
    `;

const selectEventOrders = async (
  eventId: string,
  withMeetingPoint: boolean,
): Promise<{
  data: unknown;
  error: { code?: string; message: string; details?: string } | null;
}> => {
  const columns: string = `${ORDERS_SELECT_HEAD}${
    withMeetingPoint ? ORDERS_MEETING_POINT_EMBED : ""
  }${ORDERS_SELECT_TAIL}`;
  return supabase
    .from("orders")
    .select(columns)
    .eq("event_id", eventId)
    .order("created_at", { ascending: false });
};

/**
 * issue #4943 — the Host order list reads one event's orders through
 * `biz_event_orders_page`, which checks brand access ONCE and returns the same
 * rows and embeds this file's select used to (row security re-ran per order,
 * ticket, line and refund, about 60 times the plain read on a busy event). It
 * pages newest first on (created_at, id); every page is read so the screens'
 * totals stay whole. The realtime refetch (#4888 ordersFeed) invalidates
 * eventOrdersKeys.detail, which lands here, so its coalescing is unchanged.
 */
export const EVENT_ORDERS_PAGE_RPC = "biz_event_orders_page";
/** The server's page cap (the RPC clamps to 200). */
export const EVENT_ORDERS_PAGE_SIZE = 200;
/** 250 pages x 200 = 50,000 orders; past that, fail loudly instead of a short list. */
export const EVENT_ORDERS_MAX_PAGES = 250;

/** True when PostgREST does not know the RPC yet (its migration is not applied). */
export const eventOrdersRpcMissing = (
  error: { code?: unknown } | null,
): boolean => error !== null && error.code === "PGRST202";

/**
 * Every page of the event's orders, in the PostgREST row shape; `null` when
 * the RPC does not exist yet (release order: the select below still works).
 */
export const readEventOrderRowsByPage = async (
  eventId: string,
): Promise<OrderRow[] | null> => {
  const rows: OrderRow[] = [];
  let cursor: { createdAt: string; id: string } | null = null;
  for (let page = 0; page < EVENT_ORDERS_MAX_PAGES; page += 1) {
    const {
      data,
      error,
    }: { data: unknown; error: { code?: string; message: string } | null } =
      await supabase.rpc(EVENT_ORDERS_PAGE_RPC, {
      p_event_id: eventId,
      p_limit: EVENT_ORDERS_PAGE_SIZE,
      p_before_created_at: cursor?.createdAt ?? null,
      p_before_id: cursor?.id ?? null,
    });
    if (error) {
      if (page === 0 && eventOrdersRpcMissing(error)) return null;
      throw error;
    }
    const pageRows: OrderRow[] = ((data ?? []) as ({ order_row?: unknown } | null)[])
      .map((row) => row?.order_row)
      .filter((row): row is OrderRow => typeof row === "object" && row !== null);
    rows.push(...pageRows);
    if (pageRows.length < EVENT_ORDERS_PAGE_SIZE) return rows;
    const last: OrderRow = pageRows[pageRows.length - 1];
    cursor = { createdAt: last.created_at, id: last.id };
  }
  throw new Error("event_orders_page_overflow");
};

const mapOrThrow = (rows: OrderRow[], eventId: string): OrderRecord[] => {
  try {
    return mapEventOrderRows(rows);
  } catch (caught) {
    if (caught instanceof OrderCurrencyContractError) {
      reportNonFatal("event-orders.currency-contract", caught, {
        feature: "event-orders",
        code: caught.code,
        eventId,
      });
    }
    throw caught;
  }
};

export const fetchEventOrders = async (
  eventId: string,
): Promise<OrderRecord[]> => {
  const paged = await readEventOrderRowsByPage(eventId);
  if (paged !== null) return mapOrThrow(paged, eventId);
  reportNonFatal(
    "event-orders.page-rpc-missing",
    new Error("biz_event_orders_page missing"),
    { feature: "event-orders", eventId },
  );
  return fetchEventOrdersBySelect(eventId);
};

/**
 * The pre-#4943 read (row security per row). Kept only as the release-order
 * fallback while the RPC's migration is not applied.
 */
export const fetchEventOrdersBySelect = async (
  eventId: string,
): Promise<OrderRecord[]> => {
  // ORCH-0787: select includes refunds + refund_line_items (joined) for server-truth refund state.
  // Also pulls orders.cancelled_at + cancellation_reason + refunded_amount_cents cache.
  let { data, error } = await selectEventOrders(eventId, true);
  if (meetingPointEmbedMissing(error)) {
    // Release order: the list still loads, with no meeting points to show.
    reportNonFatal("event-orders.meeting-point-embed-missing", error, {
      feature: "event-orders",
      eventId,
    });
    ({ data, error } = await selectEventOrders(eventId, false));
  }

  if (error) throw error;

  return mapOrThrow((data ?? []) as unknown as OrderRow[], eventId);
};

const validateOrderRowCurrency = (order: OrderRow): void => {
  const orderCurrency = orderCurrencyOrNull(order.currency);
  const succeededRefunds = (order.refunds ?? []).filter(
    (refund) => refund.status === "succeeded",
  );
  const hasOrderMoney =
    order.total_cents > 0 ||
    (order.refunded_amount_cents ?? 0) > 0 ||
    order.order_line_items.some(
      (line) => line.unit_price_cents > 0 || line.total_cents > 0,
    );
  assertOrderCurrencyForMoney(orderCurrency, hasOrderMoney);
  for (const refund of succeededRefunds) {
    assertRefundCurrencyForMoney(
      orderCurrency,
      orderCurrencyOrNull(refund.currency),
      refund.amount_cents > 0,
    );
  }
};

const KNOWN_SOURCES: readonly OrderSource[] = [
  "online_checkout",
  "door_sale",
  "manual_import",
  "legacy",
  "comp",
];
let reportedUnknownSource = false;

// issue #3827 — an absent source is a pre-#3827 fixture or persisted record
// and reads as a sale; an unknown value maps to "legacy" and is reported once.
const sourceFromRow = (source: string | null | undefined): OrderSource => {
  if (source === null || source === undefined) return "online_checkout";
  if ((KNOWN_SOURCES as readonly string[]).includes(source)) return source as OrderSource;
  if (!reportedUnknownSource) {
    reportedUnknownSource = true;
    reportNonFatal("event-orders.unknown-source", new Error("unknown order source"), {
      feature: "event-orders",
      source,
    });
  }
  return "legacy";
};

export const mapEventOrderRows = (rows: OrderRow[]): OrderRecord[] => {
  for (const order of rows) validateOrderRowCurrency(order);

  return rows.map((order) => {
    // ORCH-0787: filter refunds to status='succeeded' for the visible refund ledger.
    // Pending/failed refunds do not appear in the UI (they exist for reconciliation only).
    const succeededRefunds = (order.refunds ?? []).filter((r) => r.status === "succeeded");
    const orderCurrency = orderCurrencyOrNull(order.currency);
    const ticketLinkJoin = Array.isArray(order.ticket_type_links)
      ? order.ticket_type_links[0] ?? null
      : order.ticket_type_links ?? null;

    // Build per-line refund accounting from refund_line_items across succeeded refunds.
    const refundedQtyByLine: Record<string, number> = {};
    const refundedAmountByLine: Record<string, number> = {};
    for (const refund of succeededRefunds) {
      for (const rli of refund.refund_line_items ?? []) {
        refundedQtyByLine[rli.order_line_item_id] =
          (refundedQtyByLine[rli.order_line_item_id] ?? 0) + rli.quantity;
        refundedAmountByLine[rli.order_line_item_id] =
          (refundedAmountByLine[rli.order_line_item_id] ?? 0) + rli.amount_cents;
      }
    }

    const refundedAmountMajor = (order.refunded_amount_cents ?? 0) / 100;

    return {
      id: order.id,
      eventId: order.event_id,
      brandId: order.events?.brand_id ?? "",
      buyer: {
        name: order.buyer_name ?? "Anonymous",
        email: order.buyer_email ?? "",
        phone: order.buyer_phone_e164 ?? order.buyer_phone ?? "",
        marketingOptIn: false,
      },
      // issue #2160 — the days each pass of this order admits. EMPTY on every
      // pre-#2160 order and every single-date event, which is what "not
      // day-scoped" means: that pass is valid on any occurrence.
      ticketDays: (order.tickets ?? []).map((ticket) => ({
        ticketId: ticket.id,
        ticketTypeId: ticket.ticket_type_id ?? null,
        admitsCount: ticket.admits_count,
        eventDateIds: (ticket.ticket_event_dates ?? []).map(
          (link) => link.event_date_id,
        ),
        status: ticket.status ?? "valid",
        usedAt: ticket.used_at,
      })),
      ...(order.booked_start_at !== null &&
      order.booked_start_at !== undefined &&
      order.booked_start_at.length > 0
        ? { bookedStartAt: order.booked_start_at }
        : {}),
      ...((): { meetingPoint?: OrderMeetingPoint } => {
        const meetingPoint = meetingPointFromRow(order.experience_meeting_points);
        return meetingPoint === null ? {} : { meetingPoint };
      })(),
      lines: order.order_line_items.map((line) => {
        const refundedQty = refundedQtyByLine[line.id] ?? 0;
        const refundedAmountCents = refundedAmountByLine[line.id] ?? 0;
        return {
          orderLineItemId: line.id,
          ticketTypeId: line.ticket_type_id,
          ticketNameAtPurchase: line.ticket_types?.name ?? "Ticket",
          unitPriceGbpAtPurchase: line.unit_price_cents / 100,
          listUnitPriceGbpAtPurchase:
            (line.list_unit_price_cents ?? line.unit_price_cents) / 100,
          discountCents: line.discount_cents ?? 0,
          unitPriceAtPurchase: line.unit_price_cents / 100,
          // #4830 — decided per line: a free line from an offer is free even
          // though its ticket type is priced.
          isFreeAtPurchase:
            (line.free_with_line_item_id ?? null) !== null ||
            (line.ticket_types?.is_free ?? line.unit_price_cents === 0),
          freeWithOrderLineItemId: line.free_with_line_item_id ?? null,
          lineTotalCents: line.total_cents,
          quantity: line.quantity,
          refundedQuantity: refundedQty,
          refundedAmountGbp: refundedAmountCents / 100,
          refundedAmount: refundedAmountCents / 100,
        };
      }),
      totalGbpAtPurchase: order.total_cents / 100,
      totalAtPurchase: order.total_cents / 100,
      totalCents: order.total_cents,
      listSubtotalCents: order.list_subtotal_cents ?? undefined,
      netSubtotalCents: order.net_subtotal_cents ?? undefined,
      discountCents: order.discount_cents ?? 0,
      buyerFeesCents: order.buyer_fees_cents ?? 0,
      taxCents: order.tax_cents ?? 0,
      buyerTotalCents: order.buyer_total_cents ?? order.total_cents,
      currency: orderCurrency,
      paymentMethod:
        order.total_cents === 0 &&
        order.order_line_items.every((line) => line.total_cents === 0)
          ? "free"
          : paymentMethodFromRow(order.payment_method, order.door_payment_method),
      paymentInstrument: paymentInstrumentFromRow(order.stripe_payment_method_type),
      paidAt: order.confirmed_at ?? order.created_at,
      status: statusFromPayment(order.payment_status),
      refundedAmountGbp: refundedAmountMajor,
      refundedAmount: refundedAmountMajor,
      refundedAmountCents: order.refunded_amount_cents ?? 0,
      // ORCH-0796 HOTFIX: orders.application_fee_amount_cents was defined in
      // migration 20260515000013 but never landed in prod; only the
      // stripe_application_fee_amount_cents (webhook-confirmed) column exists.
      // The moneySummary fallback chain stays as defensive code in case the
      // column gets added in a future migration.
      stripeApplicationFeeAmountCents: order.stripe_application_fee_amount_cents,
      absorbedCostsCents: parseAbsorbedCents(order.pricing_breakdown),
      refunds: succeededRefunds.map((row) => ({
        ...mapRefundRow(row),
        orderId: order.id,
      })),
      // ORCH-0787: cancelled_at is the canonical column. Failed payments are NOT mapped to cancelled.
      cancelledAt: order.cancelled_at,
      source: sourceFromRow(order.source),
      compReason: order.comp_reason ?? null,
      partyLeadOrderId: order.comp_party_lead_order_id ?? null,
      partyLeadName: order.party_lead_name ?? null,
      ticketLinkId: order.ticket_link_id ?? null,
      ticketLinkSignupId: order.ticket_link_signup_id ?? null,
      viaLinkLabel: ticketLinkJoin?.label ?? null,
      lastSeenEventUpdatedAt: order.created_at,
    };
  });
};
