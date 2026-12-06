/**
 * #4691 — a hotel's starting hours, kept out of `venueBrandHours` so the
 * eager boot chunk does not carry them; only the add-venue type step loads it.
 */

import type { BrandHourEntry } from "../types/brand";
import { defaultBrandHoursWeek, sameHoursWeek } from "./venueBrandHours";

/** #4691 — a hotel's front desk never closes: every day, 00:00 to 23:59. */
export function allDayBrandHoursWeek(): BrandHourEntry[] {
  const rows: BrandHourEntry[] = [];
  for (let w = 0; w <= 6; w++) {
    rows.push({ weekday: w, openTime: "00:00", closeTime: "23:59", isClosed: false });
  }
  return rows;
}

/**
 * #4691 — the hours a new venue should show after its type changes, or null
 * to keep what is there. Only an untouched starting week is swapped (shop
 * hours for a hotel, and back), so hours the host typed or the directory
 * filled in are never overwritten.
 */
export function hoursAfterTypeChange(
  current: readonly BrandHourEntry[],
  nextCategory: string | null,
): BrandHourEntry[] | null {
  if (nextCategory === "stay") {
    return sameHoursWeek(current, defaultBrandHoursWeek()) ? allDayBrandHoursWeek() : null;
  }
  return sameHoursWeek(current, allDayBrandHoursWeek()) ? defaultBrandHoursWeek() : null;
}

/** #4691 — the slice of a directory prefill that decides a hotel's starting hours. */
export interface StayPrefillHoursInput {
  venueCategory?: string | null;
  hours?: BrandHourEntry[];
  claim?: { adopted: { hours: readonly BrandHourEntry[] } } | null;
}

/**
 * #4691 — the hours a directory prefill ("Yes, this is me" / "Continue
 * anyway") should start with. A confident Stay with no directory hours (its
 * prefill week is the untouched shop week) starts all day; directory hours
 * are kept exactly, and every other type keeps what the prefill holds.
 */
export function stayStartingHoursForPrefill(
  prefill: StayPrefillHoursInput,
): BrandHourEntry[] | undefined {
  const adoptedHours = prefill.claim?.adopted.hours ?? [];
  if (
    prefill.venueCategory === "stay" &&
    adoptedHours.length === 0 &&
    prefill.hours !== undefined &&
    sameHoursWeek(prefill.hours, defaultBrandHoursWeek())
  ) {
    return allDayBrandHoursWeek();
  }
  return prefill.hours;
}
