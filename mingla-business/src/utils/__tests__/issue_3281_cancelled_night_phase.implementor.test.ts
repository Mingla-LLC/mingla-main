/**
 * issue #3281 (bundle 2) — a cancelled night never makes a Host event LIVE and
 * never drives its phase pill. The one phase owner
 * (packages/offering-rendering/eventPhase.ts) reads `cancelled` on each
 * occurrence; Host only passes it (eventLifecycle.ts). Every date cancelled:
 * "DATES CANCELLED" until the last would have ended, then ended — never LIVE,
 * never an Upcoming row, never a door sale.
 *
 * Event zone Africa/Lagos (UTC+1). Each date runs 20:00–23:00 local, so
 * 19:00Z–22:00Z.
 */
import { describe, expect, test } from "@jest/globals";

import type { MultiDateEntry } from "../../store/draftEventStore";
import type { LiveEvent } from "../../store/liveEventStore";
import {
  deriveEventPhase,
  deriveLiveStatus,
  liveEventPhaseOccurrences,
  withActiveDateFirst,
} from "../eventLifecycle";
import { normaliseEventRow } from "../upcomingBuilder";
import { buildBrandEventSummary } from "../brandEventSummary";
import { inviteGuestsDisabledFor } from "../guestRosterPills";
import { deriveCardStatus } from "../../../app/(tabs)/hub/eventCardStatus";
import { doorSaleCandidates } from "../../components/door/doorSaleCandidates";
import { eventDetailStatusLabel } from "../../components/event/EventDetailHeroStatusPill";
import { nextEventPhaseBoundaryDelayMs } from "../../../../packages/offering-rendering/eventPhase";

const blank = { title: null, description: null, venueName: null, address: null, onlineUrl: null };
const day = (id: string, date: string, cancelled = false, endTime = "23:00"): MultiDateEntry => ({
  id,
  date,
  startTime: "20:00",
  endTime,
  overrides: blank,
  ...(cancelled ? { cancelled: true as const } : {}),
});
const event = (multiDates: MultiDateEntry[], over: Partial<LiveEvent> = {}): LiveEvent =>
  ({
    id: "e1",
    name: "Harmattan Weekender",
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
    ...over,
  }) as unknown as LiveEvent;
const at = (iso: string): number => Date.parse(iso);

describe("#3281 a cancelled night is never LIVE", () => {
  const e = event([day("d1", "2026-12-19", true), day("d2", "2026-12-20")]);

  test("during a cancelled night with a later live one: upcoming, the live night next", () => {
    const now = at("2026-12-19T20:00:00Z");
    const phase = deriveEventPhase(e, now);
    expect(phase.phase).toBe("upcoming");
    expect(deriveLiveStatus(e, now)).toBe("upcoming");
    expect(phase.activeStartMs).toBe(at("2026-12-20T19:00:00Z"));
    expect(phase.noLiveDates).toBe(false);
  });

  test("the live night itself is still LIVE, at its exact edges", () => {
    expect(deriveEventPhase(e, at("2026-12-20T19:00:00Z") - 1).phase).toBe("upcoming");
    expect(deriveEventPhase(e, at("2026-12-20T19:00:00Z")).phase).toBe("happening_now");
    expect(deriveEventPhase(e, at("2026-12-20T22:00:00Z") - 1).phase).toBe("happening_now");
    expect(deriveEventPhase(e, at("2026-12-20T22:00:00Z")).phase).toBe("ended");
  });

  test("a cancelled night between two live ones: NEXT DATE after the first, never LIVE on the cancelled night", () => {
    const three = event([day("d1", "2026-12-18"), day("d2", "2026-12-19", true), day("d3", "2026-12-20")]);
    const now = at("2026-12-19T20:00:00Z");
    const phase = deriveEventPhase(three, now);
    expect(phase.phase).toBe("upcoming");
    expect(phase.betweenDates).toBe(true);
    expect(phase.activeStartMs).toBe(at("2026-12-20T19:00:00Z"));
  });

  test("a cancelled earlier night does not make the event read NEXT DATE", () => {
    const now = at("2026-12-19T23:30:00Z");
    expect(deriveEventPhase(e, now).betweenDates).toBe(false);
  });

  test("the occurrences keep every date, in list order, with the flag", () => {
    const occ = liveEventPhaseOccurrences(e);
    expect(occ).toHaveLength(2);
    expect(occ[0]!.cancelled).toBe(true);
    expect(occ[1]!.cancelled).toBeUndefined();
  });

  test("the phase timer skips a cancelled night's edges", () => {
    const now = at("2026-12-19T12:00:00Z");
    const input = {
      operatorStatus: "scheduled",
      endedAt: null,
      occurrences: liveEventPhaseOccurrences(e),
      timezone: "Africa/Lagos",
      nowMs: now,
    };
    expect(nextEventPhaseBoundaryDelayMs(input)).toBe(at("2026-12-20T19:00:00Z") - now);
  });
});

