import {
  isCardDoorPaymentMethod,
  type DoorPaymentMethod,
  type DoorRefundRecord,
  type DoorSaleLine,
  type DoorSaleRecord,
  type DoorSaleStatus,
} from "../types/doorSales";
import { supabase } from "./supabase";
import { DoorSaleError, rpcErrorCode } from "./doorSaleErrors";

// #4830 page-size pass — DoorSaleError and rpcErrorCode live in
// doorSaleErrors.ts (small, eager for the door screen's instanceof checks);
// this file's reads and writes load on first use through useEventDoorSales and
// useHomeTakePayment. Re-exported so existing callers and tests keep one path.
export { DoorSaleError, rpcErrorCode } from "./doorSaleErrors";

export interface RecordDoorSaleInput {
  eventId: string;
  eventDateId?: string | null;
  lines: { ticketTypeId: string; quantity: number }[];
  paymentMethod: DoorPaymentMethod;
  buyerName?: string;
  buyerPhoneE164?: string | null;
  buyerEmail?: string;
  notes?: string;
  clientRequestId: string;
}

export interface RecordDoorSaleResult {
  orderId: string;
  ticketIds: string[];
  receiptQueued: boolean;
  replayed: boolean;
}

export interface RefundDoorSaleResult {
  orderId: string;
  refundId: string;
  amountCents: number;
  refundedAmountCents: number;
  status: "refunded" | "partial_refund";
}

interface DoorSaleLineRow {
  id: string;
  ticket_type_id: string;
  quantity: number;
  unit_price_cents: number;
  total_cents: number;
  list_unit_price_cents: number | null;
  /** #4830: set on the offer's free line. */
  free_with_line_item_id?: string | null;
  ticket_types: { name: string; is_free: boolean } | { name: string; is_free: boolean }[] | null;
}

interface DoorRefundRow {
  id: string;
  amount_cents: number;
  reason: string | null;
  created_at: string;
  status: string;
  application_fee_refunded_cents?: number | null;
}

interface DoorSaleRow {
  id: string;
  event_id: string;
  buyer_name: string | null;
  buyer_email: string | null;
  buyer_phone_e164: string | null;
  door_payment_method: DoorPaymentMethod;
  stripe_application_fee_amount_cents?: number | null;
  payment_card_brand?: string | null;
  payment_card_last4?: string | null;
  buyer_total_cents: number | null;
  total_cents: number;
  currency: string | null;
  created_by_scanner_id: string | null;
  created_at: string;
  payment_status: string;
  refunded_amount_cents: number;
  metadata: Record<string, unknown> | null;
  events: { brand_id: string } | { brand_id: string }[] | null;
  order_line_items: DoorSaleLineRow[] | null;
  refunds: DoorRefundRow[] | null;
}

const objectOrFirst = <T>(value: T | T[] | null): T | null =>
  Array.isArray(value) ? value[0] ?? null : value;

const centsToMajor = (value: number | null | undefined): number =>
  (value ?? 0) / 100;

const mapStatus = (paymentStatus: string): DoorSaleStatus => {
  if (paymentStatus === "refunded") return "refunded_full";
  if (paymentStatus === "partial_refund") return "refunded_partial";
  return "completed";
};

const mapDoorSale = (row: DoorSaleRow): DoorSaleRecord => {
  const event = objectOrFirst(row.events);
  const lines: DoorSaleLine[] = (row.order_line_items ?? []).map((line) => {
    const tier = objectOrFirst(line.ticket_types);
    // #4830 — door sales now price through the online engine, so the line's
    // server net unit is what was charged; a free line is free per line.
    const unit = centsToMajor(line.unit_price_cents);
    return {
      orderLineItemId: line.id,
      ticketTypeId: line.ticket_type_id,
      ticketNameAtSale: tier?.name ?? "Ticket",
      unitPriceGbpAtSale: unit,
      unitPriceAtSale: unit,
      isFreeAtSale:
        (line.free_with_line_item_id ?? null) !== null || tier?.is_free === true || unit === 0,
      quantity: line.quantity,
      // Door refunds are amount-based and deliberately do not rewrite the
      // already-used tickets. Aggregate refund truth lives on the order.
      refundedQuantity: 0,
      refundedAmountGbp: 0,
      refundedAmount: 0,
    };
  });
  const refunds: DoorRefundRecord[] = (row.refunds ?? [])
    .filter((refund) => refund.status === "succeeded")
    .map((refund) => ({
      id: refund.id,
      saleId: row.id,
      amountGbp: centsToMajor(refund.amount_cents),
      amount: centsToMajor(refund.amount_cents),
      reason: refund.reason ?? "Door sale refund",
      refundedAt: refund.created_at,
      applicationFeeRefundedCents: refund.application_fee_refunded_cents ?? null,
      lines: [],
    }));
  const total = centsToMajor(row.buyer_total_cents ?? row.total_cents);
  const refunded = centsToMajor(row.refunded_amount_cents);
  const notes = typeof row.metadata?.door_notes === "string"
    ? row.metadata.door_notes
    : "";
  return {
    id: row.id,
    eventId: row.event_id,
    brandId: event?.brand_id ?? "",
    recordedBy: row.created_by_scanner_id ?? "",
    buyerName: row.buyer_name ?? "",
    buyerEmail: row.buyer_email ?? "",
    buyerPhone: row.buyer_phone_e164 ?? "",
    paymentMethod: row.door_payment_method,
    lines,
    totalGbpAtSale: total,
    totalAtSale: total,
    currency: row.currency?.trim() ?? "",
    notes,
    recordedAt: row.created_at,
    status: mapStatus(row.payment_status),
    refundedAmountGbp: refunded,
    refundedAmount: refunded,
    refunds,
    // issue #4271 — card door money carries Mingla's fee; cash/manual do not.
    minglaFeeAmount: isCardDoorPaymentMethod(row.door_payment_method)
      ? row.stripe_application_fee_amount_cents === null ||
        row.stripe_application_fee_amount_cents === undefined
        ? null
        : centsToMajor(row.stripe_application_fee_amount_cents)
      : null,
    cardBrand: row.payment_card_brand ?? null,
    cardLast4: row.payment_card_last4 ?? null,
  };
};

