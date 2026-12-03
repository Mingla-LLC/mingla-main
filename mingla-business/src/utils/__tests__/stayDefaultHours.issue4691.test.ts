/**
 * #4691 SC-3 — a directory prefill ("Yes, this is me" / "Continue anyway")
 * starts a confident hotel all day only when the directory had no hours.
 */
import { describe, expect, test } from "@jest/globals";

import type { BrandHourEntry } from "../../types/brand";
import { allDayBrandHoursWeek, stayStartingHoursForPrefill } from "../stayDefaultHours";
import { defaultBrandHoursWeek } from "../venueBrandHours";

const directoryWeek = (): BrandHourEntry[] =>
  defaultBrandHoursWeek().map((d) => ({ ...d, openTime: "07:00", closeTime: "22:00", isClosed: false }));

describe("#4691 stayStartingHoursForPrefill", () => {
  test("a confident Stay with no directory hours starts all day", () => {
    const hours = stayStartingHoursForPrefill({
      venueCategory: "stay",
      hours: defaultBrandHoursWeek(),
      claim: { adopted: { hours: [] } },
    });
    expect(hours).toEqual(allDayBrandHoursWeek());
  });

  test("a Stay with directory hours keeps them exactly", () => {
    const week = directoryWeek();
    const hours = stayStartingHoursForPrefill({
      venueCategory: "stay",
      hours: week,
      claim: { adopted: { hours: week } },
    });
    expect(hours).toBe(week);
  });

  test("adversarial: directory hours that equal the shop week are still the directory's", () => {
    const week = defaultBrandHoursWeek();
    const hours = stayStartingHoursForPrefill({
      venueCategory: "stay",
      hours: week,
      claim: { adopted: { hours: week } },
    });
    expect(hours).toBe(week);
  });

  test("an unsure directory match (no type) keeps the shop week", () => {
    const week = defaultBrandHoursWeek();
    expect(
      stayStartingHoursForPrefill({ venueCategory: null, hours: week, claim: { adopted: { hours: [] } } }),
    ).toBe(week);
  });

  test("another type keeps the shop week", () => {
    const week = defaultBrandHoursWeek();
    expect(
      stayStartingHoursForPrefill({ venueCategory: "restaurant", hours: week, claim: { adopted: { hours: [] } } }),
    ).toBe(week);
  });

  test("a Stay prefill with no claim block and the shop week starts all day", () => {
    expect(
      stayStartingHoursForPrefill({ venueCategory: "stay", hours: defaultBrandHoursWeek(), claim: null }),
    ).toEqual(allDayBrandHoursWeek());
  });
});
