/**
 * orderStore — persisted Zustand store for paid orders.
 *
 * Created Cycle 9c per spec §3.1.1 + §3.2.1 + §3.2.2. OrderRecord shape
 * matches ORCH-0704 SPEC v2 §3.1.5 verbatim — NO drift.
 *
 * Constitutional notes:
 *   - #2 one owner per truth: orders live ONLY here. NEVER duplicated in
 *     liveEventStore or CartContext.
 *   - #6 logout clears: extended via `clearAllStores`.
 *   - #9 no fabricated data: store starts EMPTY; never seeded.
 *   - #10 currency-aware UI: `currency: "GBP"` frozen on every order.
 *
 * I-19 — Immutable order financials:
 *   API surface enforces write-once on lines[i].* snapshot fields +
 *   buyer + currency + paidAt + paymentMethod. Mutations expose ONLY
 *   recordOrder (idempotent dedupe by id), recordRefund (creates
 *   RefundRecord; updates aggregates), cancelOrder (sets status +
 *   cancelledAt), updateLastSeenEventUpdatedAt (buyer acknowledge),
 *   reset (logout). NO updateLine, NO updateBuyer, NO updatePrice,
 *   NO setStatus.
 *
 * I-18 — Buyer→founder order persistence:
 *   `confirm.tsx` calls `recordOrder` immediately after the existing
 *   `cart.recordResult({...})` call. Operator's Orders ledger reads
 *   from `getOrdersForEvent`. RATIFIED at Cycle 9c CLOSE.
 *
 * [TRANSITIONAL] Zustand persist holds orders client-side. B-cycle
 * migrates to Supabase orders + order_line_items per PR #59 §B.4. When
 * backend lands, this store contracts to a cache + ID-only.
 *
 * Per Cycle 9c spec §3.1.1 + §3.2.1 + §3.2.2.
 */

import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import {
  createJSONStorage,
  persist,
  type PersistOptions,
} from "zustand/middleware";

import type { CheckoutPaymentMethod } from "../components/checkout/CartContext";
import {
  orderLiveAmount,
  summarizeEventMoney,
  type EventMoneySummary,
} from "../utils/moneySummary";

// Cycle 9c rework v2 — orderStore is PURE DATA. Notification + edit-log
// side effects fired by callers (RefundSheet + CancelOrderDialog) to break
// the require cycle (liveEventStore → orderStore → liveEventStore).

// ---- Types (verbatim from ORCH-0704 SPEC v2 §3.1.5) -----------------

export type OrderStatus =
  | "paid"
  | "refunded_full"
  | "refunded_partial"
  | "cancelled";

export interface OrderLineRecord {
  /**
   * ORCH-0787: server `order_line_items.id` (UUID). Required by RefundSheet to
   * call `biz_refund_order` with per-line refund manifest. Optional for legacy
   * client-side-only orders that pre-date the server-truth migration.
   */
  orderLineItemId?: string;
  /** References LiveEvent.tickets[].id (stable across event edits). */
  ticketTypeId: string;
  /** FROZEN at purchase. NEVER mutated. */
  ticketNameAtPurchase: string;
  /** FROZEN at purchase. NEVER mutated. */
  unitPriceGbpAtPurchase: number;
  /** Original list unit before a discount; absent on legacy orders. */
  listUnitPriceGbpAtPurchase?: number;
  /** Discount allocated to this line in minor units. */
  discountCents?: number;
  /** Currency-neutral alias for new ORCH-0769 records. */
  unitPriceAtPurchase?: number;
  /** FROZEN at purchase. NEVER mutated. */
  isFreeAtPurchase: boolean;
  /** #4830: on a free line from a Buy X, get Y offer, the paid line it came with. */
  freeWithOrderLineItemId?: string | null;
  /** #4830: the server's line total (minor units); absent on local records. */
  lineTotalCents?: number;
  /** FROZEN at purchase. NEVER mutated. */
  quantity: number;
  /** Mutable post-refund. 0 ≤ refundedQuantity ≤ quantity. */
  refundedQuantity: number;
  /** Mutable post-refund. Sum of refunds applied to this line. */
  refundedAmountGbp: number;
  /** Currency-neutral alias for new ORCH-0769 records. */
  refundedAmount?: number;
}

