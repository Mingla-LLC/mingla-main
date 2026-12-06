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
