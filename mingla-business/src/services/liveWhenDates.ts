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

/**
 * The date rows of the given multi-date events, keyed by event. A failed read
 * is logged and returns an empty map, so the editor falls back to the
 * published copy rather than failing to open.
 */
export const fetchEventDateRowsForEvents = async (
  eventIds: readonly string[],
): Promise<Map<string, EventDateRowForWhen[]>> => {
  const byEvent = new Map<string, EventDateRowForWhen[]>();
  if (eventIds.length === 0) return byEvent;
  let rows: Array<EventDateRowForWhen & { event_id: string }>;
  try {
    const { data, error } = await supabase
      .from("event_dates")
      .select("id,event_id,start_at,end_at,timezone,occurrence_key,status")
      .in("event_id", [...eventIds]);
    if (error !== null) throw error;
    rows = (data ?? []) as Array<EventDateRowForWhen & { event_id: string }>;
  } catch (error) {
    console.warn("[#3281] event_dates read for the When editor failed", error);
    return byEvent;
  }
  for (const r of rows) {
    const list = byEvent.get(r.event_id) ?? [];
    list.push(r);
    byEvent.set(r.event_id, list);
  }
  return byEvent;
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
}> => ({
  build: (rows, saved, fallbackTimezone) =>
    multiDatesFromEventDates(
      rows,
      Array.isArray(saved) ? (saved as MultiDateEntry[]) : null,
      fallbackTimezone,
    ),
  rows: await fetchEventDateRowsForEvents(eventIds),
});
