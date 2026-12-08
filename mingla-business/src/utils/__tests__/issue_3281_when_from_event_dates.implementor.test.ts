/**
 * issue #3281 (one-day-left events) — Host's When editor reads the real dates.
 *
 * The Lagos Edition's published copy still listed Sat 19 + Sun 20 Dec after
 * 19 Dec was deleted, so the editor re-offered 19 Dec and the next save would
 * have brought it back. The mode now comes from the columns and a multi-date
 * event's days from its event_dates rows; the copy only lends each day its key
 * and overrides.
 *
 * Fails on revert: read multiDates / whenMode from the copy again and the
 * Lagos cases show two days and "multi_date".
 */
import { readFileSync } from "fs";
import path from "path";

import type { MultiDateEntry } from "../../store/draftEventStore";
import {
  multiDatesFromEventDates,
  whenModeFromColumns,
  type EventDateRowForWhen,
} from "../liveWhenFromEventDates";

const blank = { title: null, description: null, venueName: null, address: null, onlineUrl: null };
const SAVED: MultiDateEntry[] = [
  { id: "d_sat", date: "2026-12-19", startTime: "12:00", endTime: "20:00", overrides: blank },
  {
    id: "d_sun",
    date: "2026-12-20",
    startTime: "12:00",
    endTime: "20:00",
    overrides: { ...blank, title: "Grand finale" },
  },
];
// 20 Dec 12:00-20:00 Lagos (UTC+1).
const SUN_ROW: EventDateRowForWhen = {
  id: "row-sun",
  start_at: "2026-12-20T11:00:00Z",
  end_at: "2026-12-20T19:00:00Z",
  timezone: "Africa/Lagos",
  occurrence_key: "d_sun",
};

describe("#3281 Host's When editor reads event_dates", () => {
  test("the Lagos shape: the copy lists two days, the rows one — the editor shows one", () => {
    const days = multiDatesFromEventDates([SUN_ROW], SAVED, "Africa/Lagos");
    expect(days).toEqual([
      {
        id: "d_sun",
        date: "2026-12-20",
        startTime: "12:00",
        endTime: "20:00",
        overrides: { ...blank, title: "Grand finale" },
      },
    ]);
  });

  test("the mode is the columns': a repaired single-date event is single", () => {
    expect(whenModeFromColumns({ is_multi_date: false, is_recurring: false })).toBe("single");
    expect(whenModeFromColumns({ is_multi_date: true, is_recurring: false })).toBe("multi_date");
    expect(whenModeFromColumns({ is_multi_date: false, is_recurring: true })).toBe("recurring");
  });

  test("a row's times win over the copy's, and rows come in date order", () => {
    const satRow: EventDateRowForWhen = {
      id: "row-sat",
      start_at: "2026-12-19T15:00:00Z",
      end_at: "2026-12-19T22:00:00Z",
      timezone: "Africa/Lagos",
      occurrence_key: "d_sat",
    };
    const days = multiDatesFromEventDates([SUN_ROW, satRow], SAVED, "Africa/Lagos");
    expect(days?.map((d) => [d.id, d.date, d.startTime, d.endTime])).toEqual([
      ["d_sat", "2026-12-19", "16:00", "23:00"],
      ["d_sun", "2026-12-20", "12:00", "20:00"],
    ]);
  });

  test("a row with no key matches the copy by date and start, else gets blank overrides", () => {
    const unkeyed = { ...SUN_ROW, occurrence_key: null };
    expect(multiDatesFromEventDates([unkeyed], SAVED, "Africa/Lagos")?.[0]).toMatchObject({
      id: "d_sun",
      overrides: { title: "Grand finale" },
    });
    expect(multiDatesFromEventDates([unkeyed], [], "Africa/Lagos")?.[0]).toMatchObject({
      id: "row-sun",
      overrides: blank,
    });
  });

  test("no rows (or a failed read) keeps the copy", () => {
    expect(multiDatesFromEventDates(undefined, SAVED, "Africa/Lagos")).toBeNull();
    expect(multiDatesFromEventDates([], SAVED, "Africa/Lagos")).toBeNull();
  });

  test("businessEvents hydrates When from the columns and the rows", () => {
    const src = readFileSync(
      path.join(__dirname, "..", "..", "services", "businessEvents.ts"),
      "utf8",
    );
    expect(src).toContain("whenMode: whenModeFromColumns(row),");
    expect(src).toContain("multiDatesFromEventDates(dateRows, saved, dateTimezone)");
    expect(src).not.toContain("asWhenMode(businessEvent.whenMode");
  });

  test("the When-from-dates read stays out of the eager web chunk", () => {
    const src = readFileSync(
      path.join(__dirname, "..", "..", "services", "businessEvents.ts"),
      "utf8",
    );
    // Only a type import of the helpers; the read and rebuild load on intent.
    expect(src).toContain('import type { EventDateRowForWhen } from "../utils/liveWhenFromEventDates";');
    expect(src).not.toMatch(/^import \{[^}]*\} from "\.\.\/utils\/liveWhenFromEventDates";/m);
    expect(src).not.toMatch(/^import [^;]*from "\.\/liveWhenDates";/m);
    expect(src).toContain('await import("./liveWhenDates")');
  });
});
