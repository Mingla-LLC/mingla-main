/**
 * guestCsvExport — CSV serialization + platform-specific download for J-G6.
 *
 * Cycle 10: client-only. iOS/Android use expo-file-system + expo-sharing;
 * Web uses Blob + anchor-download. Filename format:
 * `{event-slug}-guest-list-{YYYY-MM-DD}.csv`. RFC 4180 quoting.
 *
 * Cycle 12: extended with `kind: "door"` rows; door-only export wrapper.
 *
 * Cycle 13 (DEC-095 D-13-8): extended `serializeGuestsToCsv` with
 * Gross/Refunded/Net columns at positions 12-14 + optional summary stanza
 * preamble (5 lines starting with `#`) + new `exportReconciliationCsv`
 * wrapper for J-R3 reconciliation export. Native CSV degradation
 * (D-CYCLE10-IMPL-1 — Share.share text-content) persists.
 *
 * Per Cycle 10 SPEC §4.8 + Cycle 12 SPEC §4.20 + Cycle 13 SPEC §4.2.3.
 */

import { Platform, Share } from "react-native";

import { currencyCodeOrNull, majorFromMinor } from "./currency";
import { csvCell, csvTextCell } from "./csvCell";
import type { LiveEvent } from "../store/liveEventStore";
import type { OrderRecord } from "../store/orderStore";
import { isCompOrder } from "./compOrders";
import {
  PAYMENT_METHOD_LABELS,
  orderPaymentMethodLabel,
} from "./paymentMethodLabels";
import { doorSaleMoney } from "./moneySummary";
import { isDoorOrder } from "./isDoorOrder";
import type { OrderMoneyLines } from "@mingla/offering-rendering/orderMoneyLines";
import { fullPriceRows, paidByRows, type FullPriceMoney } from "./fullPriceMoney";
import type { ReconciliationSummary } from "./reconciliation";
import type {
  DoorPaymentMethod,
  DoorSaleRecord,
} from "../types/doorSales";

// Re-typed locally to avoid importing the screen-level GuestRow shape
// here (keeps the utility decoupled from the J-G1 implementation).
//
// Cycle 12: extended with `kind: "door"` rows. CSV grouping: each row's
// "Kind" column is ONLINE | COMP | DOOR per SPEC §4.20. issue #3827: COMP rows
// are guest-list ORDERS (source = comp), not device-only entries.
export type ExportGuestRow =
  | { kind: "order"; id: string; order: OrderRecord; sortKey: string }
  | { kind: "door"; id: string; sale: DoorSaleRecord; sortKey: string };

// The cell owner is utils/csvCell (#4490 08-O5 fix 1 moved this body there
// unchanged, so the day-close export quotes exactly the same way).
//
// #4490 08-O5 fix 2: every text column goes through csvTextCell, so a guest's
// typed name, a note or a link label that starts with = + - @ is written as
// text, never run as a spreadsheet formula. The four number columns (Quantity,
// Gross, Refunded, Net) stay csvCell, so a negative amount stays a number.
// #5022 — Full price (19), Discounts (20) and Buyers paid (21) are numbers.
// #4830 — Free (17) and Outside capacity (18) are counts, so numbers too.
const NUMBER_COLUMNS: ReadonlySet<number> = new Set([5, 11, 13, 15, 17, 18, 19, 20, 21]);

/** #4830 — the server's free tickets per order (issue_4830_event_free_tickets). */
export type CsvFreeTicketsByOrder = ReadonlyMap<
  string,
  { freeQty: number; outsideCapacityQty: number }
>;
const csvRow = (fields: readonly (string | null)[]): string =>
  fields.map((f, i) => (NUMBER_COLUMNS.has(i) ? csvCell(f) : csvTextCell(f))).join(",");

const formatYmd = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

const formatYmdToday = (): string => formatYmd(new Date().toISOString());

const orderStatusLabel = (status: OrderRecord["status"]): string => {
  if (status === "paid") return "Paid";
  if (status === "refunded_full") return "Refunded";
  if (status === "refunded_partial") return "Refunded (partial)";
  if (status === "cancelled") return "Cancelled";
  const _exhaust: never = status;
  return _exhaust;
};

const orderTicketSummary = (lines: OrderRecord["lines"]): string =>
  lines.map((l) => l.ticketNameAtPurchase).join("; ");

