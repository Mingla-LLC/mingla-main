/**
 * issue #3281 (one-day-left events) — the date mode the server stores, from
 * the event's columns. A leaf on its own so the eager Host service reads it
 * without pulling the When-from-dates helpers into the shared web chunk.
 */
import type { WhenMode } from "../store/draftEventStore";

export const whenModeFromColumns = (row: {
  is_multi_date: boolean;
  is_recurring: boolean;
}): WhenMode => {
  if (row.is_multi_date) return "multi_date";
  if (row.is_recurring) return "recurring";
  return "single";
};
