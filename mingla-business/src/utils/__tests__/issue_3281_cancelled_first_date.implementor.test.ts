/**
 * issue #3281 — Host showed a cancelled first date.
 *
 * A multi-date event whose first night was cancelled kept that row in
 * event_dates (status "cancelled"), and the Hub card, the Upcoming list and
 * the event screen led with it. The one-line date and the "N dates · first …"
 * sub-line now start from the first date that is not cancelled; the count is
 * unchanged (cancelled rows still belong to the event), and an all-cancelled
 * event still shows its first date.
 *
 * Fails on revert: read `multiDates[0]` again and the [cancelled, live] cases
 * show the cancelled night.
 */
import { describe, expect, test } from "@jest/globals";

import type { MultiDateEntry } from "../../store/draftEventStore";
import type { LiveEvent } from "../../store/liveEventStore";
import {
  formatDraftDateLine,
  formatDraftDateSubline,
  formatShortDate,
  formatSingleDateLine,
  shownMultiDateIndex,
  type EventDateLike,
} from "../eventDateDisplay";
import { deriveEventPhase, deriveLiveStatus, withActiveDateFirst } from "../eventLifecycle";
import { multiDatesWithoutCancelledFlag } from "../multiDatePricingMode";

const blank = { title: null, description: null, venueName: null, address: null, onlineUrl: null };
const day = (id: string, date: string, cancelled = false): MultiDateEntry => ({
  id,
  date,
  startTime: "20:00",
  endTime: "23:00",
  overrides: blank,
  ...(cancelled ? { cancelled: true as const } : {}),
});

const multi = (multiDates: MultiDateEntry[] | null): EventDateLike => ({
  whenMode: "multi_date",
  date: null,
  doorsOpen: null,
  endsAt: null,
  timezone: "Africa/Lagos",
  recurrenceRule: null,
  multiDates,
});
const lineOf = (date: string): string =>
  formatSingleDateLine(date, "20:00", "23:00", null, null, "Africa/Lagos");

describe("#3281 a cancelled first date is not the date Host leads with", () => {
  test("[cancelled, live]: the line and the sub-line lead with the live date", () => {
    const draft = multi([day("a", "2026-12-19", true), day("b", "2026-12-20")]);
    expect(formatDraftDateLine(draft)).toBe(lineOf("2026-12-20"));
    expect(formatDraftDateSubline(draft)).toBe(`2 dates · first ${formatShortDate("2026-12-20")}`);
  });

  test("a cancelled middle date leaves the first date where it was", () => {
    const draft = multi([
      day("a", "2026-12-19"),
      day("b", "2026-12-20", true),
      day("c", "2026-12-21"),
    ]);
    expect(formatDraftDateLine(draft)).toBe(lineOf("2026-12-19"));
    expect(formatDraftDateSubline(draft)).toBe(`3 dates · first ${formatShortDate("2026-12-19")}`);
  });

  test("all cancelled: the first date still shows", () => {
    const draft = multi([day("a", "2026-12-19", true), day("b", "2026-12-20", true)]);
    expect(formatDraftDateLine(draft)).toBe(lineOf("2026-12-19"));
    expect(formatDraftDateSubline(draft)).toBe(`2 dates · first ${formatShortDate("2026-12-19")}`);
  });

  test("one live date, no dates, and no list read as before", () => {
    expect(formatDraftDateLine(multi([day("a", "2026-12-19")]))).toBe(lineOf("2026-12-19"));
    expect(formatDraftDateSubline(multi([day("a", "2026-12-19")]))).toBe(`1 date · first ${formatShortDate("2026-12-19")}`);
    expect(formatDraftDateLine(multi([]))).toBe("Date TBD");
    expect(formatDraftDateLine(multi(null))).toBe("Date TBD");
    expect(formatDraftDateSubline(multi([]))).toBe("No dates yet");
  });

  test("single and recurring events never read the date list", () => {
    const flagged = [day("a", "2026-12-19", true)];
    const single: EventDateLike = {
      ...multi(flagged),
      whenMode: "single",
      date: "2026-12-24",
      doorsOpen: "20:00",
      endsAt: "23:00",
    };
    expect(formatDraftDateLine(single)).toBe(lineOf("2026-12-24"));
    expect(formatDraftDateSubline(single)).toBeNull();
    const recurring: EventDateLike = {
      ...single,
      whenMode: "recurring",
      recurrenceRule: { preset: "weekly", byDay: "TH", termination: { kind: "count", count: 4 } },
    };
    expect(formatDraftDateLine(recurring)).toBe(lineOf("2026-12-24"));
    expect(formatDraftDateSubline(recurring)).toContain("4 dates");
  });

  test("shownMultiDateIndex: first live date not earlier than `from`'s, else `from`", () => {
    const list = [day("a", "2026-12-19", true), day("b", "2026-12-20"), day("c", "2026-12-21", true)];
    expect(shownMultiDateIndex(list)).toBe(1);
    expect(shownMultiDateIndex(list, 1)).toBe(1);
    expect(shownMultiDateIndex(list, 2)).toBe(2);
    expect(shownMultiDateIndex([])).toBe(0);
    // Never back in time: a cancelled date moved to the front does not fall
    // back to an earlier live one.
    const nextFirst = [day("next", "2026-12-19", true), day("past", "2026-12-04")];
    expect(shownMultiDateIndex(nextFirst)).toBe(0);
    expect(shownMultiDateIndex([day("next", "2026-12-19", true), day("past", "2026-12-04"), day("later", "2026-12-26")])).toBe(2);
  });
});