const orderQuantity = (lines: OrderRecord["lines"]): number =>
  lines.reduce((s, l) => s + l.quantity, 0);

// Cycle 12 — door sale helpers
const doorTicketSummary = (lines: DoorSaleRecord["lines"]): string =>
  lines.map((l) => l.ticketNameAtSale).join("; ");

const doorQuantity = (lines: DoorSaleRecord["lines"]): number =>
  lines.reduce((s, l) => s + l.quantity, 0);

const doorPaymentLabel = (method: DoorPaymentMethod): string => {
  switch (method) {
    case "cash":
    case "manual":
    case "card_reader":
    case "pay_code":
    case "tap_to_pay":
      return PAYMENT_METHOD_LABELS[method];
    default: {
      const _exhaust: never = method;
      return _exhaust;
    }
  }
};

const doorStatusLabel = (status: DoorSaleRecord["status"]): string => {
  if (status === "completed") return "Door (paid)";
  if (status === "refunded_full") return "Door (refunded)";
  if (status === "refunded_partial") return "Door (refunded partial)";
  const _exhaust: never = status;
  return _exhaust;
};

/**
 * Cycle 13 (DEC-095 D-13-8): summary stanza shape — 5 lines of `#`-prefixed
 * comment metadata prepended to the CSV when reconciliation export is fired.
 * Spreadsheet apps typically skip `#`-prefixed lines (RFC 4180 leaves comment
 * conventions to consumers; Excel + Google Sheets both treat them as data
 * unless explicitly skipped — operator may need to filter row 1-5 manually
 * during import). Acceptable: the data still imports; comment lines are
 * discarded once.
 */
export interface ReconciliationCsvSummary {
  eventName: string;
  status: string;
  totalLiveTickets: number;
  grossRevenue: number;
  totalRefunded: number;
  netRevenue: number;
  uniqueScannedTickets: number;
  // #962 G18 — null when the brand has no established currency; the preamble
  // lines then carry NO currency code (never a fabricated "GBP").
  currency: string | null;
  currenciesPresent?: string[];
  currencyMismatchCount?: number;
  /** issue #5022 — from full price to what the host gets, per currency. */
  fullPriceMoney?: readonly FullPriceMoney[] | null;
}

const formatMoneyForCsv = (n: number): string => n.toFixed(2);

/** A server amount in the currency's smallest unit, as the other cells read. */
const minorForCsv = (minor: number, currency: string): string =>
  formatMoneyForCsv(majorFromMinor(minor, currency));

/**
 * issue #2160 — the "Day" cell for one ONLINE order.
 *
 * A roster you cannot export is half a roster, so the day dimension has to
 * reach the CSV. Rules, in order:
 *   * an order whose passes carry NO days           -> "" (not day-scoped)
 *   * every pass on the SAME single day             -> that day's label
 *   * passes spanning several days                  -> all of them, "; "-joined
 * Labels come from `dayLabels`, the SAME map the on-screen chips render from,
 * so the export can never disagree with the screen. An id with no label is
 * omitted rather than printed raw — a uuid in a spreadsheet cell is noise, and
 * inventing a date would be worse (Constitution #9).
 */
export const orderDayCell = (
  order: { ticketDays?: { eventDateIds: string[] }[] },
  dayLabels: ReadonlyMap<string, string>,
): string => {
  const ids = new Set<string>();
  for (const t of order.ticketDays ?? []) {
    for (const id of t.eventDateIds) ids.add(id);
  }
  if (ids.size === 0) return "";
  const labels: string[] = [];
  for (const id of ids) {
    const label = dayLabels.get(id);
    if (label !== undefined && label.length > 0) labels.push(label);
  }
  return labels.sort().join("; ");
};

