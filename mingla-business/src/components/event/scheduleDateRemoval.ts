/**
 * issue #3281 (bundle 5) — which dates a live When save removes, read the way
 * `business_patch_event_when` (20290107003281) removes them, so refund-all is
 * blocked only where the server would refuse (step 10.5b):
 *
 *   - a day the save no longer has (`computeDroppedDates`, the same rule as
 *     validateLiveEventFieldUpdate), and each event_dates row on such a day;
 *   - EXCEPT one occurrence before and one after on a single or recurring
 *     event: P3 matches it and W3 retimes the same row, so nothing is removed.
 *
 * Its own module, imported only by the live editor.
 */
import type { LiveEvent } from "../../store/liveEventStore";
import type { DateRemoval } from "../../services/refundAllPlan";
import {
  computeActiveDates,
  computeDroppedDates,
  type ActiveSchedule,
} from "../../utils/scheduleDateExpansion";

export interface ScheduleDateRow {
  id: string;
  start_at?: string | null;
  timezone?: string | null;
}

type ScheduleFields = Pick<LiveEvent, "whenMode" | "date" | "recurrenceRule" | "multiDates">;

const scheduleOf = (
  event: ScheduleFields,
  patch: Partial<ScheduleFields>,
): ActiveSchedule => ({
  whenMode: patch.whenMode ?? event.whenMode,
  date: patch.date !== undefined ? patch.date : event.date,
  recurrenceRule:
    patch.recurrenceRule !== undefined ? patch.recurrenceRule : event.recurrenceRule,
  multiDates: patch.multiDates !== undefined ? patch.multiDates : event.multiDates,
});

/** A row's local day in its own zone, as the server reads it. */
const localDay = (iso: string, timezone: string): string | null => {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(ms));
    const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")}`;
  } catch {
    return null;
  }
};

const dayOfRows = (
  rows: readonly ScheduleDateRow[] | undefined,
  fallbackTimezone: string,
): Map<string, string> | null => {
  if (rows === undefined || rows.length === 0) return null;
  const out = new Map<string, string>();
  for (const row of rows) {
    if (typeof row.start_at !== "string") return null;
    const day = localDay(row.start_at, row.timezone ?? fallbackTimezone);
    if (day === null) return null;
    out.set(row.id, day);
  }
  return out;
};

export const dateRemovalForSave = (
  event: ScheduleFields & Pick<LiveEvent, "timezone">,
  patch: Partial<ScheduleFields>,
  rows: readonly ScheduleDateRow[] | undefined,
): DateRemoval | null => {
  const before = scheduleOf(event, {});
  const after = scheduleOf(event, patch);
  const occurrencesBefore =
    rows !== undefined && rows.length > 0 ? rows.length : computeActiveDates(before).length;
  if (
    (after.whenMode === "single" || after.whenMode === "recurring") &&
    computeActiveDates(after).length === 1 &&
    occurrencesBefore === 1
  ) {
    return null;
  }
  const dropped = computeDroppedDates(before, after);
  if (dropped.length === 0) return null;
  return { days: new Set(dropped), dayOfDateId: dayOfRows(rows, event.timezone) };
};
