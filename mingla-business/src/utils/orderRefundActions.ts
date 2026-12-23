/**
 * Which refund actions the order detail screen offers, and which rail refunds
 * the money (the rail rule itself lives in orderRefundRail).
 */
import type { OrderRecord } from "../store/orderStore";
import { orderRefundRail, type OrderRefundRail } from "./orderRefundRail";

export { orderRefundRail, type OrderRefundRail };

export interface OrderActionFlags {
  refundRail: OrderRefundRail;
  showRefundFull: boolean;
  showRefundPartialAgain: boolean;
  showCancelOrder: boolean;
  /** The provider sheet's partial mode. The door sheet picks seats itself. */
  showSecondaryPartialFromFull: boolean;
}

// ORCH-0787: derive primary-action visibility per Cycle 9c §3.4.2.
export const deriveActionFlags = (
  order: Pick<OrderRecord, "status" | "paymentMethod" | "source">,
  canRefund: boolean,
): OrderActionFlags => {
  const paid = order.status === "paid";
  const partial = order.status === "refunded_partial";
  const isFree = order.paymentMethod === "free";
  const refundRail = orderRefundRail(order);
  return {
    refundRail,
    showRefundFull: canRefund && !isFree && paid,
    showRefundPartialAgain: canRefund && !isFree && partial,
    showCancelOrder: canRefund && isFree && paid,
    showSecondaryPartialFromFull:
      canRefund && !isFree && paid && refundRail === "provider",
  };
};
