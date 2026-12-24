/**
 * Which rail refunds an order's money.
 *
 * Cash and manual door sales (orders.source = 'door_sale') are money the host
 * collected by hand: only `biz_door_sale_refund` may record their refund (the
 * `issue_4063_guard_door_refund_path` trigger rejects any other insert with
 * `door_sale_refund_path_required`). Card money taken at the door (pay code,
 * Tap to Pay) is an online order and refunds through `refund-order` like any
 * other card sale (#4271).
 *
 * Kept apart from orderRefundActions so the edit screen's refund-all plan
 * (#3281) can share this one rule without pulling the order detail screen's
 * action flags into the start-up chunk.
 */
import type { OrderRecord } from "../store/orderStore";

export type OrderRefundRail = "provider" | "door_sale";

export const orderRefundRail = (
  order: Pick<OrderRecord, "source">,
): OrderRefundRail => (order.source === "door_sale" ? "door_sale" : "provider");
