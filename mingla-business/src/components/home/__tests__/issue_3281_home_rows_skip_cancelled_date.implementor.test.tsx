/**
 * issue #3281 (bundle 7e) — Home's Upcoming row and Live card print the running
 * or next LIVE date of a recurring event, never its cancelled first date; the
 * event header and RSVP header pill say one cancelled date in the singular.
 *
 * FAILS-ON-REVERT: format `event` instead of withActiveDateFirst(event) in
 * either row, or drop `singleDate` from EventDetailHeroStatusPill.
 */
/* eslint-disable @typescript-eslint/no-require-imports, import/first */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../ui/EventCoverMedia", () => ({ EventCoverMedia: () => null }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../HomeTripRow", () => ({ HomeTripRow: () => null }));
jest.mock("../../ui/Pill", () => ({ Pill: (p: { children: React.ReactNode }) => p.children }));
jest.mock("../../ui/GlassCard", () => ({ GlassCard: (p: { children: React.ReactNode }) => p.children }));

import type { LiveEvent } from "../../../store/liveEventStore";
import { normaliseEventRow } from "../../../utils/upcomingBuilder";
import { EventDetailHeroStatusPill } from "../../event/EventDetailHeroStatusPill";
import { LiveOfferingCard } from "../LiveOfferingCard";
import { UpcomingListItem } from "../UpcomingListItem";

const TestRenderer = require("react-test-renderer") as {
  create(el: React.ReactElement): { toJSON(): unknown; unmount(): void };
  act(cb: () => void): void;
};
const textOf = (el: React.ReactElement): string => {
  let tree!: ReturnType<typeof TestRenderer.create>;
  TestRenderer.act(() => {
    tree = TestRenderer.create(el);
  });
  const out = JSON.stringify(tree.toJSON());
  TestRenderer.act(() => tree.unmount());
  return out;
};

/** Saturdays 19 Dec (cancelled), 26 Dec and 2 Jan, 20:00–23:00 in Lagos. */
const weekly = {
  id: "e1",
  name: "Lantern Saturdays",
  status: "scheduled",
  endedAt: null,
  whenMode: "recurring",
  date: "2026-12-19",
  doorsOpen: "20:00",
  endsAt: "23:00",
  timezone: "Africa/Lagos",
  recurrenceRule: { preset: "weekly", byDay: "SA", termination: { kind: "count", count: 3 } },
  multiDates: null,
  masterStartAtUtc: "2026-12-19T19:00:00Z",
  masterEndAtUtc: "2026-12-19T22:00:00Z",
  cancelledDays: ["2026-12-19"],
} as unknown as LiveEvent;

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

describe("#3281 Home prints the next live date, not the cancelled one", () => {
  test("the Upcoming row on the cancelled night", () => {
    jest.setSystemTime(new Date("2026-12-19T20:00:00Z"));
    const item = normaliseEventRow(weekly)!;
    expect(item.status).toBe("upcoming");
    const noop = (): void => undefined;
    const out = textOf(
      <UpcomingListItem item={item} currentBrandCurrency="NGN" eventSalesSummaries={{}} onOpenDraft={noop} onOpenTrip={noop} onOpenLiveEvent={noop} />,
    );
    expect(out).toMatch(/\b26\b/);
    expect(out).not.toMatch(/\b19\b/);
  });

  test("the Live card on the next live night", () => {
    jest.setSystemTime(new Date("2026-12-26T20:00:00Z"));
    const item = normaliseEventRow(weekly)!;
    expect(item.status).toBe("live");
    const metrics = { revenueLabel: "₦0", soldValue: "0", capacityLabel: "Unlimited", capacity: null, progress: 0 };
    const out = textOf(<LiveOfferingCard item={item} metrics={metrics} onScanPress={() => undefined} />);
    expect(out).toMatch(/\b26\b/);
    expect(out).not.toMatch(/\b19\b/);
  });
});

describe("#3281 the header pill, drawn", () => {
  test("one date, a series, and an event that simply ended", () => {
    expect(textOf(<EventDetailHeroStatusPill status="past" noLiveDates singleDate />)).toContain("Date cancelled");
    expect(textOf(<EventDetailHeroStatusPill status="past" noLiveDates />)).toContain("Dates cancelled");
    expect(textOf(<EventDetailHeroStatusPill status="past" singleDate />)).toContain("Ended");
  });
});
