/**
 * issue #3281 (bundle 7e) — a cancelled date of a SINGLE-date or RECURRING
 * event reads the same in Host as one of a multi-date event: never Live, never
 * next, never an Upcoming row, never a door sale. The cancelled days come from
 * event_dates (`LiveEvent.cancelledDays`); the one phase owner reads them.
 *
 * FAILS-ON-REVERT: drop `cancelled` from the single or the recurring branch of
 * liveEventPhaseOccurrences, or drop `cancelledDays` from
 * keepEventDatesAcrossLifecycleWrite.
 */
import { describe, expect, test } from "@jest/globals";

import type { RecurrenceRule } from "../../store/draftEventStore";
import type { LiveEvent } from "../../store/liveEventStore";
import { eventDetailStatusLabel } from "../../components/event/EventDetailHeroStatusPill";
import { doorSaleCandidates, isDoorSaleOpen } from "../../components/door/doorSaleCandidates";
import { buildBrandEventSummary } from "../brandEventSummary";
import { formatDraftDateLine } from "../eventDateDisplay";
import {
  deriveEventPhase,
  deriveLiveStatus,
  liveEventPhaseOccurrences,
  withActiveDateFirst,
} from "../eventLifecycle";
import { inviteGuestsDisabledFor } from "../guestRosterPills";
import { keepEventDatesAcrossLifecycleWrite } from "../lifecycleWriteKeepsDates";
import { normaliseEventRow } from "../upcomingBuilder";

const at = (iso: string): number => Date.parse(iso);

// Lagos (UTC+1), 20:00–23:00 local = 19:00Z–22:00Z.
const single = (over: Partial<LiveEvent> = {}): LiveEvent =>
  ({
    id: "e1",
    name: "Harmattan Night",
    status: "scheduled",
    endedAt: null,
    whenMode: "single",
    date: "2026-12-19",
    doorsOpen: "20:00",
    endsAt: "23:00",
    timezone: "Africa/Lagos",
    recurrenceRule: null,
    multiDates: null,
    masterStartAtUtc: "2026-12-19T19:00:00Z",
    masterEndAtUtc: "2026-12-19T22:00:00Z",
    ...over,
  }) as unknown as LiveEvent;

const RULE = { preset: "weekly", byDay: "SA", termination: { kind: "count", count: 3 } } as RecurrenceRule;
/** Saturdays 19 Dec, 26 Dec and 2 Jan. */
const weekly = (cancelledDays?: string[], over: Partial<LiveEvent> = {}): LiveEvent =>
  single({ whenMode: "recurring", recurrenceRule: RULE, cancelledDays, ...over });

describe("#3281 a single event whose date is cancelled", () => {
  const e = single({ cancelledDays: ["2026-12-19"] });

  test("before, during and up to its end: cancelled, never Upcoming or Live; then ended", () => {
    for (const iso of ["2026-12-01T00:00:00Z", "2026-12-19T19:00:00Z", "2026-12-19T21:59:59.999Z"]) {
      expect(deriveLiveStatus(e, at(iso))).toBe("cancelled");
      expect(deriveEventPhase(e, at(iso)).noLiveDates).toBe(true);
      expect(normaliseEventRow(e, at(iso))).toBeNull();
    }
    expect(deriveLiveStatus(e, at("2026-12-19T22:00:00Z"))).toBe("past");
  });

  test("the same event without the cancellation is untouched", () => {
    expect(deriveLiveStatus(single(), at("2026-12-19T18:59:59Z"))).toBe("upcoming");
    expect(deriveLiveStatus(single(), at("2026-12-19T20:00:00Z"))).toBe("live");
    expect(isDoorSaleOpen(single())).toBe(true);
  });

  test("no door sale and no invites, before and after its end", () => {
    for (const iso of ["2026-12-19T12:00:00Z", "2026-12-19T20:00:00Z"]) {
      expect(doorSaleCandidates([e], at(iso))).toEqual([]);
      expect(doorSaleCandidates([single()], at(iso))).toHaveLength(1);
    }
    expect(isDoorSaleOpen(e)).toBe(false); // reads the dates, not the clock
    expect(inviteGuestsDisabledFor(deriveLiveStatus(e, at("2026-12-19T12:00:00Z")))).toBe(true);
  });

  test("the brand summary counts it as past, not upcoming", () => {
    // The summary reads the real clock, so the date is always ahead of it.
    const day = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
    const future = { date: day, masterStartAtUtc: `${day}T19:00:00Z`, masterEndAtUtc: `${day}T22:00:00Z` };
    expect(buildBrandEventSummary([single(future)], []).counts.upcoming).toBe(1);
    const counts = buildBrandEventSummary([single({ ...future, cancelledDays: [day] })], []).counts;
    expect([counts.upcoming, counts.past]).toEqual([0, 1]);
  });

  test("the event's own cancel and an ended event keep their own words", () => {
    const now = at("2026-12-19T12:00:00Z");
    expect(deriveEventPhase({ ...e, status: "cancelled" }, now).phase).toBe("cancelled");
    expect(deriveLiveStatus({ ...e, endedAt: "2026-12-18T00:00:00Z" }, now)).toBe("past");
  });

  test("no end time: cancelled until the end of its local day", () => {
    const open = single({ endsAt: null, masterEndAtUtc: null, cancelledDays: ["2026-12-19"] });
    expect(deriveLiveStatus(open, at("2026-12-19T22:59:00Z"))).toBe("cancelled");
    expect(deriveLiveStatus(open, at("2026-12-19T23:00:00Z"))).toBe("past");
  });

  test("another day's cancellation does not close it", () => {
    expect(isDoorSaleOpen(single({ cancelledDays: ["2026-12-20"] }))).toBe(true);
  });
});

