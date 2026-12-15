/**
 * issue #3281 — after #4915 fixed the event page header, three more Host
 * surfaces still led a repeating event with the series' first, already-past
 * date. Seen live on 15 Dec 2026 with a weekly series that began Tue 24 Nov:
 * Reconciliation read "Upcoming · … Tue 24 Nov" and the brand profile list
 * showed an UPCOMING row dated "Tue 24 Nov". The RSVP event page builds its
 * date line the same way. All three now run the event through
 * `withActiveDateFirst`, like the Hub card.
 *
 * Fails on revert: drop `withActiveDateFirst` from any of the three and the
 * matching case fails.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, jest, test } from "@jest/globals";

import { liveEventToOfferingModel } from "../../components/offering/offeringCardModels";
import type { LiveEvent } from "../../store/liveEventStore";
import { formatShortDate } from "../eventDateDisplay";

const root = join(__dirname, "..", "..", "..");
const source = (...parts: string[]): string => readFileSync(join(root, ...parts), "utf8");

// A weekly Tuesday series of 8 nights, 7–11 PM New York, starting 24 Nov.
const weekly = (): LiveEvent =>
  ({
    id: "evt-weekly",
    name: "Weekly test night",
    status: "scheduled",
    endedAt: null,
    whenMode: "recurring",
    date: "2026-11-24",
    doorsOpen: "19:00",
    endsAt: "23:00",
    timezone: "America/New_York",
    recurrenceRule: { preset: "weekly", byDay: "TU", termination: { kind: "count", count: 8 } },
    multiDates: null,
    masterStartAtUtc: null,
    masterEndAtUtc: null,
    venueName: "Test Room",
    coverMediaUrl: null,
    coverMediaType: null,
    coverHue: 0,
  }) as unknown as LiveEvent;

afterEach(() => {
  jest.useRealTimers();
});

describe("#3281 other Host surfaces lead with the running or next date", () => {
  test("brand profile row: a weekly series between dates names the next Tuesday", () => {
    jest.useFakeTimers({ now: Date.parse("2026-12-15T12:00:00Z") });
    const model = liveEventToOfferingModel(weekly(), "upcoming");
    expect(model.subline).toContain(formatShortDate("2026-12-15"));
    expect(model.subline).not.toContain(formatShortDate("2026-11-24"));
    expect(model.subline).toContain("Test Room");
  });

  test("brand profile row: before the series starts, the first date still shows", () => {
    jest.useFakeTimers({ now: Date.parse("2026-11-20T12:00:00Z") });
    expect(liveEventToOfferingModel(weekly(), "upcoming").subline).toContain(
      formatShortDate("2026-11-24"),
    );
  });

  test.each([
    ["reconciliation", ["app", "event", "[id]", "reconciliation.tsx"]],
    ["RSVP event page", ["app", "rsvp", "[id]", "index.tsx"]],
  ])("%s computes its date line through withActiveDateFirst", (_label, parts) => {
    const text = source(...parts);
    expect(text).toMatch(/const dateLine = formatDraftDateLine\(withActiveDateFirst\(event\)\);/);
    expect(text).not.toMatch(/const dateLine = formatDraftDateLine\(event\);/);
  });
});
