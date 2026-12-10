/**
 * Display labels for door-sale payment methods. Single source of truth —
 * used in door sale detail (`app/event/[id]/door/[saleId].tsx`), door sale
 * list rows (`app/event/[id]/door/index.tsx`), guest screens, the CSV export
 * and reconciliation.
 *
 * issue #4271 — the door method set is cash, manual, card reader (disabled,
 * coming later), buyer's phone (pay code) and tap to pay. "NFC tap" is gone.
 */
import { TAP_TO_PAY_SHORT } from "../constants/tapToPayName";

import type { DoorPaymentMethod } from "../types/doorSales";
import type { OrderRecord } from "../store/orderStore";

export const PAYMENT_METHOD_LABELS: Record<DoorPaymentMethod, string> = {
  cash: "Cash",
  manual: "Manual",
  card_reader: "Card reader",
  pay_code: "Buyer's phone",
  tap_to_pay: TAP_TO_PAY_SHORT,
};

/** issue #4271 — the short pill text shown on door sale rows. */
export const PAYMENT_METHOD_PILLS: Record<DoorPaymentMethod, string> = {
  cash: "CASH",
  manual: "MANUAL",
  card_reader: "CARD",
  pay_code: "PHONE",
  tap_to_pay: "TAP",
};

/**
 * #4830 — the one label for how an order was paid. `paymentMethod` is the
 * sales channel ("card" for every online payment, Paystack bank transfers
 * included), so an online order is labelled by the provider-reported
 * instrument instead. Door methods keep their door labels.
 */
const INSTRUMENT_LABELS: Record<string, string> = {
  bank_transfer: "Bank transfer",
  bank: "Bank account",
  ussd: "USSD",
  direct_debit: "Direct debit",
};

export const orderPaymentMethodLabel = (
  order: Pick<OrderRecord, "paymentMethod" | "paymentInstrument">,
): string => {
  const method = order.paymentMethod;
  if (method === "free") return "Free";
  if (method === "apple_pay") return "Apple Pay";
  if (method === "google_pay") return "Google Pay";
  if (method !== "card") return PAYMENT_METHOD_LABELS[method] ?? method;
  return INSTRUMENT_LABELS[order.paymentInstrument ?? ""] ?? "Card";
};
