/**
 * issue #3281 (one-day-left events) — Host's editor reads When from the real
 * dates, never from the published copy.
 *
 * The Lagos Edition's copy (theme.business_event.multiDates) still listed
 * 19 + 20 Dec after 19 Dec was deleted, so the editor re-offered 19 Dec and the
 * next When save would have recreated it. The mode now comes from the event's
 * columns (is_multi_date / is_recurring) and a multi-date event's days from its
 * event_dates rows. The copy only contributes what the rows cannot hold: a
 * day's key and its title/place overrides.
 */
import type {
  MultiDateEntry,
  MultiDateOverrides,
} from "../store/draftEventStore";

export interface EventDateRowForWhen {
  id: string;
  start_at: string;
  end_at: string;
  timezone: string | null;
  occurrence_key: string | null;
  /** issue #3281 — "active" or "cancelled"; optional for older reads. */
  status?: string | null;
}

const BLANK_OVERRIDES: MultiDateOverrides = {
  title: null,
  description: null,
  venueName: null,
  address: null,
  onlineUrl: null,
};

/** The mode the server stores, from the columns (a leaf of its own). */
export { whenModeFromColumns } from "./multiDatePricingMode";

const localParts = (
  iso: string,
  timezone: string,
): { date: string; time: string } | null => {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(ms));
  const get = (type: string): string =>
    parts.find((p) => p.type === type)?.value ?? "";
  // Some engines print midnight as 24:00 with hour12: false.
  const hour = get("hour") === "24" ? "00" : get("hour");
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${hour}:${get("minute")}`,
  };
};

/**
 * A multi-date event's days, one per event_dates row in date order. A row
 * keeps the saved entry with its key (or, failing that, its date and start)
 * for the id and overrides; its date and times always come from the row, and
 * so does `cancelled` (display only, never the saved copy's).
 * Returns null when there is no row to read, so the caller keeps the copy.
 */
export const multiDatesFromEventDates = (
  rows: readonly EventDateRowForWhen[] | undefined,
  saved: readonly MultiDateEntry[] | null,
  fallbackTimezone: string,
): MultiDateEntry[] | null => {
  if (rows === undefined || rows.length === 0) return null;
  const savedList = saved ?? [];
  const used = new Set<string>();
  const sorted = [...rows].sort(
    (a, b) => Date.parse(a.start_at) - Date.parse(b.start_at) || a.id.localeCompare(b.id),
  );
  const out: MultiDateEntry[] = [];
  for (const row of sorted) {
    const tz = row.timezone ?? fallbackTimezone;
    const start = localParts(row.start_at, tz);
    const end = localParts(row.end_at, tz);
    if (start === null || end === null) continue;
    const match =
      savedList.find((e) => row.occurrence_key !== null && e.id === row.occurrence_key && !used.has(e.id)) ??
      savedList.find(
        (e) => e.date === start.date && e.startTime === start.time && !used.has(e.id),
      );
    if (match !== undefined) used.add(match.id);
    out.push({
      id: row.occurrence_key ?? match?.id ?? row.id,
      date: start.date,
      startTime: start.time,
      endTime: end.time,
      overrides: match?.overrides ?? { ...BLANK_OVERRIDES },
      ...(row.status === "cancelled" ? { cancelled: true as const } : {}),
    });
  }
  return out;
};
