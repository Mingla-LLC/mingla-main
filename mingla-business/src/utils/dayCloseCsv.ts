/**
 * #4490 spec 08 O5 part B — the day-close export: one CSV row per payment of
 * the day (the server's rows, never re-added here), delivered on the same
 * download / share path as the guest list (guestCsvExport.exportCsvText):
 * web downloads a file, iOS and Android open the share sheet.
 *
 * Money columns are plain decimal amounts in the day's currency (a currency
 * column says which), so a spreadsheet can add them up. Names only; the
 * server never sends an email.
 *
 * #5022: a server that also sends the day's refund movements adds columns at
 * the end and one row for each movement. Those rows leave the payment columns
 * empty, and payment rows leave the refund columns empty, so adding up any
 * column counts nothing twice ("Refunded" on a payment row already holds that
 * money). Without them the file is exactly what it was.
 */

import { REFUND_COPY } from "../components/venue/till/refundCopy";
import type { DayExport, DayExportRefundRow, DayExportRow, DayPerson } from "../services/venueDayCloseService";
import { csvCell, csvTextCell } from "./csvCell";
import type { ExportResult } from "./guestCsvExport";

// ISO 4217 minor units that are not 2 (the same list the floor PDFs use).
const ZERO_DECIMAL = new Set(["BIF", "CLP", "DJF", "GNF", "ISK", "JPY", "KMF", "KRW", "PYG", "RWF", "UGX", "UYI", "VND",
  "VUV", "XAF", "XOF", "XPF"]);
const THREE_DECIMAL = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

export const DAY_CLOSE_CSV_HEADER = [
  "Paid at",
  "Reference",
  "Check",
  "Payment type",
  "Currency",
  "Amount",
  "Service charge",
  "Tip",
  "Guest-paid fee",
  "Refunded",
  "Taken by",
  "Served by",
  "Late (after close)",
  "Paid after cancel",
] as const;

/** #5022: after the payment columns, only when the server sends refund movements. */
export const DAY_CLOSE_CSV_REFUND_HEADER = [
  "Refund time",
  "Refund",
  "Refund reference",
  "Refund check",
  "Refund type",
  "Refund currency",
  "Refund amount",
  "Refund tip",
  "Refund by",
  "Refund late (after close)",
] as const;

const METHOD: Record<string, string> = {
  cash: "Cash",
  own_machine: "Card machine (yours)",
  tap: "Tap to pay",
  scan_card: "Scan to pay - card",
  scan_transfer: "Scan to pay - bank transfer",
  scan_other: "Scan to pay - other",
  room: "Charge to room",
};

// #4490 08-O5 fix 1 (O5-T2): the money columns stay plain numbers (a
// negative amount is still a number); every other column may hold text a
// person typed (a check name, a staff name), so it is written through the
// shared formula-safe cell (utils/csvCell.csvTextCell).
const AMOUNT_COLUMNS = new Set(["Amount", "Service charge", "Tip", "Guest-paid fee", "Refunded", "Refund amount", "Refund tip"]);
const NUMERIC_AT = new Set([...DAY_CLOSE_CSV_HEADER, ...DAY_CLOSE_CSV_REFUND_HEADER]
  .flatMap((name, i) => (AMOUNT_COLUMNS.has(name) ? [i] : [])));

function rowCells(values: readonly string[]): string {
  return values.map((value, i) => (NUMERIC_AT.has(i) ? csvCell(value) : csvTextCell(value))).join(",");
}

/** A minor amount as a plain decimal ("18500.00", "1200" for zero-decimal currencies). */
export function csvAmount(minor: number, currency: string): string {
  const code = currency.toUpperCase();
  const digits = ZERO_DECIMAL.has(code) ? 0 : THREE_DECIMAL.has(code) ? 3 : 2;
  const factor = 10 ** digits;
  const negative = minor < 0;
  const abs = Math.abs(Math.round(minor));
  const whole = Math.floor(abs / factor);
  const fraction = abs % factor;
  const text = digits === 0 ? String(whole) : `${whole}.${String(fraction).padStart(digits, "0")}`;
  return negative ? `-${text}` : text;
}