export const serializeGuestsToCsv = (
  rows: ExportGuestRow[],
  summary?: ReconciliationCsvSummary,
  /**
   * issue #2160 — `event_dates.id` -> human day label, for the "Day" column.
   * Absent or empty (every single-date event) => the column is still emitted
   * but every cell is blank, so the header row stays stable for anything
   * parsing this file by position.
   */
  dayLabels: ReadonlyMap<string, string> = new Map(),
  /**
   * issue #3281 — writes the "Booked start" cell (guestCsvDayOrder.ts's
   * bookedStartCsvCell, which every export path loads on intent). Absent =>
   * blank cells.
   */
  bookedCell: (iso: string | null | undefined) => string = () => "",
  /**
   * issue #4830 — the server's free tickets per order id. Absent (not loaded)
   * => blank cells, never a guessed 0.
   */
  freeByOrderId?: CsvFreeTicketsByOrder,
  /**
   * issue #5022 — the server's money per order id. Absent, or an order it did
   * not answer for => blank cells, never a guess.
   */
  moneyLines?: ReadonlyMap<string, OrderMoneyLines> | null,
): string => {
  const moneyCells = (orderId: string): [string, string, string] => {
    const money = moneyLines?.get(orderId);
    return money === undefined
      ? ["", "", ""]
      : [
          minorForCsv(money.listMinor, money.currency),
          minorForCsv(money.reductionMinor, money.currency),
          minorForCsv(money.paidMinor, money.currency),
        ];
  };
  const freeCells = (orderId: string): [string, string] => {
    if (freeByOrderId === undefined) return ["", ""];
    const entry = freeByOrderId.get(orderId);
    return [String(entry?.freeQty ?? 0), String(entry?.outsideCapacityQty ?? 0)];
  };
  // Cycle 12 — added "Kind" column at front (ONLINE | COMP | DOOR) +
  // "Payment method" column (online sales: card/apple/google; door sales:
  // cash/manual/buyer's phone/tap to pay; comps: blank).
  // Cycle 13 — added "Gross", "Refunded", "Net" columns at positions 12-14
  // for accountant-friendly per-row refund attribution (DEC-095 D-13-8).
  const headers = [
    "Kind",
    "Name",
    "Email",
    "Phone",
    "Ticket type",
    "Quantity",
    "Status",
    "Payment method",
    "Order/Sale ID",
    "Date",
    "Notes",
    "Gross",
    "Currency",
    "Refunded",
    "Refunded currency",
    "Net",
    "Net currency",
    // issue #4830 — the offer's free tickets on the row, and how many of them
    // sit outside capacity. Inserted right after the money columns, so the
    // first 17 keep their index and the last three (Came with, Booked start,
    // Day) keep their place from the end.
    "Free",
    "Outside capacity",
    // issue #5022 — the server's own figures, in "Currency". Inserted here for
    // the same reason: earlier and last columns keep their place.
    "Full price",
    "Discounts",
    "Buyers paid",
    // issue #3827 — the guest a named plus-one came with. Inserted BEFORE
    // "Day" so the first 17 columns keep their index and "Day" stays last.
    "Via link",
    "Came with",
    // issue #3281 — the start the guest booked on an open-daily experience,
    // as the offering's wall clock. Inserted BEFORE "Day" like #3827: "Day"
    // must stay last (guestCsvDayOrder rewrites the last cell).
    "Booked start",
    // issue #2160 — APPENDED LAST so every existing column keeps its index.
    // Blank for door sales and any pass that is not day-scoped.
    "Day",
  ];

  // Cycle 13 — optional summary stanza (5 lines of `#`-prefixed metadata)
  // prepended to the CSV when reconciliation export is fired.
  const stanzaLines: string[] = [];
  if (summary !== undefined) {
    stanzaLines.push(`# ${summary.eventName} — ${summary.status}`);
    stanzaLines.push(
      `# Tickets: ${summary.totalLiveTickets} live · ${summary.uniqueScannedTickets} scanned`,
    );
    // #962 G18 — append the currency code ONLY when the brand has one; a
    // pre-bank brand (0 orders, all totals 0) emits no fabricated "GBP".
    const cur = summary.currency ? ` ${summary.currency}` : "";
    const fullPriceMoney = summary.fullPriceMoney ?? [];
    if (fullPriceMoney.length === 0) {
      // #5022 — the older figures: gross here is what is left after refunds.
      stanzaLines.push(`# Revenue: gross ${formatMoneyForCsv(summary.grossRevenue)}${cur}`);
      stanzaLines.push(`# Refunded: ${formatMoneyForCsv(summary.totalRefunded)}${cur}`);
      stanzaLines.push(`# Net: ${formatMoneyForCsv(summary.netRevenue)}${cur}`);
      if (summary.totalRefunded > 0) stanzaLines.push("# Gross and net are after refunds");
    }
    for (const money of fullPriceMoney) {
      for (const row of fullPriceRows(money)) {
        stanzaLines.push(
          `# ${row.label}: ${
            row.amountMinor === null
              ? "not available"
              : `${row.minus && row.amountMinor > 0 ? "-" : ""}${minorForCsv(row.amountMinor, money.currency)} ${money.currency}`
          }`,
        );
        if (row.key === "buyersPaid") {
          for (const way of paidByRows(money)) {
            stanzaLines.push(
              `# Paid by ${way.label}: ${minorForCsv(way.amountMinor, money.currency)} ${money.currency}`,
            );
          }
        }
      }
    }
    if (summary.currenciesPresent !== undefined && summary.currenciesPresent.length > 1) {
      stanzaLines.push(`# Currencies present: ${summary.currenciesPresent.join(", ")}`);
    }
    if ((summary.currencyMismatchCount ?? 0) > 0) {
      stanzaLines.push(`# Currency mismatches excluded from${cur} totals: ${summary.currencyMismatchCount}`);
    }
  }

  const lines: string[] = [...stanzaLines, headers.join(",")];

  for (const row of rows) {
    if (row.kind === "order" && isCompOrder(row.order)) {
      // issue #3827 — a guest-list ticket: no money, ever.
      const o = row.order;
      const fields = [
        "COMP",
        o.buyer.name,
        o.buyer.email,
        o.buyer.phone,
        orderTicketSummary(o.lines),
        String(orderQuantity(o.lines)),
        o.status === "cancelled" ? "Cancelled" : "Guest list",
        "Guest list",
        o.id,
        formatYmd(o.paidAt),
        o.compReason ?? "",
        "0.00",
        "",
        "0.00",
        "",
        "0.00",
        "",
        ...freeCells(o.id),
        "", "", "",
        o.viaLinkLabel ?? "",
        o.partyLeadOrderId !== null && o.partyLeadOrderId !== undefined ? o.partyLeadName ?? "" : "",
        bookedCell(o.bookedStartAt),
        orderDayCell(o, dayLabels),
      ];
      lines.push(csvRow(fields));
    } else if (row.kind === "order") {
      const o = row.order;
      const grossPaid = o.totalGbpAtPurchase;
      const refunded = o.refundedAmountGbp;
      const net = Math.max(0, grossPaid - refunded);
      const fields = [
        "ONLINE",
        o.buyer.name,
        o.buyer.email,
        o.buyer.phone,
        orderTicketSummary(o.lines),
        String(orderQuantity(o.lines)),
        orderStatusLabel(o.status),
        orderPaymentMethodLabel(o),
        o.id,
        formatYmd(o.paidAt),
        "",
        formatMoneyForCsv(grossPaid),
        o.currency,
        formatMoneyForCsv(refunded),
        o.currency,
        formatMoneyForCsv(net),
        o.currency,
        ...freeCells(o.id),
        ...moneyCells(o.id),
        o.viaLinkLabel ?? "",
        "",
        bookedCell(o.bookedStartAt),
        orderDayCell(o, dayLabels),
      ];
      lines.push(csvRow(fields));
    } else {
      // Cycle 12 — door sale row.
      const s = row.sale;
      const buyerName = s.buyerName.length > 0 ? s.buyerName : "Walk-up";
      const money = doorSaleMoney(s);
      const fields = [
        "DOOR",
        buyerName,
        s.buyerEmail,
        s.buyerPhone,
        doorTicketSummary(s.lines),
        String(doorQuantity(s.lines)),
        doorStatusLabel(s.status),
        doorPaymentLabel(s.paymentMethod),
        s.id,
        formatYmd(s.recordedAt),
        s.notes,
        formatMoneyForCsv(money.charged),
        s.currency,
        formatMoneyForCsv(money.refunded),
        s.currency,
        // Blank while a card refund's fee is unconfirmed: never a guess.
        money.net === null ? "" : formatMoneyForCsv(money.net),
        s.currency,
        ...freeCells(s.id),
        ...moneyCells(s.id),
        // A door sale is rung up on the night, so its day is the night it was
        // rung up on — not a chosen occurrence. Left blank rather than guessed.
        // Via link, Came with, Booked start, Day.
        "",
        "",
        "",
        "",
      ];
      lines.push(csvRow(fields));
    }
  }

  return `${lines.join("\r\n")}\r\n`;
};

