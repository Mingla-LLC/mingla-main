/**
 * #4969 Rework 1 (tester P3-1, item 7's truth on buyer web) — the /exp/ page
 * never offers a day that has ended.
 *
 * An open-daily experience stores one date per day. The page handed every
 * stored date to the date strip, the inline picker and the Reserve sheet, so
 * past days showed as tappable chips ("No times left on this day"). Now the
 * page derives `currentDates` with the shared END-based verdict
 * (isOccurrenceBookable, I-4969-ONE-ENDED-RULE) and every reader takes it.
 *
 * FAILS-ON-REVERT: hand `experience.dates` to any picker again, or drop the
 * isOccurrenceBookable filter, and the source contract fails; the behaviour
 * case proves the filtered list has no past day while today's open window
 * (started, not ended) stays.
 */
import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "fs";
import { join } from "path";

import { isOccurrenceBookable } from "@mingla/offering-rendering/offeringCurrency";
import { experienceReserveDays } from "@mingla/offering-rendering/experienceReserveModel";

const route = readFileSync(join(__dirname, "..", "[brandSlug]", "[experienceSlug].tsx"), "utf-8");

describe("#4969 /exp/ offers only dates that have not ended", () => {
  test("the page filters its dates once, through the shared verdict", () => {
    expect(route).toMatch(
      /const currentDates = useMemo\(\s*\(\) => experience\.dates\.filter\(\(d\) => isOccurrenceBookable\(d, endingClockMs\)\),\s*\[experience\.dates, endingClockMs\],\s*\);/,
    );
  });

  test("every picker, the website prefill and straight-to-cart read currentDates", () => {
    expect(route).not.toMatch(/dates=\{experience\.dates\}/);
    expect(route).not.toMatch(/dates: experience\.dates,/);
    expect(route.match(/dates=\{currentDates\}/g)).toHaveLength(2);
    expect(route).toContain("dates: currentDates,");
    expect(route).toContain("matchExperienceDate(currentDates, sitePrefill, experience.timezone)");
    expect(route).toContain("bookableDates(currentDates, endingClockMs)");
  });

  test("the clock ticks at the end of every date, so a day drops off when it ends", () => {
    expect(route).toContain("nextOfferingEndDelayMs(dateEndFacts, Date.now())");
    expect(route).toMatch(/\}, \[dateEndFacts, isEnded, endingClockMs\]\);/);
  });

  test("an open-daily strip built from the filtered dates has no past day", () => {
    const tz = "Africa/Lagos";
    const now = Date.parse("2026-12-19T14:00:00Z"); // 15:00 in Lagos
    // 10:00–22:00 Lagos (09:00–21:00 UTC) every day from 10 to 22 Dec.
    const dates = Array.from({ length: 13 }, (_, i) => {
      const day = String(10 + i).padStart(2, "0");
      return {
        id: `d${day}`,
        startAt: `2026-12-${day}T09:00:00Z`,
        endAt: `2026-12-${day}T21:00:00Z`,
        ticketsRemaining: null,
      };
    });
    const current = dates.filter((d) => isOccurrenceBookable(d, now));
    const strip = experienceReserveDays(current, tz).map((d) => d.dates[0].id);
    expect(strip[0]).toBe("d19"); // today: started, not ended, still bookable
    expect(strip).toEqual(["d19", "d20", "d21", "d22"]);
    expect(experienceReserveDays(dates, tz)).toHaveLength(13); // the old input listed 10–18 Dec too
  });
});
