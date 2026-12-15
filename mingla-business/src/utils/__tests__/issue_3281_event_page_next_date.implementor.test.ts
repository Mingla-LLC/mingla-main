/**
 * issue #3281 — the event page header showed a past date as the next one.
 *
 * Found live on 15 Dec 2026: a weekly event whose series began on Tue 24 Nov
 * showed "UPCOMING · NEXT DATE" over "Tue 24 Nov" on its event page, while
 * its Hub card correctly read "Tue 15 Dec". The Hub card runs the event
 * through `withActiveDateFirst` before `formatDraftDateLine`; the event page
 * header did not, so for a repeating event it printed the series' first date.
 *
 * Fails on revert: drop `withActiveDateFirst` from the event page's dateLine
 * and the wiring test fails; the unit cases pin the shape the page relies on.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, test } from "@jest/globals";

import type { LiveEvent } from "../../store/liveEventStore";
import { formatDraftDateLine, formatShortDate } from "../eventDateDisplay";
import { withActiveDateFirst } from "../eventLifecycle";

const at = (iso: string): number => Date.parse(iso);

// A weekly Tuesday series of 8 nights, 7–11 PM New York, starting 24 Nov.
const weekly = (): LiveEvent =>
  ({
    id: "evt-weekly",
    status: "scheduled",
    endedAt: null,
    whenMode: "recurring",
    date: "2026-11-24",
    doorsOpen: "19:00",
    endsAt: "23:00",
    timezone: "America/New_York",
    recurrenceRule: { preset: "weekly", byDay: "TU", termination: { kind: "count", count: 8 } },
    multiDates: null,
    masterStartAtUtc: null,
    masterEndAtUtc: null,
  }) as unknown as LiveEvent;

describe("#3281 the event page header leads with the running or next date", () => {
  test("between dates of a weekly series, the header names the next Tuesday, not the first", () => {
    // Tue 15 Dec, 12:00 UTC: 24 Nov, 1 Dec and 8 Dec have passed; 15 Dec 7 PM NY is next.
    const line = formatDraftDateLine(withActiveDateFirst(weekly(), at("2026-12-15T12:00:00Z")));
    expect(line).toContain(formatShortDate("2026-12-15"));
    expect(line).not.toContain(formatShortDate("2026-11-24"));
  });

  test("before the series starts, the header still names the first date", () => {
    const line = formatDraftDateLine(withActiveDateFirst(weekly(), at("2026-11-20T12:00:00Z")));
    expect(line).toContain(formatShortDate("2026-11-24"));
  });

  test("the event page computes its header date line through withActiveDateFirst", () => {
    const source = readFileSync(
      join(__dirname, "..", "..", "..", "app", "event", "[id]", "index.tsx"),
      "utf8",
    );
    expect(source).toMatch(/const dateLine = formatDraftDateLine\(withActiveDateFirst\(event\)\);/);
    expect(source).not.toMatch(/const dateLine = formatDraftDateLine\(event\);/);
  });
});