export interface BuyerSnapshot {
  /** All FROZEN at purchase. NEVER mutated. */
  name: string;
  email: string;
  /** Empty string if buyer didn't provide. */
  phone: string;
  marketingOptIn: boolean;
}

export interface RefundRecord {
  /** rf_<ts36>_<rand4> */
  id: string;
  orderId: string;
  amountGbp: number;
  /** Currency-neutral alias for new ORCH-0769 records. */
  amount?: number;
  /** Null is valid only for a zero-money refund/order snapshot. */
  currency?: string | null;
  /** REQUIRED 10..200 chars trimmed (spec §3.1.1 D-9c-9). */
  reason: string;
  refundedAt: string;
  /** For partial refunds: which lines + quantities. Full refund = all lines. */
  lines: { ticketTypeId: string; quantity: number; amountGbp: number; amount?: number }[];
  /**
   * Application-fee portion of this refund in minor units. Set by the
   * refund-order edge function / stripe-webhook on `charge.refunded`. Added
   * back when computing expected-payout-to-organiser per ORCH-0796.
   */
  applicationFeeRefundedCents?: number | null;
  applicationFeeRefundStatus?:
    | "awaiting_application_fee" | "application_fee_timeout" | "application_fee_conflict"
    | "rejected_preflight" | "pending_visibility" | "succeeded_positive"
    | "fee_evidence_unavailable" | "evidence_conflict" | "not_applicable" | "unknown_legacy";
}

/**
 * issue #2160 — one pass of an order, with the days it admits and whether it
 * has been used. `usedAt` is set on the FIRST admission, which is why the
 * roster's check-in count needed no change: a partly-admitted multi-day guest
 * already counts as checked in.
 */
export interface OrderTicketDayRecord {
  ticketId: string;
  /**
   * issue #3313 — the pass's ticket type, so a recurring event's organiser can
   * see places sold PER NIGHT per ticket type. Optional: persisted records and
   * fixtures from before #3313 carry none.
   */
  ticketTypeId?: string | null;
  /** issue #3281 — number of people this pass admits; absent on legacy cache rows. */
  admitsCount?: number | null;
  /** `event_dates.id`s this pass admits. EMPTY means "not day-scoped". */
  eventDateIds: string[];
  status: string;
  usedAt: string | null;
}

/**
 * issue #3827 — where an order came from. `comp` is a guest-list ticket a host
 * added (no checkout, no money). Optional: persisted records and fixtures from
 * before #3827 carry none and read as a sale.
 */
export type OrderSource =
  | "online_checkout"
  | "door_sale"
  | "manual_import"
  | "legacy"
  | "comp";

/** issue #3281 3e — one booking's sent meeting point. */
export interface OrderMeetingPoint {
  text: string;
  sentAt: string;
  revision: number;
}

/** #4830 — provider-reported payment instrument; unknown values read "other". */
export type OrderPaymentInstrument =
  | "card"
  | "bank_transfer"
  | "bank"
  | "ussd"
  | "direct_debit"
  | "other";