const downloadCsvWeb = (csv: string, filename: string): void => {
  // Web-only path — guard via Platform.OS check before calling.
  // Use globalThis to avoid TS errors on RN where document/URL don't exist.
  const g = globalThis as unknown as {
    Blob?: typeof Blob;
    URL?: typeof URL;
    document?: Document;
  };
  if (g.Blob === undefined || g.URL === undefined || g.document === undefined) {
    throw new Error("Web download primitives not available");
  }
  const blob = new g.Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = g.URL.createObjectURL(blob);
  const anchor = g.document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  g.document.body.appendChild(anchor);
  anchor.click();
  g.document.body.removeChild(anchor);
  g.URL.revokeObjectURL(url);
};

/**
 * Cycle 13 v2 — Export-result discriminator (D-CYCLE13-IMPL-6 fix).
 *
 * Const #3 — no silent failures. Native Share.share() resolves on BOTH
 * sharedAction (user picked a destination) AND dismissedAction (user
 * dismissed the share sheet). Pre-rework code awaited without checking
 * result.action and toasted success unconditionally — meaning a dismissed
 * share sheet still fired a "successfully exported" toast (caught at
 * Cycle 13 device smoke 2026-05-04).
 *
 * The rework returns a discriminated union so callers can adapt their toast
 * copy honestly:
 *   - "downloaded" → web Blob+anchor.click() actually fired
 *   - "shared" → native share sheet completed (user picked Mail/Notes/etc.)
 *   - "dismissed" → native share sheet dismissed (user backed out — silent toast)
 *
 * The TRANSITIONAL native-Share-text-content limitation (D-CYCLE10-IMPL-1)
 * persists; full file-share UX (`expo-sharing` + `expo-file-system` install +
 * Sharing.shareAsync()) defers to B-cycle.
 */
