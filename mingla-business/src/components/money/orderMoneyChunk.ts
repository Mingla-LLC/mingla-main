/**
 * Issue #5022: everything that reads or lays out an order's money on the web,
 * in one chunk loaded on use. Load it with import() of THIS file only: a second
 * entry would put the shared parts back in the first page download.
 */
export { OrderMoneyReceipt } from "@mingla/brand-rendering/OrderMoneyReceipt";
export { fetchMyOrderMoney, fetchOrderDisputes, fetchOrderMoney } from "../../services/orderMoneyService";
export { HostOrderMoney, OrderMoneyLinesView } from "./OrderMoneyLinesView";