export interface OrderRecord {
  // Identity
  id: string;
  eventId: string;
  /** Denormalized for fast brand-scoped queries. */
  brandId: string;
  // Snapshot at purchase (write-once)
  buyer: BuyerSnapshot;
  lines: OrderLineRecord[];
  /**
   * issue #2160 — the days THIS order's passes admit, one entry per pass.
   *
   * A guest attending both days of an exhibition holds passes covering both, so
   * they appear under BOTH day chips — that is the whole point of the issue, not
   * a double-count. `eventDateIds` is EMPTY for a pass that is not day-scoped
   * (single-date, legacy, or no selection); such a pass is valid on any day and
   * is shown under every chip, labelled "any day", because that is what it
   * actually admits.
   *
   * Optional so every pre-#2160 persisted record and every existing fixture
   * stays valid without a migrator.
   */
  ticketDays?: OrderTicketDayRecord[];
  /** issue #3281 — open-daily booked start on the order, when set. */
  bookedStartAt?: string | null;
  /**
   * issue #3281 (bundle 5) — the order's payout anchor, `orders.event_date_id`.
   * While the order is pending / paid / partial_refund it holds that date: the
   * server refuses to delete it (issue_3285_event_date_hold_reason
   * `live_order`). null = no anchor; ABSENT = not read (persisted records,
   * fixtures, a server before 20290317003281), which is not the same as null.
   */
  eventDateId?: string | null;
  /**
   * issue #3281 3e — the meeting point the host sent this booking (team read of
   * experience_meeting_points). null/absent → none sent yet.
   */
  meetingPoint?: OrderMeetingPoint | null;
  totalGbpAtPurchase: number;
  /** Currency-neutral alias for new ORCH-0769 records. */
  totalAtPurchase?: number;
  /** Locked per Const #10. */
  currency: string | null;
  paymentMethod: CheckoutPaymentMethod;
  /**
   * #4830 — the instrument the provider reported (orders.stripe_payment_method_type).
   * `paymentMethod` is the sales channel ("card" for every online payment);
   * this says how the buyer actually paid. Display only: never drives refunds.
   */
  paymentInstrument?: OrderPaymentInstrument | null;
  paidAt: string;
  // Mutable lifecycle
  status: OrderStatus;
  /** Sum across all refunds (denormalized cache). */
  refundedAmountGbp: number;
  /** Currency-neutral alias for new ORCH-0769 records. */
  refundedAmount?: number;
  /** Total refunded in minor units (server-truth cache). ORCH-0796. */
  refundedAmountCents?: number;
  /** Total order amount in minor units. ORCH-0796 — needed for net-to-organiser. */
  totalCents?: number;
  /** #3872 server money identity; optional on legacy and local fixtures. */
  listSubtotalCents?: number;
  netSubtotalCents?: number;
  discountCents?: number;
  buyerFeesCents?: number;
  taxCents?: number;
  buyerTotalCents?: number;
  /**
   * Mingla-intended platform fee at charge creation (cents). Pre-webhook
   * fallback for `stripeApplicationFeeAmountCents`. ORCH-0796.
   */
  applicationFeeAmountCents?: number;
  /**
   * Stripe-confirmed platform fee on the charge (cents). Null until the
   * Stripe webhook lands. ORCH-0796.
   */
  stripeApplicationFeeAmountCents?: number | null;
  /**
   * ORCH-1006 — what the BRAND covered on this order (absorbed costs, in
   * cents), parsed from `orders.pricing_breakdown.absorbed`. Undefined for
   * legacy (pre-ORCH-1006) orders whose `pricing_breakdown` is NULL. Drives
   * Surface 5's "You covered £X" earnings line.
   */
  absorbedCostsCents?: {
    taxCents: number;
    miglaFeeCents: number;
    serviceFeeCents: number;
  };
  /** Append-only audit log. */
  refunds: RefundRecord[];
  cancelledAt: string | null;
  /** issue #3827 — order origin; `comp` = guest list. Absent reads as a sale. */
  source?: OrderSource;
  /** issue #3827 — the host's optional note on a guest-list ticket (team only). */
  compReason?: string | null;
  /** issue #3827 — on a named plus-one's guest-list order: the guest they came with. */
  partyLeadOrderId?: string | null;
  /** issue #3827 — that guest's name, as it was when the plus-one was added. */
  partyLeadName?: string | null;
  /** Issue #3827 — the private link that originated this sale or comp. */
  ticketLinkId?: string | null;
  /** Issue #3827 — group submission for link-issued comps. */
  ticketLinkSignupId?: string | null;
  /** Issue #3827 — host-visible link label projected by the server join. */
  viaLinkLabel?: string | null;
  /**
   * Advances when buyer views their order detail page (buyer-side
   * material-change banner acknowledge). Initialized to event.updatedAt
   * at recordOrder time so first view shows no stale banner.
   */
  lastSeenEventUpdatedAt: string;
}