export type ExportResult =
  | { method: "downloaded" }
  | { method: "shared" }
  | { method: "dismissed" };

const downloadCsvNative = async (
  csv: string,
  filename: string,
  dialogTitle = "Export guest list",
): Promise<"shared" | "dismissed"> => {
  // [TRANSITIONAL] Native CSV file export is degraded — RN built-in
  // Share API can't share files directly without expo-sharing +
  // expo-file-system (not installed in mingla-business). For now,
  // share the CSV text content; operators can paste/import in their
  // target app or copy to clipboard. B-cycle exit: Discovery D-CYCLE10-IMPL-1
  // recommends adding expo-sharing + expo-file-system in a future
  // cycle to enable proper file-share UX on iOS/Android.
  //
  // Cycle 13 v2 (D-CYCLE13-IMPL-6): capture result.action so callers can
  // toast honestly. RN's Share.share() returns
  // { action: "sharedAction" | "dismissedAction"; activityType?: string }.
  // SHARE-NON-CONTENT:file-export
  const result = await Share.share(
    {
      message: csv,
      title: filename,
    },
    {
      dialogTitle,
      subject: filename,
    },
  );
  return result.action === "sharedAction" ? "shared" : "dismissed";
};

/**
 * Shared CSV delivery primitive for reports that already own their serializer.
 * This keeps file-export shares on the one explicitly allowlisted path.
 */
export const exportCsvText = async (
  csv: string,
  filename: string,
  dialogTitle = "Export CSV",
): Promise<ExportResult> => {
  if (Platform.OS === "web") {
    downloadCsvWeb(csv, filename);
    return { method: "downloaded" };
  }
  const action = await downloadCsvNative(csv, filename, dialogTitle);
  return { method: action };
};

// ---- Cycle 12 — door-sales-only export (J-D5 reconciliation) -------

export interface ExportDoorSalesCsvArgs {
  event: LiveEvent;
  sales: DoorSaleRecord[];
}

export const exportDoorSalesCsv = async (
  args: ExportDoorSalesCsvArgs,
): Promise<ExportResult> => {
  // Reuse the merged serializer with door-only rows for consistent CSV shape.
  const rows: ExportGuestRow[] = args.sales.map((s) => ({
    kind: "door",
    id: s.id,
    sale: s,
    sortKey: s.recordedAt,
  }));
  const csv = serializeGuestsToCsv(rows);
  const filename = `${args.event.eventSlug}-door-sales-${formatYmdToday()}.csv`;
  if (Platform.OS === "web") {
    downloadCsvWeb(csv, filename);
    return { method: "downloaded" };
  }
  const action = await downloadCsvNative(csv, filename);
  return { method: action };
};

