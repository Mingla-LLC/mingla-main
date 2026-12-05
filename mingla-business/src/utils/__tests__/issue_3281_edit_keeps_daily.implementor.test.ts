/**
 * issue #3281 — the experience editor keeps a published open-daily experience
 * daily. Production 2026-12-05: "Live check: add-ons" had is_recurring = true
 * with a daily rule, but theme.experience_meta.when_draft.whenMode = "single",
 * so the When step opened as Single on one date and saving would have rewritten
 * the schedule. A published row seeds from when_draft only while the modes agree.
 */
import { describe, expect, test } from "@jest/globals";

import type { ExperienceWhenDraft } from "../../services/experienceDetailService";
import { whenDraftSeedsSchedule } from "../experienceWhenSeedSource";

const dailyRule = { preset: "daily", termination: { kind: "never" } } as unknown as ExperienceWhenDraft["recurrenceRule"];

function draft(overrides: Partial<ExperienceWhenDraft> = {}): ExperienceWhenDraft {
  return {
    whenMode: "single",
    when: { date: "2026-12-10", doorsOpen: "18:00", endsAt: "22:00" },
    multiDates: null,
    recurrenceRule: null,
    timezone: "Africa/Lagos",
    ...overrides,
  };
}

describe("#3281 which record seeds the experience When step", () => {
  test("the production case: a published daily row with a stale 'single' draft seeds from the row", () => {
    expect(
      whenDraftSeedsSchedule({
        status: "scheduled",
        whenMode: "recurring",
        whenDraft: draft({ whenMode: "single", recurrenceRule: dailyRule }),
      }),
    ).toBe(false);
  });

  test("a published row whose draft agrees keeps the draft's dates and times", () => {
    expect(
      whenDraftSeedsSchedule({
        status: "scheduled",
        whenMode: "recurring",
        whenDraft: draft({ whenMode: "recurring", recurrenceRule: dailyRule }),
      }),
    ).toBe(true);
    expect(
      whenDraftSeedsSchedule({ status: "live", whenMode: "single", whenDraft: draft() }),
    ).toBe(true);
  });

  test("a published multi-date row is never seeded by a single-day draft, and the reverse", () => {
    expect(
      whenDraftSeedsSchedule({ status: "scheduled", whenMode: "multi_date", whenDraft: draft() }),
    ).toBe(false);
    expect(
      whenDraftSeedsSchedule({
        status: "scheduled",
        whenMode: "single",
        whenDraft: draft({
          whenMode: "multi_date",
          when: null,
          multiDates: [{ date: "2026-12-10", startTime: "18:00", endTime: "22:00" }],
        }),
      }),
    ).toBe(false);
  });

  test("a draft always seeds from its saved inputs (it has no event dates yet)", () => {
    expect(
      whenDraftSeedsSchedule({ status: "draft", whenMode: "single", whenDraft: draft({ whenMode: "recurring", recurrenceRule: dailyRule }) }),
    ).toBe(true);
  });

  test("an empty or missing draft never seeds", () => {
    expect(whenDraftSeedsSchedule({ status: "draft", whenMode: "single", whenDraft: null })).toBe(false);
    expect(
      whenDraftSeedsSchedule({ status: "draft", whenMode: "single", whenDraft: draft({ when: null }) }),
    ).toBe(false);
  });

  test("the edit route gates its when_draft branch on this rule", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("node:fs") as typeof import("node:fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("node:path") as typeof import("node:path");
    const edit = fs.readFileSync(
      path.join(__dirname, "../../../app/experience/[id]/edit.tsx"),
      "utf8",
    );
    expect(edit).toContain("if (wd !== null && whenDraftSeedsSchedule(exp)) {");
    expect(edit).not.toContain(
      "if (wd !== null && (wd.when !== null || wd.multiDates !== null || wd.recurrenceRule !== null)) {",
    );
  });
});
