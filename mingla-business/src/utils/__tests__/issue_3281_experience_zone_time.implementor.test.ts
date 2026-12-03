// MINGLA-INVARIANT: I-3281-HOST-OFFERING-TIME-IN-ITS-ZONE | issue #3281 | Every Host line showing when an experience starts reads the experience's own time zone and names it ("6:00 PM Lagos time"), whatever zone the viewer is in.
/**
 * issue #3281 Fix 5 (Host half) — the Host experience card and page showed a
 * 6:00 PM Lagos start as "12:00 PM" to a host in New York.
 *
 * The instants below are fixed, so the expected text does not depend on the
 * zone the test runs in: whatever the machine's zone, the line must say the
 * experience's own time. FAILS-ON-REVERT: format on the viewer's clock again
 * (drop `timezone`) -> on any machine not on Lagos time the time is wrong, and
 * the zone is never named.
 */
import { describe, expect, test } from "@jest/globals";

import { formatExperienceDateSubline } from "../experienceDateSubline";
import { experienceListSubline } from "../experienceListSubline";
import { zonedInstantIso, zoneTimeName } from "../offeringZoneClock";

const NOW = Date.parse("2026-12-03T12:00:00.000Z");
// Thu 10 Dec 2026, 6:00 PM in Lagos (UTC+1) = 17:00 UTC = 12:00 PM New York.
const LAGOS_SIX_PM = "2026-12-10T17:00:00.000Z";

describe("#3281 Host experience times on the experience's own clock", () => {
  test("the dashboard line reads 6:00 PM Lagos time", () => {
    const line = formatExperienceDateSubline(
      {
        venueText: "Lagos, NG",
        dateStartIsos: [LAGOS_SIX_PM],
        whenMode: "single",
        recurrenceRule: null,
        timezone: "Africa/Lagos",
      },
      NOW,
    );
    expect(line).toBe("Lagos, NG · Thu 10 Dec · 6:00 PM Lagos time");
  });

  test("the same instant for a New York experience reads 12:00 PM New York time", () => {
    const line = formatExperienceDateSubline(
      {
        venueText: null,
        dateStartIsos: [LAGOS_SIX_PM],
        whenMode: "single",
        recurrenceRule: null,
        timezone: "America/New_York",
      },
      NOW,
    );
    expect(line).toBe("Thu 10 Dec · 12:00 PM New York time");
  });

  test("the day is the experience's day, not the viewer's (late evening in Tokyo)", () => {
    // 23:30 in Tokyo on 10 Dec is 14:30 UTC the same day, and still 10 Dec in
    // Tokyo whatever zone the machine is in.
    const line = formatExperienceDateSubline(
      {
        venueText: null,
        dateStartIsos: ["2026-12-10T14:30:00.000Z"],
        whenMode: "single",
        recurrenceRule: null,
        timezone: "Asia/Tokyo",
      },
      NOW,
    );
    expect(line).toBe("Thu 10 Dec · 11:30 PM Tokyo time");
  });

  test("the Hub list card reads the saved wall clock in its saved zone", () => {
    const line = experienceListSubline(
      {
        venueText: "Lagos, NG",
        whenMode: "single",
        whenDraft: {
          whenMode: "single",
          timezone: "Africa/Lagos",
          when: { date: "2026-12-10", doorsOpen: "18:00", endsAt: "22:00" },
        },
      },
      NOW,
    );
    expect(line).toBe("Lagos, NG · Thu 10 Dec · 6:00 PM Lagos time");
  });

  test("the wall clock in a zone resolves to the right instant", () => {
    expect(zonedInstantIso("2026-12-10", "18:00", "Africa/Lagos")).toBe(LAGOS_SIX_PM);
    // Across a DST change: 9:00 AM New York on 2 Nov (EST, UTC-5).
    expect(zonedInstantIso("2026-11-02", "09:00", "America/New_York")).toBe("2026-11-02T14:00:00.000Z");
    expect(zonedInstantIso("not a date", "18:00", "Africa/Lagos")).toBeNull();
  });

  test("the zone is named by its city; UTC stays UTC", () => {
    expect(zoneTimeName("Africa/Lagos")).toBe("Lagos time");
    expect(zoneTimeName("America/Argentina/Buenos_Aires")).toBe("Buenos Aires time");
    expect(zoneTimeName("UTC")).toBe("UTC");
  });

  test("an unknown zone, or none, keeps the old unnamed line", () => {
    const base = {
      venueText: null,
      dateStartIsos: [LAGOS_SIX_PM],
      whenMode: "single" as const,
      recurrenceRule: null,
    };
    const unnamed = formatExperienceDateSubline(base, NOW);
    expect(unnamed).not.toMatch(/ time$/);
    expect(formatExperienceDateSubline({ ...base, timezone: "Not/AZone" }, NOW)).toBe(unnamed);
  });
});