export async function recordDoorSale(
  input: RecordDoorSaleInput,
): Promise<RecordDoorSaleResult> {
  const { data, error } = await supabase.rpc("biz_door_sale_record", {
    p_event_id: input.eventId,
    p_event_date_id: input.eventDateId ?? null,
    p_lines: input.lines.map((line) => ({
      ticket_type_id: line.ticketTypeId,
      quantity: line.quantity,
    })),
    p_payment_method: input.paymentMethod,
    p_buyer_name: input.buyerName?.trim() || null,
    p_buyer_phone_e164: input.buyerPhoneE164?.trim() || null,
    p_buyer_email: input.buyerEmail?.trim().toLowerCase() || null,
    p_notes: input.notes?.trim() || null,
    p_client_request_id: input.clientRequestId,
  });
  if (error !== null) {
    throw new DoorSaleError(rpcErrorCode(error), error.message);
  }
  const result = (data ?? {}) as Record<string, unknown>;
  if (typeof result.orderId !== "string" || !Array.isArray(result.ticketIds)) {
    throw new DoorSaleError("door_sale_invalid_response");
  }
  return {
    orderId: result.orderId,
    ticketIds: result.ticketIds.filter((id): id is string => typeof id === "string"),
    receiptQueued: result.receiptQueued === true,
    replayed: result.replayed === true,
  };
}

export async function fetchEventDoorSales(eventId: string): Promise<DoorSaleRecord[]> {
  const { data, error } = await supabase
    .from("orders")
    .select(`
      id,event_id,buyer_name,buyer_email,buyer_phone_e164,door_payment_method,
      buyer_total_cents,total_cents,stripe_application_fee_amount_cents,payment_card_brand,payment_card_last4,currency,created_by_scanner_id,created_at,
      payment_status,refunded_amount_cents,metadata,
      events!inner(brand_id),
      order_line_items(id,ticket_type_id,quantity,unit_price_cents,total_cents,list_unit_price_cents,free_with_line_item_id,ticket_types(name,is_free)),
      refunds(id,amount_cents,reason,created_at,status,application_fee_refunded_cents)
    `)
    .eq("event_id", eventId)
    // issue #4271 — every sale taken at the door: cash/manual door orders and
    // card money at the door (Buyer's phone, Tap to Pay) on the online rail.
    .not("door_payment_method", "is", null)
    .order("created_at", { ascending: false });
  if (error !== null) throw new DoorSaleError(error.code ?? "door_sales_load_failed", error.message);
  return ((data ?? []) as unknown as DoorSaleRow[]).map(mapDoorSale);
}

export async function refundDoorSale(input: {
  orderId: string;
  amountCents: number;
  reason: string;
}): Promise<RefundDoorSaleResult> {
  const { data, error } = await supabase.rpc("biz_door_sale_refund", {
    p_order_id: input.orderId,
    p_amount_cents: input.amountCents,
    p_reason: input.reason.trim(),
  });
  if (error !== null) throw new DoorSaleError(rpcErrorCode(error), error.message);
  const result = (data ?? {}) as Record<string, unknown>;
  if (typeof result.orderId !== "string" || typeof result.refundId !== "string") {
    throw new DoorSaleError("door_refund_invalid_response");
  }
  return {
    orderId: result.orderId,
    refundId: result.refundId,
    amountCents: Number(result.amountCents ?? 0),
    refundedAmountCents: Number(result.refundedAmountCents ?? 0),
    status: result.status === "refunded" ? "refunded" : "partial_refund",
  };
}
