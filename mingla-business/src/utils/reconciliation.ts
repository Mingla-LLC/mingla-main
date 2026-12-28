/**
 * reconciliation — Pure aggregator joining 4 client stores into ReconciliationSummary (Cycle 13).
 *
 * Cycle 13 + DEC-095 — 11 architectural decisions locked. Reads-only over:
 *   - useOrderStore.entries (Cycle 9c)
 *   - server door-sale orders (Cycle 12, moved to shared truth in #4063)
 *   (issue #3827: guest-list tickets are server orders with source = comp,
 *    read from orderEntries; the device-only useGuestStore is no longer an input)
 *   - useScanStore.entries (Cycle 11)
 *
 * Selector contract: caller passes RAW arrays (raw entries + useMemo at the route layer).
 * NEVER subscribe to fresh-array selectors directly (banned per Cycle 9c v2 + Cycle 12 lesson).
 *
 * I-27 defensive dedupe: scanStore does NOT enforce single-scan-per-ticket at store level
 * (D-CYCLE13-RECON-FOR-1; B-cycle backlog). Cycle 13 dedupes by ticketId via Set for the
 * uniqueScannedTickets count.
 *
 * D-13-10 (ORCH-0796 reframed): expectedPayoutMajor derived from real per-order Stripe
 * application-fee columns (orders.stripe_application_fee_amount_cents +
 * orders.refunded_amount_cents + refunds.application_fee_refunded_cents). Door revenue
 * contributes 1.0 for cash/manual. issue #4271: card door money (pay_code, tap_to_pay)
 * is read from the door stream, the one that holds the charge and its fee through
 * doorSaleMoney, and never double-counted from the orders stream.
 * Returns null when no payments exist so UI renders "—" instead of £0.00.
 *
 * D1/D2/D3 discrepancy detection: ADVISORY-only per D-13-4. D4 (unscanned) is informational,
 * NOT a discrepancy (reframed as "no-shows" on past events per D-13-6).
 *
 * Pure: no side effects, no console.log, no async.
 *
 * Per Cycle 13 SPEC §4.2.1.
 */

