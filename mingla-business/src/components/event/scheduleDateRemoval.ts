/**
 * issue #3281 (bundle 5) — which dates a live When save removes, read the way
 * `business_patch_event_when` (20290107003281) removes them, so refund-all is
 * blocked only where the server would refuse (step 10.5b):
 *
 *   - rows known: an event_dates row is removed when its local day (in the
 *     row's own zone) is not a day of the NEW schedule. The server matches
 *     every existing row against the new targets and P0-P2 never cross a
 *     local day, so a row whose day has no target is removed. A recurring
 *     schedule's days are the server's window (issue_3313_recurrence_occurrences):
 *     every date already started plus the next 52, walked without the
 *     client's 52-from-the-first-date cap, so a row past that window is
 *     removed, as on the server. A date that may or may not have started
 *     counts as upcoming, which can only end the window early (the safe side).
 *   - rows unknown: the days the client's expansion drops
 *     (`computeDroppedDates`, the rule validateLiveEventFieldUpdate uses).
 *   - EXCEPT exactly one occurrence before and exactly one after on a single
 *     or recurring event: P3 matches it and W3 retimes the same row, so
 *     nothing is removed.
 *
 * Its own module, imported only by the live editor.
 */
import type { LiveEvent } from "../../store/liveEventStore";
import type { DateRemoval } from "../../services/refundAllPlan";
import { expandRecurrenceToDates } from "../../utils/recurrenceRule";
import { zonedInstantIso } from "../../utils/offeringZoneClock";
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

type ScheduleFields = Pick<
  LiveEvent,
  "whenMode" | "date" | "recurrenceRule" | "multiDates" | "timezone"
> & { doorsOpen?: string | null };

/** The server keeps this many upcoming recurring dates (p_max_forward). */
const SERVER_FORWARD = 52;
/** No count cap: the walk ends at the rule's end or the five-year safety, as the server's does. */
const UNCAPPED = Number.POSITIVE_INFINITY;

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

/** The local day (YYYY-MM-DD) of an instant in a zone, as `AT TIME ZONE` reads it. */
const localDay = (ms: number, timezone: string): string | null => {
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

/**
 * Each row's local day in its own zone. `event_dates.timezone` is NOT NULL on
 * the server (default 'UTC', baseline schema) and every When save relabels
 * every row to the event's zone (W4), so a row read without its zone is in the
 * event's stored zone (the one before this save), not the zone the save sets.
 */
const dayOfRows = (
  rows: readonly ScheduleDateRow[] | undefined,
  storedTimezone: string,
): Map<string, string> | null => {
  if (rows === undefined || rows.length === 0) return null;
  const out = new Map<string, string>();
  for (const row of rows) {
    if (typeof row.start_at !== "string") return null;
    const day = localDay(Date.parse(row.start_at), row.timezone ?? storedTimezone);
    if (day === null) return null;
    out.set(row.id, day);
  }
  return out;
};

const isoDay = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * The local days the server builds targets for after this save (step 10.1),
 * in order. A recurring rule: every date already started, then the next 52 at
 * the new doors time in the new zone.
 */
const serverTargetDays = (
  after: ActiveSchedule,
  timezone: string,
  doorsOpen: string | null,
  nowMs: number,
): string[] => {
  if (after.whenMode === "multi_date") {
    return [...new Set((after.multiDates ?? []).map((m) => m.date))].sort();
  }
  if (after.date === null) return [];
  if (after.whenMode === "single" || after.recurrenceRule === null) return [after.date];
  const today = localDay(nowMs, timezone);
  const out: string[] = [];
  let upcoming = 0;
  for (const date of expandRecurrenceToDates(after.recurrenceRule, after.date, UNCAPPED)) {
    const day = isoDay(date);
    const startIso = today === day ? zonedInstantIso(day, doorsOpen, timezone) : null;
    const started =
      today !== null &&
      (day < today || (startIso !== null && Date.parse(startIso) <= nowMs));
    if (!started) {
      if (upcoming >= SERVER_FORWARD) break;
      upcoming += 1;
    }
    out.push(day);
  }
  return out;
};

export const dateRemovalForSave = (
  event: ScheduleFields,
  patch: Partial<ScheduleFields>,
  rows: readonly ScheduleDateRow[] | undefined,
  nowMs: number = Date.now(),
): DateRemoval | null => {
  const before = scheduleOf(event, {});
  const after = scheduleOf(event, patch);
  const dayOfDateId = dayOfRows(rows, event.timezone);
  const afterDays =
    dayOfDateId === null
      ? computeActiveDates(after)
      : serverTargetDays(
          after,
          patch.timezone ?? event.timezone,
          patch.doorsOpen !== undefined ? patch.doorsOpen : (event.doorsOpen ?? null),
          nowMs,
        );
  const occurrencesBefore =
    rows !== undefined && rows.length > 0 ? rows.length : computeActiveDates(before).length;
  if (
    (after.whenMode === "single" || after.whenMode === "recurring") &&
    afterDays.length === 1 &&
    occurrencesBefore === 1
  ) {
    return null;
  }
  if (dayOfDateId === null) {
    const dropped = computeDroppedDates(before, after);
    return dropped.length === 0 ? null : { days: new Set(dropped), dayOfDateId: null };
  }
  const kept = new Set(afterDays);
  const removed = new Set([...dayOfDateId.values()].filter((day) => !kept.has(day)));
  return removed.size === 0 ? null : { days: removed, dayOfDateId };
};
