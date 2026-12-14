/**
 * issue #3281 (one-day-left events) — the When editor's real days, loaded on
 * intent. businessEvents imports this with one `import()` only when it reads a
 * multi-date event, so the event_dates read and the day rebuild ship in their
 * own web chunk instead of the eager shared one.
 */
import type { MultiDateEntry } from "../store/draftEventStore";
import type { EventDateRowForWhen } from "../utils/liveWhenFromEventDates";
import { supabase } from "./supabase";

import { multiDatesFromEventDates } from "../utils/liveWhenFromEventDates";

export { multiDatesFromEventDates };

const readEventDateRows = async (
  eventIds: readonly string[],
): Promise<Array<EventDateRowForWhen & { event_id: string }>> => {
  const { data, error } = await supabase
    .from("event_dates")
    .select("id,event_id,start_at,end_at,timezone,occurrence_key,status")
    .in("event_id", [...eventIds]);
  if (error !== null) throw error;
  return (data ?? []) as Array<EventDateRowForWhen & { event_id: string }>;
};

/**
 * The date rows of the given multi-date events, keyed by event. A failed read
 * is tried once more, then logged and reported as `failed` (an empty map is
 * NOT "no dates"): the editor still opens on the published copy, but issue
 * #3281 (bundle 2) marks those events unverified so their dates are locked —
 * the copy has no cancelled marks.
 */
export const fetchEventDateRowsForEvents = async (
  eventIds: readonly string[],
): Promise<{ rows: Map<string, EventDateRowForWhen[]>; failed: boolean }> => {
  const byEvent = new Map<string, EventDateRowForWhen[]>();
  if (eventIds.length === 0) return { rows: byEvent, failed: false };
  let rows: Array<EventDateRowForWhen & { event_id: string }>;
  try {
    rows = await readEventDateRows(eventIds).catch(() => readEventDateRows(eventIds));
  } catch (error) {
    console.warn("[#3281] event_dates read for the When editor failed", error);
    return { rows: byEvent, failed: true };
  }
  for (const r of rows) {
    const list = byEvent.get(r.event_id) ?? [];
    list.push(r);
    byEvent.set(r.event_id, list);
  }
  return { rows: byEvent, failed: false };
};

/** The rebuild and the given events' date rows, for businessEvents' one import(). */
export const liveWhenDaysFor = async (
  eventIds: readonly string[],
): Promise<{
  /** The real days, or null (no rows) so the caller keeps the saved copy. */
  build: (
    rows: readonly EventDateRowForWhen[] | undefined,
    saved: unknown,
    fallbackTimezone: string,
  ) => MultiDateEntry[] | null;
  rows: Map<string, EventDateRowForWhen[]>;
  /** issue #3281 — the read failed: the days are not known for these events. */
  failed: boolean;
}> => {
  const read = await fetchEventDateRowsForEvents(eventIds);
  return {
    build: (rows, saved, fallbackTimezone) =>
      multiDatesFromEventDates(
        rows,
        Array.isArray(saved) ? (saved as MultiDateEntry[]) : null,
        fallbackTimezone,
      ),
    rows: read.rows,
    failed: read.failed,
  };
};