describe("#3281 the card and the Upcoming row follow the next LIVE night", () => {
  test("a cancelled next night between live ones: the card leads with the live one", () => {
    // Filtered index 0 vs list index 1: the cancelled first night never leads.
    const e = event([day("d1", "2026-12-19", true), day("d2", "2026-12-20")]);
    const out = withActiveDateFirst(e, at("2026-12-19T20:00:00Z"));
    expect(out.multiDates![0]!.id).toBe("d2");
  });

  test("a cancelled night in the middle, between two finished and one to come", () => {
    const e = event([
      day("d1", "2026-12-17"),
      day("d2", "2026-12-18"),
      day("d3", "2026-12-19", true),
      day("d4", "2026-12-20"),
    ]);
    const out = withActiveDateFirst(e, at("2026-12-19T20:30:00Z"));
    expect(out.multiDates![0]!.id).toBe("d4");
    expect(out.multiDates!.map((d) => d.id).sort()).toEqual(["d1", "d2", "d3", "d4"]);
  });

  test("the Upcoming row is dated at the live night, not the cancelled one", () => {
    const e = event([day("d1", "2026-12-19", true), day("d2", "2026-12-20")]);
    const row = normaliseEventRow(e, at("2026-12-19T20:00:00Z"));
    expect(row).not.toBeNull();
    expect(row!.status).toBe("upcoming");
    expect(row!.startAtUtc!.getTime()).toBe(at("2026-12-20T19:00:00Z"));
  });
});