describe("#3281 with the Hub card's running-or-next date (withActiveDateFirst)", () => {
  const event = (multiDates: MultiDateEntry[]): LiveEvent =>
    ({
      id: "evt",
      status: "scheduled",
      endedAt: null,
      whenMode: "multi_date",
      date: multiDates[0]!.date,
      doorsOpen: "20:00",
      endsAt: "23:00",
      timezone: "Africa/Lagos",
      recurrenceRule: null,
      multiDates,
      masterStartAtUtc: null,
      masterEndAtUtc: null,
    }) as unknown as LiveEvent;
  const at = (iso: string): number => Date.parse(iso);

  test("between dates, a cancelled next date gives way to the next live one", () => {
    // 6 Dec has passed; 13 Dec (next) is cancelled; 20 Dec is on.
    const e = event([
      day("d1", "2026-12-06"),
      day("d2", "2026-12-13", true),
      day("d3", "2026-12-20"),
    ]);
    expect(formatDraftDateLine(withActiveDateFirst(e, at("2026-12-08T12:00:00Z")))).toBe(
      lineOf("2026-12-20"),
    );
  });

  test("before the first date, a cancelled first date is skipped", () => {
    const e = event([day("d1", "2026-12-06", true), day("d2", "2026-12-13")]);
    expect(formatDraftDateLine(withActiveDateFirst(e, at("2026-12-01T00:00:00Z")))).toBe(
      lineOf("2026-12-13"),
    );
  });

  // [TEST-MOD-APPROVED #3281 bundle 2] fleet R1 reversed on purpose: a
  // cancelled night is never "next" (it does not drive the phase), so once the
  // last live date has passed the event has ENDED and its card names that last
  // real date, not the cancelled night it will never hold.
  test("the only future date cancelled: the event has ended on its last live date", () => {
    // Fri 4 Dec has passed; Sat 19 Dec, the last date, is cancelled; 10 Dec.
    const e = event([day("d1", "2026-12-04"), day("d2", "2026-12-19", true)]);
    const now = at("2026-12-10T12:00:00Z");
    expect(deriveEventPhase(e, now).phase).toBe("ended");
    expect(deriveLiveStatus(e, now)).toBe("past");
    const line = formatDraftDateLine(withActiveDateFirst(e, now));
    expect(line).toBe(lineOf("2026-12-04"));
    expect(line).not.toBe(lineOf("2026-12-19"));
  });

  test("two cancelled next dates, then a live one: the live one", () => {
    const e = event([
      day("d1", "2026-12-04"),
      day("d2", "2026-12-12", true),
      day("d3", "2026-12-19", true),
      day("d4", "2026-12-26"),
    ]);
    expect(formatDraftDateLine(withActiveDateFirst(e, at("2026-12-10T12:00:00Z")))).toBe(
      lineOf("2026-12-26"),
    );
  });

  test("during a live later date: that date", () => {
    const e = event([day("d1", "2026-12-04", true), day("d2", "2026-12-19")]);
    // 19 Dec 20:30 Lagos = 19:30Z, inside 20:00-23:00.
    expect(formatDraftDateLine(withActiveDateFirst(e, at("2026-12-19T19:30:00Z")))).toBe(
      lineOf("2026-12-19"),
    );
  });

  test("the reordered list keeps every date, cancelled ones included", () => {
    const e = event([
      day("d1", "2026-12-06"),
      day("d2", "2026-12-13", true),
      day("d3", "2026-12-20"),
    ]);
    const ids = (withActiveDateFirst(e, at("2026-12-08T12:00:00Z")).multiDates ?? []).map((d) => d.id);
    expect(ids).toEqual(["d3", "d1", "d2"]);
  });

  test("no cancelled dates: unchanged from before (#4677)", () => {
    const e = event([day("d1", "2026-12-06"), day("d2", "2026-12-13"), day("d3", "2026-12-20")]);
    expect(
      (withActiveDateFirst(e, at("2026-12-08T12:00:00Z")).multiDates ?? []).map((d) => d.id),
    ).toEqual(["d2", "d1", "d3"]);
  });
});

describe("#3281 the flag never leaves the device", () => {
  test("multiDatesWithoutCancelledFlag drops only the flag and keeps every row", () => {
    const list = [day("a", "2026-12-19", true), day("b", "2026-12-20")];
    const out = multiDatesWithoutCancelledFlag(list)!;
    expect(out).toEqual([
      { id: "a", date: "2026-12-19", startTime: "20:00", endTime: "23:00", overrides: blank },
      { id: "b", date: "2026-12-20", startTime: "20:00", endTime: "23:00", overrides: blank },
    ]);
    expect("cancelled" in out[0]!).toBe(false);
    // The caller's list is not touched.
    expect(list[0]!.cancelled).toBe(true);
    expect(multiDatesWithoutCancelledFlag(null)).toBeNull();
  });
});
