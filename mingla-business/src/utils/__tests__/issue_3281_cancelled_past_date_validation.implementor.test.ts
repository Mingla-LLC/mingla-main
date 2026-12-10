/**
 * issue #3281 — a past cancelled date must not block a live edit.
 *
 * Cancelled dates are locked in Edit → When (they cannot be removed), and the
 * multi-date rule refuses every past date. So an event with a cancelled 4 Dec
 * beside live 19/20 Dec, edited on 10 Dec, could not save anything, not even
 * its title. A cancelled date (flag set only from its event_dates row) now
 * skips the past-date check; a past LIVE date still errors as before.
 *
 * Fails on revert: drop the `cancelled` skip in validateWhenMultiDate and
 * CP-1 goes red.
 */
import { describe, expect, test } from "@jest/globals";

import {
  buildDraftEvent,
  type DraftEvent,
  type MultiDateEntry,
} from "../../store/draftEventStore";
import { validateStep } from "../draftEventValidation";

const blank = { title: null, description: null, venueName: null, address: null, onlineUrl: null };
const day = (id: string, date: string, cancelled = false): MultiDateEntry => ({
  id,
  date,
  startTime: "20:00",
  endTime: "23:00",
  overrides: blank,
  ...(cancelled ? { cancelled: true as const } : {}),
});

const PAST = "2001-12-04";
const FUTURE_A = "2099-12-19";
const FUTURE_B = "2099-12-20";

const draft = (multiDates: MultiDateEntry[]): DraftEvent => ({
  ...buildDraftEvent("brand_3281"),
  whenMode: "multi_date",
  timezone: "Africa/Lagos",
  multiDates,
});
const whenErrors = (multiDates: MultiDateEntry[]) =>
  validateStep(1, draft(multiDates)).map((e) => e.fieldKey);

describe("#3281 a past cancelled date does not block a save", () => {
  test("CP-1 a cancelled past date is skipped", () => {
    expect(whenErrors([day("c", PAST, true), day("a", FUTURE_A), day("b", FUTURE_B)])).toEqual([]);
  });

  test("CP-2 a live past date still errors, with today's words", () => {
    const errs = validateStep(1, draft([day("p", PAST), day("a", FUTURE_A), day("b", FUTURE_B)]));
    expect(errs).toEqual([
      { fieldKey: "multiDates[0].date", step: 1, message: `Date 1 (${PAST}) is in the past.` },
    ]);
  });

  test("CP-3 a cancelled future date is fine; counts and duplicates unchanged", () => {
    expect(whenErrors([day("c", FUTURE_A, true), day("b", FUTURE_B)])).toEqual([]);
    // A cancelled date still counts toward the two-date minimum.
    expect(whenErrors([day("c", PAST, true)])).toEqual(["multiDates.minCount"]);
    // And still takes part in the duplicate check.
    expect(whenErrors([day("c", FUTURE_A, true), day("a", FUTURE_A)])).toEqual([
      "multiDates[1].duplicate",
    ]);
  });
});