describe("#3281 every date cancelled", () => {
  const e = event([day("d1", "2026-12-19", true), day("d2", "2026-12-20", true)]);

  test("before, during and after: never LIVE; dates cancelled, then ended", () => {
    for (const iso of ["2026-12-01T00:00:00Z", "2026-12-19T20:00:00Z", "2026-12-20T20:00:00Z"]) {
      const phase = deriveEventPhase(e, at(iso));
      expect(phase.phase).toBe("upcoming");
      expect(phase.noLiveDates).toBe(true);
      expect(phase.activeStartMs).toBeNull();
      expect(deriveLiveStatus(e, at(iso))).not.toBe("live");
    }
    expect(deriveEventPhase(e, at("2026-12-20T22:00:00Z") - 1).noLiveDates).toBe(true);
    const after = deriveEventPhase(e, at("2026-12-20T22:00:00Z"));
    expect(after.phase).toBe("ended");
    expect(after.noLiveDates).toBe(false);
  });

  test("a last night with no end time stays cancelled until the end of its local day", () => {
    const open = event([day("d1", "2026-12-19", true), day("d2", "2026-12-20", true, "")]);
    // End of 20 Dec in Lagos = 23:00Z.
    expect(deriveEventPhase(open, at("2026-12-20T22:59:00Z")).noLiveDates).toBe(true);
    expect(deriveEventPhase(open, at("2026-12-20T23:00:00Z")).phase).toBe("ended");
  });

  test("the operator's own state wins", () => {
    const now = at("2026-12-19T20:00:00Z");
    expect(deriveEventPhase({ ...e, status: "cancelled" } as LiveEvent, now).phase).toBe("cancelled");
    expect(deriveEventPhase({ ...e, status: "ended" } as LiveEvent, now).phase).toBe("ended");
    expect(deriveEventPhase({ ...e, endedAt: "2026-12-18T00:00:00Z" } as LiveEvent, now).phase).toBe("ended");
  });

  test("no Upcoming row, no door sale, and the pill says Dates cancelled", () => {
    const now = at("2026-12-19T20:00:00Z");
    expect(normaliseEventRow(e, now)).toBeNull();
    expect(doorSaleCandidates([e], now)).toEqual([]);
    expect(eventDetailStatusLabel("upcoming", false, false, true)).toBe("Dates cancelled");
    expect(eventDetailStatusLabel("upcoming", false, true, false)).toBe("Upcoming · next date");
    expect(eventDetailStatusLabel("upcoming", true, false, true)).toBe("Cancelled");
    // The event buckets as past (below), and the pill still names why.
    expect(eventDetailStatusLabel("past", false, false, true)).toBe("Dates cancelled");
  });

  test("never upcoming: the Hub, brand summary and guest invites treat it as cancelled", () => {
    const now = at("2026-12-19T20:00:00Z");
    expect(deriveLiveStatus(e, now)).toBe("cancelled");
    expect(deriveCardStatus(e)).not.toBe("upcoming");
    // Both read the clock; either side of the last night it is never upcoming.
    const summary = buildBrandEventSummary([e], []);
    expect(summary.counts.upcoming).toBe(0);
    expect(inviteGuestsDisabledFor(deriveLiveStatus(e, now))).toBe(true);
    // A cancelled night with a live one still ahead stays upcoming.
    const mixed = event([day("d1", "2026-12-19", true), day("d2", "2026-12-27")]);
    expect(deriveLiveStatus(mixed, now)).toBe("upcoming");
  });

  test("the phase timer fires when the last cancelled night would have ended", () => {
    const now = at("2026-12-19T12:00:00Z");
    const input = {
      operatorStatus: "scheduled",
      endedAt: null,
      occurrences: liveEventPhaseOccurrences(e),
      timezone: "Africa/Lagos",
      nowMs: now,
    };
    expect(nextEventPhaseBoundaryDelayMs(input)).toBe(at("2026-12-20T22:00:00Z") - now);
  });
});

describe("#3281 door sales never offer a cancelled night", () => {
  test("a cancelled first night today with a live night tomorrow: not offered today", () => {
    // Lagos 19 Dec 10:00 local. Local-day comparison uses the test machine's
    // zone, so pick an instant that is 19 Dec everywhere from UTC-9 to UTC+13.
    const e = event([day("d1", "2026-12-19", true), day("d2", "2026-12-20")]);
    expect(doorSaleCandidates([e], at("2026-12-19T10:00:00Z"))).toEqual([]);
  });

  test("the live night is offered on its own day", () => {
    const e = event([day("d1", "2026-12-19", true), day("d2", "2026-12-20")]);
    const out = doorSaleCandidates([e], at("2026-12-20T10:00:00Z"));
    expect(out.map((c) => c.eventId)).toEqual(["e1"]);
    expect(out[0]!.startAtUtc).toBe("2026-12-20T19:00:00.000Z");
  });

  test("a later live night of a multi-date event is offered on its day (it was not before)", () => {
    const e = event([day("d1", "2026-12-18"), day("d2", "2026-12-20")]);
    expect(doorSaleCandidates([e], at("2026-12-20T10:00:00Z")).map((c) => c.eventId)).toEqual(["e1"]);
  });
});

describe("#3281 nothing changes without cancelled dates", () => {
  test("single and multi-date phases match the plain rule", () => {
    const multi = event([day("d1", "2026-12-19"), day("d2", "2026-12-20")]);
    expect(deriveEventPhase(multi, at("2026-12-19T20:00:00Z")).phase).toBe("happening_now");
    expect(deriveEventPhase(multi, at("2026-12-19T23:00:00Z")).betweenDates).toBe(true);
    const single = event([day("d1", "2026-12-19")], {
      whenMode: "single",
      multiDates: null,
      masterStartAtUtc: "2026-12-19T19:00:00Z",
      masterEndAtUtc: "2026-12-19T22:00:00Z",
    });
    expect(deriveEventPhase(single, at("2026-12-19T20:00:00Z")).phase).toBe("happening_now");
    expect(deriveEventPhase(single, at("2026-12-19T20:00:00Z")).noLiveDates).toBe(false);
  });
});
