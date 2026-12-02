// ORCH-0828 + issue #4677 C — deriveLiveStatus contract.
//
// ORCH-0828: a date-only `event.date` must never be parsed as UTC midnight;
// the start comes from the timezone-aware master start.
//
// issue #4677 C: the old "4h before start to 24h after start" LIVE window is
// deleted. LIVE now runs from doors (the master start) to the END time and
// stops there; with no end time it runs to the end of that local day; a
// multi-date event between its dates is "upcoming". All of this is decided by
// the one phase owner `resolveEventPhase` (@mingla/offering-rendering).

import { describe, expect, test } from "@jest/globals";

import type { LiveEvent } from "../../store/liveEventStore";
import {
  deriveEventPhase,
  deriveLiveStatus,
  deriveLiveStatusFromWindow,
  withActiveDateFirst,
} from "../eventLifecycle";
import { formatDraftDateLine } from "../eventDateDisplay";

const BASE: Partial<LiveEvent> = {
  id: "evt-big-party",
  name: "Big Party",
  status: "scheduled",
  endedAt: null,
  whenMode: "single",
  date: "2026-05-14",
  doorsOpen: "16:00",
  endsAt: null,
  timezone: "America/New_York",
  recurrenceRule: null,
  multiDates: null,
  masterStartAtUtc: "2026-05-14T20:00:00.000Z",
  masterEndAtUtc: null,
};

const cast = (patch: Partial<LiveEvent>): LiveEvent =>
  ({ ...BASE, ...patch }) as LiveEvent;
const at = (iso: string): number => Date.parse(iso);

describe("deriveLiveStatus — ORCH-0828 timezone-aware contract", () => {
  test("T-12 upcoming when now is well before master start", () => {
    expect(deriveLiveStatus(cast({}), at("2026-05-14T05:38:39.000Z"))).toBe(
      "upcoming",
    );
  });

  test("T-13 live when now is after the start and before the end", () => {
    expect(
      deriveLiveStatus(
        cast({ masterEndAtUtc: "2026-05-15T02:00:00.000Z" }),
        at("2026-05-14T20:30:00.000Z"),
      ),
    ).toBe("live");
  });

  test("T-15 cancelled overrides time math", () => {
    expect(
      deriveLiveStatus(cast({ status: "cancelled" }), at("2026-05-14T20:30:00.000Z")),
    ).toBe("cancelled");
  });

  test("T-16 upcoming when the event has no date at all", () => {
    expect(
      deriveLiveStatus(
        cast({ date: null, masterStartAtUtc: null }),
        at("2026-05-14T20:30:00.000Z"),
      ),
    ).toBe("upcoming");
  });

  test("Bug C regression — date-only string no longer triggers premature 'live'", () => {
    const status = deriveLiveStatus(cast({}), at("2026-05-14T05:38:39.000Z"));
    expect(status).not.toBe("live");
    expect(status).toBe("upcoming");
  });

  test("endedAt overrides time math", () => {
    expect(
      deriveLiveStatus(
        cast({ endedAt: "2026-05-14T22:00:00.000Z" }),
        at("2026-05-14T20:30:00.000Z"),
      ),
    ).toBe("past");
  });
});