export interface OrderStoreState {
  entries: OrderRecord[];
  // ---- Mutations ----
  /**
   * Idempotent — dedupes by id. If id exists, returns existing record
   * without overwriting (I-19 write-once).
   */
  recordOrder: (order: OrderRecord) => OrderRecord;
  /**
   * @deprecated since ORCH-0787 (2026-05-11). Use `useRefundOrder()` from
   * `useEventOrders.ts` instead. This method only writes to client-side Zustand
   * and does NOT call Stripe or persist server-side. New flows (RefundSheet)
   * route through the `refund-order` edge function. Will be removed by
   * ORCH-0788 (orderStore full ID-only contraction).
   *
   * Appends RefundRecord, updates per-line refundedQuantity +
   * refundedAmountGbp, flips status to "refunded_full" or
   * "refunded_partial". Returns updated OrderRecord, or null if order not found.
   */
  recordRefund: (
    orderId: string,
    refund: Omit<RefundRecord, "id" | "refundedAt">,
  ) => OrderRecord | null;
  /**
   * @deprecated since ORCH-0787 (2026-05-11). Use `useCancelOrder()` from
   * `useEventOrders.ts` instead. This method only writes to client-side Zustand
   * and does NOT persist server-side. New flows (CancelOrderDialog) route through
   * the `cancel-order` edge function. Will be removed by ORCH-0788.
   *
   * Sets status="cancelled" + cancelledAt. Returns updated OrderRecord, or null
   * if order not found.
   */
  cancelOrder: (orderId: string, reason: string) => OrderRecord | null;
  /** Buyer-side acknowledge — does NOT fire notification. */
  updateLastSeenEventUpdatedAt: (orderId: string, iso: string) => void;
  /** Logout reset — wired via `clearAllStores`. */
  reset: () => void;
  // ---- Selectors ----
  /** All orders for an event, newest first. */
  getOrdersForEvent: (eventId: string) => OrderRecord[];
  getOrderById: (orderId: string) => OrderRecord | null;
  /**
   * Sum of (line.quantity - line.refundedQuantity) across paid +
   * refunded_partial orders for the event.
   */
  getSoldCountForEvent: (eventId: string) => number;
  /** Same as above, grouped by ticketTypeId. */
  getSoldCountByTier: (eventId: string) => Record<string, number>;
  /**
   * Sum of (totalGbpAtPurchase - refundedAmountGbp) across paid +
   * refunded_partial orders for the event.
   */
  getRevenueForEvent: (eventId: string) => number;
  getRevenueSummaryForEvent: (
    eventId: string,
    expectedCurrency?: string | null,
  ) => EventMoneySummary;
}

// ---- ID generator ---------------------------------------------------

const generateRefundId = (): string => {
  const ts36 = Date.now().toString(36);
  const rand4 = Math.floor(Math.random() * 36 ** 4)
    .toString(36)
    .padStart(4, "0");
  return `rf_${ts36}_${rand4}`;
};

// ---- Persistence ----------------------------------------------------

type PersistedState = Pick<OrderStoreState, "entries">;

const persistOptions: PersistOptions<OrderStoreState, PersistedState> = {
  name: "mingla-business.orderStore.v1",
  storage: createJSONStorage(() => AsyncStorage),
  partialize: (s): PersistedState => ({ entries: s.entries }),
  version: 1,
};

// ---- Store ----------------------------------------------------------