import type { OrderDisputes, OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";
import { guestListTicketCount, isCompOrder } from "./compOrders";
import type { DoorSaleRecord } from "../types/doorSales";
import { isDoorOrder } from "./isDoorOrder";
import type { OrderRecord } from "../store/orderStore";
import type { ScanRecord } from "../store/scanStore";
import { expandDoorTickets } from "./expandDoorTickets";
import { formatCurrency } from "./currency";
import { fullPriceCsvLines, summarizeFullPrice, type FullPriceMoney } from "./fullPriceMoney";
import {
  summarizeEventMoney,
  type CurrencyBreakdown,
  type CurrencyMismatch,
} from "./moneySummary";

// ---- Types -----------------------------------------------------------

export type EventLifecycleStatus = "live" | "upcoming" | "past" | "cancelled";

export type PaymentMethodKey =
  | "card"
  | "apple_pay"
  | "google_pay"
  | "free"
  | "cash"
  | "manual"
  | "card_reader"
  | "pay_code"
  | "tap_to_pay";

export type DiscrepancyKind =
  | "auto_check_in_mismatch"
  | "method_sum_mismatch"
  | "refund_status_mismatch";

export interface DiscrepancyEntry {
  kind: DiscrepancyKind;
  /** Plain-English copy for the discrepancy row (deterministic for same inputs). */
  copy: string;
  /** Sub-row dim hint text. Always present (never undefined) per SPEC §4.2.1. */
  followupHint: string;
}

export interface ReconciliationSummary {
  // ---- Headline / lifecycle ----
  status: EventLifecycleStatus;
  headlineCopy: string;

  // ---- Tickets ----
  onlineLiveTickets: number;
  doorLiveTickets: number;
  compTickets: number;
  totalLiveTickets: number;

  // ---- Revenue ----
  onlineRevenue: number;
  doorRevenue: number;
  grossRevenue: number;
  totalRefunded: number;
  /** Sum of values across all 8 keys MUST equal grossRevenue (within ±0.005 rounding tolerance). */
  revenueByMethod: Record<PaymentMethodKey, number>;
  /**
   * Expected net to organiser's Stripe account in event currency major units.
   * Null when no payments exist — UI must render "—" rather than 0. ORCH-0796.
   */
  expectedPayoutMajor: number | null;
  /**
   * Stripe application fee on online sales (major units). Null when no online
   * activity exists. ORCH-0796.
   */
  stripeFeeOnlineMajor: number | null;
  /** issue #4271 — Mingla's fee still held on card door sales. */
  doorCardMinglaFee: number;
  /** Online refund subtotal; for break-down rendering. */
  onlineRefunded: number;
  /** Door refund subtotal; for break-down rendering. */
  doorRefunded: number;
  /**
   * Issue #5022 — from full price down to what the host gets, one entry per
   * currency. Null when the server's money lines are not available: the
   * screen and CSV then show the figures above, as before.
   */
  fullPriceMoney: FullPriceMoney[] | null;
  /** The same figures as CSV lines, so the shared CSV writer stays small. */
  moneyCsvLines?: string[];
  currenciesPresent: string[];
  currencyBreakdown: CurrencyBreakdown[];
  currencyMismatches: CurrencyMismatch[];

  // ---- Scans ----
  uniqueScannedTickets: number;
  scanDups: number;
  scanWrongEvent: number;
  scanNotFound: number;
  scanVoid: number;
  scanCancelled: number;
  /** key = scannerUserId; value = unique-ticket success-scan count for that scanner. */
  scansByScanner: Record<string, number>;

  // ---- D4 informational (not discrepancy) ----
  unscannedTickets: number;

  // ---- Discrepancies (D1+D2+D3 only) ----
  discrepancies: DiscrepancyEntry[];
}

export interface ReconciliationInputs {
  eventId: string;
  status: EventLifecycleStatus;
  eventName: string;
  currency?: string | null;
  orderEntries: OrderRecord[];
  doorEntries: DoorSaleRecord[];
  scanEntries: ScanRecord[];
  /** Issue #5022 — the server's money lines and disputes, keyed by order id. */
  moneyLines?: ReadonlyMap<string, OrderMoneyLines> | null;
  disputes?: ReadonlyMap<string, OrderDisputes> | null;
}

// ---- Constants -------------------------------------------------------

const ZERO_REVENUE_BY_METHOD: Record<PaymentMethodKey, number> = {
  card: 0,
  apple_pay: 0,
  google_pay: 0,
  free: 0,
  cash: 0,
  manual: 0,
  card_reader: 0,
  pay_code: 0,
  tap_to_pay: 0,
};

/**
 * EMPTY_SUMMARY — used when event === null OR eventId is not a string.
 * Every numeric field === 0; revenueByMethod has all 8 keys at 0;
 * scansByScanner === {}; discrepancies === []; status === "upcoming";
 * headlineCopy === "" (route uses fallback when headline empty).
 */
export const EMPTY_SUMMARY: ReconciliationSummary = {
  status: "upcoming",
  headlineCopy: "",
  onlineLiveTickets: 0,
  doorLiveTickets: 0,
  compTickets: 0,
  totalLiveTickets: 0,
  onlineRevenue: 0,
  doorRevenue: 0,
  grossRevenue: 0,
  totalRefunded: 0,
  revenueByMethod: { ...ZERO_REVENUE_BY_METHOD },
  expectedPayoutMajor: null,
  stripeFeeOnlineMajor: null,
  doorCardMinglaFee: 0,
  onlineRefunded: 0,
  doorRefunded: 0,
  fullPriceMoney: null,
  currenciesPresent: [],
  currencyBreakdown: [],
  currencyMismatches: [],
  uniqueScannedTickets: 0,
  scanDups: 0,
  scanWrongEvent: 0,
  scanNotFound: 0,
  scanVoid: 0,
  scanCancelled: 0,
  scansByScanner: {},
  unscannedTickets: 0,
  discrepancies: [],
};

// ---- Helpers ---------------------------------------------------------

export { isDoorOrder };

/** Round to 2 decimal places to avoid float drift in revenue arithmetic. */
const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Headline copy lookup — exposed for route consumers + tests.
 * BINDING per SPEC §4.2.1.
 */
export const headlineCopyFor = (status: EventLifecycleStatus): string => {
  switch (status) {
    case "live":
      return "Live · reconciliation in progress";
    case "upcoming":
      return "Upcoming · pre-event door sales";
    case "past":
      return "Ticket sales ended · final reconciliation";
    case "cancelled":
      return "Event cancelled · refund/payout audit";
    default: {
      const _exhaust: never = status;
      return _exhaust;
    }
  }
};

// ---- Aggregator ------------------------------------------------------

/**
 * Deterministic aggregator. Pure — no side effects, no console.log, no async.
 * Handles empty input arrays gracefully (returns zero-counts everywhere).
 * Dedupes scans by ticketId per I-27 defensive contract.
 */
export const computeReconciliation = (
  inputs: ReconciliationInputs,
): ReconciliationSummary => {
  const {
    eventId,
    status,
    currency,
    orderEntries,
    doorEntries,
    scanEntries,
  } = inputs;

  // ---- Tickets (online live, excludes cancelled — refunded-partial keeps live qty - refundedQty) ----
  const eventOrders = orderEntries.filter((o) => o.eventId === eventId);
  // issue #3827 — online "sold", revenue and fees are sales only.
  // issue #4271 — every door sale is counted from the door stream, whatever its
  // method. It holds what the guest was charged, so a figure here equals the door
  // screen's: the orders stream keeps a pay code's ticket base in total_cents.
  const eventSales = eventOrders.filter((o) => !isCompOrder(o) && !isDoorOrder(o));
  const liveOrders = eventSales.filter(
    (o) => o.status === "paid" || o.status === "refunded_partial",
  );
  let onlineLiveTickets = 0;
  for (const order of liveOrders) {
    for (const line of order.lines) {
      onlineLiveTickets += Math.max(0, line.quantity - line.refundedQuantity);
    }
  }

  // ---- Tickets (door live — no status filter; refunded sales still contribute live tickets per OBS-1) ----
  const eventDoorSales = doorEntries.filter((s) => s.eventId === eventId);
  let doorLiveTickets = 0;
  for (const sale of eventDoorSales) {
    for (const line of sale.lines) {
      doorLiveTickets += Math.max(0, line.quantity - line.refundedQuantity);
    }
  }

  // ---- Tickets (guest list: live server comp tickets, issue #3827) ----
  const compTickets = guestListTicketCount(eventOrders);

  const totalLiveTickets = onlineLiveTickets + doorLiveTickets + compTickets;

  const moneySummary = summarizeEventMoney({
    expectedCurrency: currency,
    orders: eventSales,
    doorSales: eventDoorSales,
  });
  const revenueByMethod: Record<PaymentMethodKey, number> = {
    ...ZERO_REVENUE_BY_METHOD,
    ...moneySummary.revenueByMethod,
  };
  const {
    onlineRevenue,
    doorRevenue,
    grossRevenue,
    onlineRefunded,
    doorRefunded,
    totalRefunded,
    expectedPayoutMajor,
    stripeFeeOnlineMajor,
    doorCardMinglaFee,
  } = moneySummary;

  // ---- Scans ----
  const eventScans = scanEntries.filter((s) => s.eventId === eventId);
  let scanDups = 0;
  let scanWrongEvent = 0;
  let scanNotFound = 0;
  let scanVoid = 0;
  let scanCancelled = 0;
  const successTicketIds = new Set<string>();
  const scansByScanner: Record<string, number> = {};
  // Track per-scanner unique-ticket success counts (dedupe by ticketId per scanner)
  const perScannerSuccessTicketIds: Record<string, Set<string>> = {};
  for (const scan of eventScans) {
    if (scan.scanResult === "success") {
      successTicketIds.add(scan.ticketId);
      const key = scan.scannerUserId;
      const set = perScannerSuccessTicketIds[key] ?? new Set<string>();
      set.add(scan.ticketId);
      perScannerSuccessTicketIds[key] = set;
    } else if (scan.scanResult === "duplicate") {
      scanDups += 1;
    } else if (scan.scanResult === "wrong_event") {
      scanWrongEvent += 1;
    } else if (scan.scanResult === "not_found") {
      scanNotFound += 1;
    } else if (scan.scanResult === "void") {
      scanVoid += 1;
    } else if (scan.scanResult === "cancelled_order") {
      scanCancelled += 1;
    }
  }
  const uniqueScannedTickets = successTicketIds.size;
  for (const key of Object.keys(perScannerSuccessTicketIds)) {
    scansByScanner[key] = perScannerSuccessTicketIds[key].size;
  }

  const unscannedTickets = Math.max(0, totalLiveTickets - uniqueScannedTickets);

  // ---- Discrepancies (D1 + D2 + D3 — ADVISORY-only per D-13-4) ----
  const discrepancies: DiscrepancyEntry[] = [];

  // D1 — Auto-check-in mismatch (HIDDEN-1 contract violation surface)
  let d1MissingCount = 0;
  for (const sale of eventDoorSales) {
    const expected = expandDoorTickets(sale.id, sale.lines).map(
      (t) => t.ticketId,
    );
    for (const tid of expected) {
      if (!successTicketIds.has(tid)) d1MissingCount += 1;
    }
  }
  if (d1MissingCount > 0) {
    discrepancies.push({
      kind: "auto_check_in_mismatch",
      copy: `${d1MissingCount} door ticket${d1MissingCount === 1 ? "" : "s"} sold but never scanned in`,
      followupHint:
        "These door tickets were sold but have no check-in recorded. Check them manually with the door scanner.",
    });
  }

  // D2 — Method sum mismatch (sum across 8 method keys MUST equal grossRevenue)
  const methodSum = (Object.keys(revenueByMethod) as PaymentMethodKey[]).reduce(
    (sum, key) => sum + revenueByMethod[key],
    0,
  );
  const d2Diff = Math.abs(grossRevenue - methodSum);
  if (d2Diff > 0.005) {
    discrepancies.push({
      kind: "method_sum_mismatch",
      copy: `${currency === null || currency === undefined ? "—" : formatCurrency(d2Diff, currency)} unattributed across payment methods`,
      followupHint: currency === null || currency === undefined
        ? "Revenue totals differ, but no event currency is available. Review the source records."
        : `Sum-by-method (${formatCurrency(methodSum, currency)}) doesn't equal grand revenue (${formatCurrency(grossRevenue, currency)}). Likely a rounding difference; check the source records.`,
    });
  }

  const fullPriceMoney = summarizeFullPrice({
    orders: eventSales,
    doorSales: eventDoorSales,
    moneyLines: inputs.moneyLines,
    disputes: inputs.disputes,
  });

  // #5022 — with the server's money every currency has its own totals, so no
  // sale is left out. Only the older one-currency totals leave any out.
  const currencyMismatches = fullPriceMoney === null ? moneySummary.mismatches : [];
  for (const mismatch of currencyMismatches) {
    discrepancies.push({
      kind: "method_sum_mismatch",
      copy: `${mismatch.actualCurrency} ${mismatch.source === "order" ? "order" : "door sale"} excluded from ${moneySummary.expectedCurrency ?? "unavailable-currency"} totals`,
      followupHint:
        "Currency mismatch detected. Review the source record before using this reconciliation total for finance.",
    });
  }

  // D3 — Refund status mismatch (failsafe; should be impossible per recordRefund atomicity)
  const d3OrderCount = eventOrders.filter(
    (o) =>
      o.refunds.length > 0 &&
      o.status !== "refunded_full" &&
      o.status !== "refunded_partial",
  ).length;
  const d3DoorCount = eventDoorSales.filter(
    (s) =>
      s.refunds.length > 0 &&
      s.status !== "refunded_full" &&
      s.status !== "refunded_partial",
  ).length;
  const d3Total = d3OrderCount + d3DoorCount;
  if (d3Total > 0) {
    discrepancies.push({
      kind: "refund_status_mismatch",
      copy: `${d3Total} record${d3Total === 1 ? "" : "s"} with refunds but mismatched status`,
      followupHint:
        "Internal data integrity issue — refund applied but parent status didn't flip. Reset client cache + retry.",
    });
  }

  return {
    status,
    headlineCopy: headlineCopyFor(status),
    onlineLiveTickets,
    doorLiveTickets,
    compTickets,
    totalLiveTickets,
    onlineRevenue: round2(onlineRevenue),
    doorRevenue: round2(doorRevenue),
    grossRevenue,
    totalRefunded,
    revenueByMethod,
    expectedPayoutMajor,
    stripeFeeOnlineMajor,
    doorCardMinglaFee,
    onlineRefunded: round2(onlineRefunded),
    doorRefunded: round2(doorRefunded),
    fullPriceMoney,
    moneyCsvLines: fullPriceCsvLines(fullPriceMoney),
    currenciesPresent: moneySummary.currenciesPresent,
    currencyBreakdown: moneySummary.byCurrency,
    currencyMismatches,
    uniqueScannedTickets,
    scanDups,
    scanWrongEvent,
    scanNotFound,
    scanVoid,
    scanCancelled,
    scansByScanner,
    unscannedTickets,
    discrepancies,
  };
};
