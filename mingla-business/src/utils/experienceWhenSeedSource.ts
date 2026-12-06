/**
 * issue #3281 — which record seeds the experience editor's When step.
 *
 * A draft has no materialised event_dates, so its saved raw When inputs
 * (theme.experience_meta.when_draft) are the only record of its schedule.
 *
 * Once an experience is published, the events row owns the schedule shape:
 * is_recurring / is_multi_date (surfaced as ExperienceDetail.whenMode) and
 * recurrence_rules. The when_draft copy can go stale. On 2026-12-05 a published
 * open-daily experience carried when_draft.whenMode = "single", so the editor
 * opened it as a one-day experience, and saving would have rewritten the
 * schedule. A published row may seed from when_draft only while its mode
 * agrees with the row; otherwise the editor seeds from the row and its dates.
 */

import { wallClockInZone } from "./offeringZoneClock";
import type {
  ExperienceWhenDraft,
  ExperienceWhenMode,
} from "../services/experienceDetailService";

export interface ExperienceWhenSeedInput {
  status: string;
  whenMode: ExperienceWhenMode;
  whenDraft: ExperienceWhenDraft | null;
}

/** True when the saved when_draft may seed the editor's When step. */
export function whenDraftSeedsSchedule(exp: ExperienceWhenSeedInput): boolean {
  const wd = exp.whenDraft;
  if (wd === null) return false;
  const hasInputs = wd.when !== null || wd.multiDates !== null || wd.recurrenceRule !== null;
  if (!hasInputs) return false;
  if (exp.status === "draft") return true;
  return wd.whenMode === exp.whenMode;
}

/**
 * issue #3281 — a stored instant as the editor's date and time, read on the
 * experience's own clock. The server rebuilds the schedule from these fields in
 * the experience's zone, so reading them in the device's zone moved the time:
 * a Lagos 18:00 start opened as 12:00 on a UTC-5 Mac, and the save was refused
 * as a date change (or, with no buyers, silently shifted six hours). An unknown
 * zone falls back to the device clock, as before.
 */
export function seedDateTimeInZone(
  iso: string,
  tz: string,
): { date: string; time: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { date: "", time: "00:00" };
  const wall = wallClockInZone(iso, tz);
  const pad = (n: number): string => String(n).padStart(2, "0");
  if (wall !== null) {
    return {
      date: `${wall.getUTCFullYear()}-${pad(wall.getUTCMonth() + 1)}-${pad(wall.getUTCDate())}`,
      time: `${pad(wall.getUTCHours())}:${pad(wall.getUTCMinutes())}`,
    };
  }
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}