export const useOrderStore = create<OrderStoreState>()(
  persist(
    (set, get) => ({
      entries: [],

      // ---- Mutations ----

      recordOrder: (order): OrderRecord => {
        const existing = get().entries.find((o) => o.id === order.id);
        if (existing !== undefined) return existing; // I-19 write-once dedupe
        // Prepend so getOrdersForEvent returns newest-first naturally.
        set((s) => ({ entries: [order, ...s.entries] }));
        return order;
      },

      recordRefund: (orderId, refund): OrderRecord | null => {
        const order = get().entries.find((o) => o.id === orderId);
        if (order === undefined) return null;
        const id = generateRefundId();
        const refundedAt = new Date().toISOString();
        const fullRefund: RefundRecord = { ...refund, id, refundedAt };
        fullRefund.amount = fullRefund.amount ?? fullRefund.amountGbp;
        fullRefund.lines = fullRefund.lines.map((line) => ({
          ...line,
          amount: line.amount ?? line.amountGbp,
        }));

        // Update per-line aggregates from refund.lines[]
        const newLines = order.lines.map((line) => {
          const lineRefund = fullRefund.lines.find(
            (rl) => rl.ticketTypeId === line.ticketTypeId,
          );
          if (lineRefund === undefined) return line;
          return {
            ...line,
            refundedQuantity: line.refundedQuantity + lineRefund.quantity,
            refundedAmountGbp:
              line.refundedAmountGbp + lineRefund.amountGbp,
            refundedAmount:
              (line.refundedAmount ?? line.refundedAmountGbp) +
              (lineRefund.amount ?? lineRefund.amountGbp),
          };
        });

        const newRefundedAmount =
          order.refundedAmountGbp + fullRefund.amountGbp;
        const allLinesFullyRefunded = newLines.every(
          (l) => l.refundedQuantity >= l.quantity,
        );
        const newStatus: OrderStatus = allLinesFullyRefunded
          ? "refunded_full"
          : "refunded_partial";

        const updatedOrder: OrderRecord = {
          ...order,
          lines: newLines,
          refundedAmountGbp: newRefundedAmount,
          refundedAmount:
            (order.refundedAmount ?? order.refundedAmountGbp) +
            (fullRefund.amount ?? fullRefund.amountGbp),
          refunds: [...order.refunds, fullRefund],
          status: newStatus,
        };

        set((s) => ({
          entries: s.entries.map((o) => (o.id === orderId ? updatedOrder : o)),
        }));

        // Side effects (notification + edit log) fired by caller
        // (RefundSheet) to break require cycle. Caller has the OrderRecord
        // returned here + can read event/brand stores without circular import.
        return updatedOrder;
      },

      cancelOrder: (orderId, reason): OrderRecord | null => {
        const order = get().entries.find((o) => o.id === orderId);
        if (order === undefined) return null;
        // reason is preserved on the function signature for caller symmetry
        // (component uses the same string for the notification it fires)
        // but the store does NOT consume it directly.
        void reason;
        const cancelledAt = new Date().toISOString();
        const updatedOrder: OrderRecord = {
          ...order,
          status: "cancelled",
          cancelledAt,
        };

        set((s) => ({
          entries: s.entries.map((o) => (o.id === orderId ? updatedOrder : o)),
        }));

        // Side effects fired by caller (CancelOrderDialog).
        return updatedOrder;
      },

      updateLastSeenEventUpdatedAt: (orderId, iso): void => {
        set((s) => ({
          entries: s.entries.map((o) =>
            o.id === orderId ? { ...o, lastSeenEventUpdatedAt: iso } : o,
          ),
        }));
      },

      reset: (): void => {
        set({ entries: [] });
      },

      // ---- Selectors ----

      getOrdersForEvent: (eventId): OrderRecord[] =>
        get().entries.filter((o) => o.eventId === eventId),

      getOrderById: (orderId): OrderRecord | null =>
        get().entries.find((o) => o.id === orderId) ?? null,

      getSoldCountForEvent: (eventId): number => {
        const orders = get().entries.filter((o) => o.eventId === eventId);
        const liveOrders = orders.filter(
          (o) => o.status === "paid" || o.status === "refunded_partial",
        );
        return liveOrders.reduce(
          (sum, o) =>
            sum +
            o.lines.reduce(
              (s, l) => s + Math.max(0, l.quantity - l.refundedQuantity),
              0,
            ),
          0,
        );
      },

      getSoldCountByTier: (eventId): Record<string, number> => {
        const orders = get().entries.filter((o) => o.eventId === eventId);
        const liveOrders = orders.filter(
          (o) => o.status === "paid" || o.status === "refunded_partial",
        );
        const out: Record<string, number> = {};
        for (const order of liveOrders) {
          for (const line of order.lines) {
            const live = Math.max(0, line.quantity - line.refundedQuantity);
            if (live === 0) continue;
            out[line.ticketTypeId] =
              (out[line.ticketTypeId] ?? 0) + live;
          }
        }
        return out;
      },

      getRevenueForEvent: (eventId): number => {
        const orders = get().entries.filter((o) => o.eventId === eventId);
        const liveOrders = orders.filter(
          (o) => o.status === "paid" || o.status === "refunded_partial",
        );
        return liveOrders.reduce((sum, o) => sum + orderLiveAmount(o), 0);
      },

      getRevenueSummaryForEvent: (
        eventId,
        expectedCurrency = null,
      ): EventMoneySummary => {
        const orders = get().entries.filter(
          (o) =>
            o.eventId === eventId &&
            (o.status === "paid" || o.status === "refunded_partial"),
        );
        return summarizeEventMoney({
          expectedCurrency,
          orders,
          doorSales: [],
        });
      },
    }),
    persistOptions,
  ),
);
