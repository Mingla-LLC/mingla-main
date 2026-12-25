/**
 * issue #3281 PR8 — Day-cell ordering for guest CSV export.
 * Kept out of guestCsvExport.ts so the shared __common chunk does not grow
 * (guests / door / reconciliation / finance all share that module).
 *
 * #5022: this file is the one door to the CSV writer. Every export loads it on
 * press with import(), so the writer is in no page's first download. Importing
 * guestCsvExport from a screen directly puts it back there.
 */

import type { LiveEvent } from "../store/liveEventStore";
import {
  exportCsvText,
  serializeGuestsToCsv,
  type CsvFreeTicketsByOrder,
  type ExportGuestRow,
  type ExportResult,
} from "./guestCsvExport";

export { exportCsvText, exportDoorSalesCsv, exportReconciliationCsv } from "./guestCsvExport";

export type GuestCsvDayCellOrder = {
  ticketDays?: { eventDateIds: string[] }[];
};

export const orderDayCellByOccurrence = (
  order: GuestCsvDayCellOrder,
  dayLabels: ReadonlyMap<string, string>,
): string => {
  const ids = new Set<string>();
  for (const t of order.ticketDays ?? []) {
    for (const id of t.eventDateIds) ids.add(id);
  }
  if (ids.size === 0) return "";
  // A pass that covers every labelled day → "All N dates".
  const allIds = [...dayLabels.keys()];
  if (
    allIds.length >= 2 &&
    ids.size === allIds.length &&
    allIds.every((id) => ids.has(id))
  ) {
    return `All ${allIds.length} dates`;
  }
  // Sort by the event's date order (Map insertion = occurrence start order),
  // never lexicographic label order. Ids on the order but missing from
  // dayLabels stay omitted (#9).
  const labels: string[] = [];
  for (const id of allIds) {
    if (!ids.has(id)) continue;
    const label = dayLabels.get(id);
    if (label !== undefined && label.length > 0) labels.push(label);
  }
  return labels.join("; ");
};

const csvEscapeDay = (value: string): string => {
  if (
    value.includes(",") ||
    value.includes('"') ||
    value.includes("\n") ||
    value.includes("\r")
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
};

/** Split RFC 4180 records; CRLF inside quotes stays inside the same record. */
export const splitCsvRecords = (csv: string): string[] => {
  const records: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < csv.length; i += 1) {
    const ch = csv[i] ?? "";
    if (ch === '"') {
      inQuotes = !inQuotes;
      cur += ch;
      continue;
    }
    if (!inQuotes && ch === "\r" && csv[i + 1] === "\n") {
      records.push(cur);
      cur = "";
      i += 1;
      continue;
    }
    if (!inQuotes && ch === "\n") {
      records.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.length > 0 || csv.endsWith("\n") || csv.endsWith("\r\n")) {
    records.push(cur);
  }
  return records;
};

const lastUnquotedComma = (line: string): number => {
  let inQuotes = false;
  let last = -1;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      last = i;
    }
  }
  return last;
};

const daySourceForRow = (row: ExportGuestRow): GuestCsvDayCellOrder => {
  if (row.kind === "order") return row.order;
  return {};
};

/**
 * Same as serializeGuestsToCsv, but the Day column uses occurrence order /
 * "All N dates" without growing the shared guestCsvExport __common module.
 * Record splitting respects quoted CRLF so notes cannot desync rowIdx.
 */
/**
 * issue #3281 — the "Booked start" cell: "2026-11-14 19:30", the offering's
 * wall clock, sortable and locale-free so a spreadsheet reads it the same
 * everywhere. Blank when there is no readable booked start. An unknown or
 * missing zone reads as UTC, never the phone's zone. Lives here, in the
 * on-intent CSV chunk, so the eager web chunk does not carry it (#3493).
 */
export const bookedStartCsvCell = (
  iso: string | null | undefined,
  timeZone: string | null | undefined,
): string => {
  const d = new Date(typeof iso === "string" && iso.trim() !== "" ? iso : NaN);
  if (Number.isNaN(d.getTime())) return "";
  const shape: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  };
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", { ...shape, timeZone: timeZone || "UTC" }).formatToParts(d);
  } catch {
    parts = new Intl.DateTimeFormat("en-CA", { ...shape, timeZone: "UTC" }).formatToParts(d);
  }
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
};

export const serializeGuestsToCsvByOccurrence = (
  rows: ExportGuestRow[],
  dayLabels: ReadonlyMap<string, string> = new Map(),
  /** issue #3281 — the offering's zone, for the "Booked start" column. */
  timeZone: string | null = null,
  /** issue #4830 — the server's free tickets per order (Free, Outside capacity). */
  freeByOrderId?: CsvFreeTicketsByOrder,
): string => {
  const raw = serializeGuestsToCsv(
    rows,
    undefined,
    dayLabels,
    (iso) => bookedStartCsvCell(iso, timeZone),
    freeByOrderId,
  );
  const records = splitCsvRecords(raw);
  if (records.length === 0) return raw;
  const out: string[] = [];
  let rowIdx = 0;
  for (let i = 0; i < records.length; i += 1) {
    const line = records[i] ?? "";
    if (i === 0 || line.length === 0 || line.startsWith("#")) {
      out.push(line);
      continue;
    }
    const row = rows[rowIdx];
    rowIdx += 1;
    if (row === undefined) {
      out.push(line);
      continue;
    }
    const day = orderDayCellByOccurrence(daySourceForRow(row), dayLabels);
    const comma = lastUnquotedComma(line);
    if (comma < 0) {
      out.push(line);
      continue;
    }
    out.push(`${line.slice(0, comma + 1)}${csvEscapeDay(day)}`);
  }
  return `${out.join("\r\n")}\r\n`;
};

export const exportGuestsCsvByOccurrence = async (args: {
  event: LiveEvent;
  rows: ExportGuestRow[];
  dayLabels?: ReadonlyMap<string, string>;
  freeByOrderId?: CsvFreeTicketsByOrder;
}): Promise<ExportResult> => {
  const csv = serializeGuestsToCsvByOccurrence(
    args.rows,
    args.dayLabels ?? new Map(),
    args.event.timezone,
    args.freeByOrderId,
  );
  const ymd = new Date().toISOString().slice(0, 10);
  const filename = `${args.event.eventSlug}-guest-list-${ymd}.csv`;
  return exportCsvText(csv, filename, "Export guest list");
};