describe("#3281 a recurring event with a cancelled date", () => {
  test("first date cancelled: that night is not Live or for sale, and the next one leads", () => {
    const e = weekly(["2026-12-19"]);
    const night = at("2026-12-19T20:00:00Z");
    expect(deriveLiveStatus(e, night)).toBe("upcoming");
    expect(deriveEventPhase(e, night).betweenDates).toBe(false);
    expect(doorSaleCandidates([e], night)).toEqual([]);
    expect(normaliseEventRow(e, night)!.startAtUtc!.toISOString()).toBe("2026-12-26T19:00:00.000Z");
    expect(withActiveDateFirst(e, night).date).toBe("2026-12-26");
    expect(formatDraftDateLine(withActiveDateFirst(e, night))).toContain("26");
    expect(deriveLiveStatus(e, at("2026-12-26T20:00:00Z"))).toBe("live");
    expect(doorSaleCandidates([e], at("2026-12-26T12:00:00Z"))).toHaveLength(1);
  });

  test("middle date cancelled: between dates that night, the third one next", () => {
    const phase = deriveEventPhase(weekly(["2026-12-26"]), at("2026-12-26T20:00:00Z"));
    expect([phase.phase, phase.betweenDates]).toEqual(["upcoming", true]);
    expect(phase.activeStartMs).toBe(at("2027-01-02T19:00:00Z"));
  });

  test("last date cancelled: ended once the last live night is over", () => {
    expect(deriveLiveStatus(weekly(["2027-01-02"]), at("2026-12-26T22:00:00Z"))).toBe("past");
    expect(deriveLiveStatus(weekly(), at("2026-12-26T22:00:00Z"))).toBe("upcoming");
  });

  test("every date cancelled: cancelled until the last would have ended, door closed", () => {
    const e = weekly(["2026-12-19", "2026-12-26", "2027-01-02"]);
    expect(deriveLiveStatus(e, at("2026-12-26T20:00:00Z"))).toBe("cancelled");
    expect(isDoorSaleOpen(e)).toBe(false);
    expect(deriveLiveStatus(e, at("2027-01-02T22:00:00Z"))).toBe("past");
  });

  test("a cross-midnight night is matched by the day it starts", () => {
    const late = weekly(["2026-12-19"], { doorsOpen: "22:00", endsAt: "02:00" });
    expect(liveEventPhaseOccurrences(late).map((o) => o.cancelled === true)).toEqual([true, false, false]);
  });

  test("a missing rule never turns one cancelled date into a cancelled series", () => {
    const e = weekly(["2026-12-19"], { recurrenceRule: null });
    expect(isDoorSaleOpen(e)).toBe(true);
    expect(deriveEventPhase(e, at("2026-12-01T00:00:00Z")).noLiveDates).toBe(false);
  });
});

describe("#3281 the pill's words", () => {
  test("one date is singular, a series is plural, and the operator's cancel wins", () => {
    expect(eventDetailStatusLabel("past", false, false, true, true)).toBe("Date cancelled");
    expect(eventDetailStatusLabel("past", false, false, true)).toBe("Dates cancelled");
    expect(eventDetailStatusLabel("past", true, false, true, true)).toBe("Cancelled");
    expect(eventDetailStatusLabel("past", false, false, false, true)).toBe("Ended");
  });
});

describe("#3281 ending ticket sales does not reopen a cancelled date", () => {
  test("the dates and which of them are cancelled travel together", () => {
    const answer = single({ date: null, doorsOpen: null, endsAt: null, masterStartAtUtc: null, masterEndAtUtc: null });
    const kept = keepEventDatesAcrossLifecycleWrite(answer, single({ cancelledDays: ["2026-12-19"] }));
    expect(kept.cancelledDays).toEqual(["2026-12-19"]);
    expect(isDoorSaleOpen(kept)).toBe(false);
    expect("cancelledDays" in keepEventDatesAcrossLifecycleWrite(answer, single())).toBe(false);
  });
});