function who(p: DayPerson): string {
  if (p.kind === "device") return "Till device";
  if (p.kind === "system") return "Cleared by the Till";
  // #4490 after #4579: the name already reads "Kunle from Mingla" (never an email).
  if (p.kind === "mingla_support") return p.name ?? "Mingla Team";
  return p.name ?? "Team member";
}

export function dayCloseCsvRow(row: DayExportRow, currency: string): string[] {
  return [
    row.paidAtLocal,
    row.reference,
    row.check ?? "",
    METHOD[row.method] ?? "Other",
    currency,
    csvAmount(row.amountMinor, currency),
    csvAmount(row.serviceChargeMinor, currency),
    csvAmount(row.tipMinor, currency),
    csvAmount(row.guestFeeMinor, currency),
    csvAmount(row.refundedMinor, currency),
    who(row.takenBy),
    who(row.server),
    row.late ? "Yes" : "No",
    row.paidAfterCancel ? "Yes" : "No",
  ];
}

/**
 * What happened to the refund, in the Till's own words. The apostrophe is the
 * plain one: some spreadsheets misread a curly one in a CSV.
 */
function refundWords(row: DayExportRefundRow): string {
  switch (row.kind) {
    case "refund":
      // Cash and the venue's own machine are done at once; card money is on its way.
      return row.method === "cash" || row.method === "own_machine" ? REFUND_COPY.doneShort : REFUND_COPY.sentShort;
    case "retried":
      return REFUND_COPY.sentShort;
    case "failed":
      return REFUND_COPY.failed.replace("’", "'");
    case "given_back":
    case "paid_late":
      return REFUND_COPY.doneShort;
    case "paid_after":
      return REFUND_COPY.paidAfter;
    case null:
      return "Other";
    default: {
      const never: never = row.kind;
      return never;
    }
  }
}

export function dayCloseCsvRefundRow(row: DayExportRefundRow, currency: string): string[] {
  return [
    row.atLocal,
    refundWords(row),
    row.reference,
    row.check ?? "",
    METHOD[row.method] ?? "Other",
    currency,
    csvAmount(row.amountMinor, currency),
    csvAmount(row.tipMinor, currency),
    who(row.by),
    row.late ? "Yes" : "No",
  ];
}

export function serializeDayCloseCsv(data: DayExport): string {
  const refunds = data.refundRows;
  const header = refunds === undefined ? DAY_CLOSE_CSV_HEADER : [...DAY_CLOSE_CSV_HEADER, ...DAY_CLOSE_CSV_REFUND_HEADER];
  const noRefund = refunds === undefined ? [] : DAY_CLOSE_CSV_REFUND_HEADER.map(() => "");
  const noPayment = DAY_CLOSE_CSV_HEADER.map(() => "");
  const lines = [header.map((name) => csvTextCell(name)).join(",")];
  for (const row of data.rows) lines.push(rowCells([...dayCloseCsvRow(row, data.currency), ...noRefund]));
  for (const row of refunds ?? []) lines.push(rowCells([...noPayment, ...dayCloseCsvRefundRow(row, data.currency)]));
  return `${lines.join("\r\n")}\r\n`;
}

export function dayCloseCsvFilename(venueName: string, businessDate: string): string {
  const slug = venueName.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "venue";
  return `${slug}-day-close-${businessDate}.csv`;
}

export async function exportDayCloseCsv(data: DayExport): Promise<ExportResult> {
  const { exportCsvText } = await import("./guestCsvDayOrder");
  return exportCsvText(serializeDayCloseCsv(data), dayCloseCsvFilename(data.venueName, data.businessDate), "Export the day");
}