// ---- Cycle 13 — cross-source reconciliation export (J-R3) -----------

export interface ExportReconciliationCsvArgs {
  event: LiveEvent;
  /** Pre-filtered (eventId-scoped) at the route layer. */
  orders: OrderRecord[];
  doorSales: DoorSaleRecord[];
  /** ReconciliationSummary from computeReconciliation; populates the 5-line summary stanza prefix. */
  summary: ReconciliationSummary;
  /**
   * issue #3281 — writes the "Booked start" cell in the event's zone
   * (guestCsvDayOrder's bookedStartCsvCell, which the caller loads on intent;
   * importing it here would be a require cycle). Absent => blank cells.
   */
  bookedCell?: (iso: string | null | undefined) => string;
  /** issue #5022 — the server's money per order id; blank cells without it. */
  moneyLines?: ReadonlyMap<string, OrderMoneyLines> | null;
}

/**
 * Cycle 13 J-R3 reconciliation export (DEC-095 D-13-7 + D-13-8 + D-13-9).
 * - Joins orders + door sales + comps into a single newest-first ledger
 * - Prepends 5-line summary stanza (event name + status + tickets + revenue + refunded + net)
 * - 14-column row shape (Kind/Name/Email/Phone/Ticket type/Quantity/Status/Payment method/ID/Date/Notes/Gross/Refunded/Net)
 * - Filename `{slug}-reconciliation-{YYYY-MM-DD}.csv`
 * - Web: Blob + anchor-download. Native: Share.share text content (TRANSITIONAL D-CYCLE10-IMPL-1).
 *
 * PDF DEFERRED to B-cycle email-attachment-via-Resend per D-13-7 (no expo-print dep).
 */
export const reconciliationCsvRows = (
  args: Pick<ExportReconciliationCsvArgs, "orders" | "doorSales">,
): ExportGuestRow[] => {
  const rows: ExportGuestRow[] = [
    // issue #4271 — each door sale once: as its DOOR row, which holds the charge.
    ...args.orders.filter((o) => !isDoorOrder(o)).map(
      (o): ExportGuestRow => ({
        kind: "order",
        id: o.id,
        order: o,
        sortKey: o.paidAt,
      }),
    ),
    ...args.doorSales.map(
      (s): ExportGuestRow => ({
        kind: "door",
        id: s.id,
        sale: s,
        sortKey: s.recordedAt,
      }),
    ),
  ];
  // Newest-first sort (sales, guest list and door) for consistent reading
  rows.sort((a, b) =>
    a.sortKey > b.sortKey ? -1 : a.sortKey < b.sortKey ? 1 : 0,
  );
  return rows;
};

export const exportReconciliationCsv = async (
  args: ExportReconciliationCsvArgs,
): Promise<ExportResult> => {
  const rows = reconciliationCsvRows(args);

  const stanza: ReconciliationCsvSummary = {
    eventName: args.event.name,
    status: args.summary.headlineCopy,
    totalLiveTickets: args.summary.totalLiveTickets,
    grossRevenue: args.summary.grossRevenue,
    totalRefunded: args.summary.totalRefunded,
    // grossRevenue is already net of refunds (live amount); we surface it again
    // here under "Net" so the 5-line preamble reads cleanly to an accountant.
    // issue #4271: less Mingla's fee on card door sales, as the door screen's NET.
    netRevenue: Math.round((args.summary.grossRevenue - args.summary.doorCardMinglaFee) * 100) / 100,
    uniqueScannedTickets: args.summary.uniqueScannedTickets,
    // #962 G18 — null when unset; the serializer omits the currency code.
    currency: currencyCodeOrNull(args.event.currency),
    currenciesPresent: args.summary.currenciesPresent,
    currencyMismatchCount: args.summary.currencyMismatches.length,
    fullPriceMoney: args.summary.fullPriceMoney,
  };

  // issue #3281 — the same offering zone as the guest export, so one order's
  // booked start reads the same in both files.
  const csv = serializeGuestsToCsv(rows, stanza, undefined, args.bookedCell, undefined, args.moneyLines);
  const filename = `${args.event.eventSlug}-reconciliation-${formatYmdToday()}.csv`;
  if (Platform.OS === "web") {
    downloadCsvWeb(csv, filename);
    return { method: "downloaded" };
  }
  const action = await downloadCsvNative(csv, filename);
  return { method: action };
};
