/**
 * Issue #5022: the money of one order, the same shape on every screen.
 *
 * Built by the database (`order_money_lines`) and read through:
 *   - `biz_order_money_lines(p_kind, p_ids, p_with_items)`: a host's team.
 *   - `my_order_money_lines(p_kind, p_ids, p_with_items)`: the signed-in buyer.
 *   - `moneyLines` on the ticket-checkout-status and venue-order-status
 *     answers: a signed-out buyer with their order link.
 *   - `data.moneyLines` on the stay-staff-payment-link `view` answer: a guest
 *     with the payment link staff sent for a stay.
 *
 * The two calls take up to 200 ids and answer an object keyed by order id. An
 * order the caller may not read is simply missing from it. A host asks for a
 * `reservation_deposit` with the reservation's id; the answer's key and `id`
 * are then that id. A reservation with no deposit is missing. Pass
 * `p_with_items: false` for a list: `items` and `takenOffMinor` are left out.
 *
 * Every amount is a whole number in the currency's smallest unit. Show the
 * numbers as they are; never add them up again on a screen.
 *
 *   listMinor - reductionMinor = itemsMinor
 *   itemsMinor + serviceMinor + feesAndTaxMinor + tipMinor = totalMinor
 *   sum(items.amountMinor) + takenOffMinor = itemsMinor
 *
 * orderMoneyLines.examples.json has one payload of each kind, as the database
 * test makes them.
 */

/** Tickets, trips, experiences and door sales are all `ticket`. */
export type OrderMoneyKind =
  | "ticket"
  | "venue_order"
  | "till"
  | "stay"
  | "reservation_deposit";

export interface OrderMoneyItem {
  name: string;
  quantity: number;
  /** The whole line before reductions. */
  listMinor: number;
  reductionMinor: number;
  /** The whole line after reductions. */
  amountMinor: number;
  addOn: boolean;
  /** Came free with another line (Buy X, get Y). */
  free: boolean;
}

export interface OrderMoneyReduction {
  /** The discount's name as it was when the order was made. */
  name: string;
  code: string | null;
  amountMinor: number;
}

export interface OrderMoneyLines {
  version: 1;
  kind: OrderMoneyKind;
  id: string;
  /** ISO 4217, upper case. */
  currency: string;
  /** The order's own payment (or booking) state, for wording only. */
  status: string;
  /** Items still on the order. Voided and swapped-out items are not here. */
  items?: OrderMoneyItem[];
  listMinor: number;
  reductions: OrderMoneyReduction[];
  reductionMinor: number;
  itemsMinor: number;
  /** Part of itemsMinor for things taken off after the order was paid. */
  takenOffMinor?: number;
  /** The venue's service charge. */
  serviceMinor: number;
  /** Fees and tax the guest paid on top. */
  feesAndTaxMinor: number;
  tipMinor: number;
  totalMinor: number;
  /** Taken so far, before anything given back. */
  paidMinor: number;
  dueMinor: number;
  refundedMinor: number;
  /** The next payment of a plan or a stay's balance. */
  nextPayment: { dueAt: string; amountMinor: number } | null;
}

const AMOUNTS = [
  "listMinor",
  "reductionMinor",
  "itemsMinor",
  "serviceMinor",
  "feesAndTaxMinor",
  "tipMinor",
  "totalMinor",
  "paidMinor",
  "dueMinor",
  "refundedMinor",
] as const;

const KINDS: readonly string[] = [
  "ticket",
  "venue_order",
  "till",
  "stay",
  "reservation_deposit",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * One payload from the server, or null when it is missing, from a newer
 * version, or does not add up. A screen that gets null keeps what it showed
 * before this shape existed.
 */
export function readOrderMoneyLines(value: unknown): OrderMoneyLines | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (typeof value.kind !== "string" || !KINDS.includes(value.kind)) {
    return null;
  }
  if (typeof value.id !== "string" || typeof value.currency !== "string") {
    return null;
  }
  if (!AMOUNTS.every((key) => Number.isSafeInteger(value[key]))) return null;
  if (!Array.isArray(value.reductions)) return null;
  if (value.items !== undefined && !Array.isArray(value.items)) return null;
  const money = value as unknown as OrderMoneyLines;
  if (money.listMinor - money.reductionMinor !== money.itemsMinor) return null;
  if (
    money.itemsMinor + money.serviceMinor + money.feesAndTaxMinor +
        money.tipMinor !==
      money.totalMinor
  ) return null;
  const named = money.reductions.reduce(
    (sum, line) => sum + line.amountMinor,
    0,
  );
  if (named !== money.reductionMinor) return null;
  if (money.items !== undefined) {
    const items = money.items.reduce((sum, line) => sum + line.amountMinor, 0);
    if (items + (money.takenOffMinor ?? 0) !== money.itemsMinor) return null;
  }
  return money;
}

/**
 * `biz_order_disputes(p_kind, p_ids)`: disputed money for each ticket or table
 * order, keyed by order id, by the rule payouts use. For finance managers and
 * above; an order the caller may not read is missing.
 */
export interface OrderDisputes {
  openMinor: number;
  lostMinor: number;
  /** openMinor + lostMinor: what payouts hold back. */
  disputedMinor: number;
}