describe("issue #4677 C — LIVE reads the end time", () => {
  // Prod shape: 29 Nov 23:00 → 30 Nov 04:00 UTC (Lagos), shown LIVE until
  // 30 Nov 23:00 by the old start+24h window.
  const prodLike = cast({
    date: "2026-11-30",
    doorsOpen: "00:00",
    endsAt: "05:00",
    timezone: "Africa/Lagos",
    masterStartAtUtc: "2026-11-29T23:00:00.000Z",
    masterEndAtUtc: "2026-11-30T04:00:00.000Z",
  });

  test("before doors → upcoming", () => {
    expect(deriveLiveStatus(prodLike, at("2026-11-29T22:59:00.000Z"))).toBe("upcoming");
  });
  test("at doors → live", () => {
    expect(deriveLiveStatus(prodLike, at("2026-11-29T23:00:00.000Z"))).toBe("live");
  });
  test("during → live", () => {
    expect(deriveLiveStatus(prodLike, at("2026-11-30T02:00:00.000Z"))).toBe("live");
  });
  test("1 minute after the end → past (the old window said live)", () => {
    expect(deriveLiveStatus(prodLike, at("2026-11-30T04:01:00.000Z"))).toBe("past");
  });
  test("10:00 next morning → past", () => {
    expect(deriveLiveStatus(prodLike, at("2026-11-30T10:00:00.000Z"))).toBe("past");
  });
  test("ended operator status → past even mid-window", () => {
    expect(
      deriveLiveStatus(cast({ ...prodLike, status: "ended" }), at("2026-11-30T02:00:00.000Z")),
    ).toBe("past");
  });

  test("missing end time → live until the end of that local day", () => {
    // New York 16:00 EDT start, no end: local midnight is 04:00Z next day.
    const noEnd = cast({});
    expect(deriveLiveStatus(noEnd, at("2026-05-15T03:59:00.000Z"))).toBe("live");
    expect(deriveLiveStatus(noEnd, at("2026-05-15T04:00:00.000Z"))).toBe("past");
  });

  test("multi-date: between dates is upcoming with the next-date flag", () => {
    const multi = cast({
      whenMode: "multi_date",
      timezone: "Africa/Lagos",
      multiDates: [
        { id: "d1", date: "2026-12-06", startTime: "20:00", endTime: "23:00", overrides: { title: null, description: null, location: null } },
        { id: "d2", date: "2026-12-13", startTime: "20:00", endTime: "23:00", overrides: { title: null, description: null, location: null } },
      ] as unknown as LiveEvent["multiDates"],
    });
    expect(deriveLiveStatus(multi, at("2026-12-06T20:00:00.000Z"))).toBe("live");
    const between = deriveEventPhase(multi, at("2026-12-08T12:00:00.000Z"));
    expect(between.phase).toBe("upcoming");
    expect(between.betweenDates).toBe(true);
    expect(between.activeStartMs).toBe(at("2026-12-13T19:00:00.000Z"));
    expect(deriveLiveStatus(multi, at("2026-12-13T21:00:00.000Z"))).toBe("live");
    expect(deriveLiveStatus(multi, at("2026-12-13T22:01:00.000Z"))).toBe("past");
  });

  test("Recent index rows read endsAt (no start+24h)", () => {
    const row = {
      status: "scheduled",
      endedAt: null,
      startsAt: "2026-11-29T23:00:00.000Z",
      endsAt: "2026-11-30T04:00:00.000Z",
    };
    expect(deriveLiveStatusFromWindow(row, at("2026-11-30T03:00:00.000Z"))).toBe("live");
    expect(deriveLiveStatusFromWindow(row, at("2026-11-30T04:01:00.000Z"))).toBe("past");
    expect(
      deriveLiveStatusFromWindow({ ...row, status: "cancelled" }, at("2026-11-30T03:00:00.000Z")),
    ).toBe("cancelled");
  });
});

describe("#4677 rework — the Hub card's date line follows the running or next date", () => {
  const D = (id: string, date: string) => ({
    id,
    date,
    startTime: "20:00",
    endTime: "23:00",
    overrides: { title: null, description: null, location: null },
  });
  const multi = cast({
    whenMode: "multi_date",
    timezone: "Africa/Lagos",
    multiDates: [D("d1", "2026-12-06"), D("d2", "2026-12-13"), D("d3", "2026-12-20")] as unknown as LiveEvent["multiDates"],
  });
  const lineOf = (date: string): string =>
    formatDraftDateLine(cast({ ...multi, multiDates: [D("x", date)] as unknown as LiveEvent["multiDates"] }));

  test("between dates: the NEXT date, not the first (past) one", () => {
    const now = at("2026-12-08T12:00:00.000Z");
    expect(deriveEventPhase(multi, now).betweenDates).toBe(true);
    expect(formatDraftDateLine(withActiveDateFirst(multi, now))).toBe(lineOf("2026-12-13"));
    expect(formatDraftDateLine(withActiveDateFirst(multi, now))).not.toBe(lineOf("2026-12-06"));
  });

  test("during a later date: that date; before the first: the first", () => {
    expect(formatDraftDateLine(withActiveDateFirst(multi, at("2026-12-20T20:30:00.000Z")))).toBe(
      lineOf("2026-12-20"),
    );
    expect(withActiveDateFirst(multi, at("2026-12-01T00:00:00.000Z"))).toBe(multi);
  });

  test("ended, cancelled and single events are unchanged", () => {
    expect(withActiveDateFirst(multi, at("2026-12-21T00:00:00.000Z"))).toBe(multi);
    const cancelled = cast({ ...multi, status: "cancelled" });
    expect(withActiveDateFirst(cancelled, at("2026-12-08T12:00:00.000Z"))).toBe(cancelled);
    const single = cast({});
    expect(withActiveDateFirst(single, at("2026-05-14T05:00:00.000Z"))).toBe(single);
  });
});
