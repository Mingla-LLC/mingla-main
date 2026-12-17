/* eslint-disable import/first */
/**
 * issue #3281 (bundle 2) — an event whose every date is cancelled buckets as
 * past (Hub tab, brand summary), and both pills still say why: the Hub list
 * card and the event detail hero read "DATES CANCELLED", not "ENDED" and not
 * "UPCOMING". After the last cancelled night would have ended, they say ENDED.
 *
 * FAILS-ON-REVERT: gate either caller's flag on status === "upcoming" again
 * and the past-bucketed event loses its pill.
 */
import React from "react";
import { describe, expect, jest, test } from "@jest/globals";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface TestInstance {
  type: unknown;
  props: Record<string, unknown>;
  findAll: (predicate: (node: TestInstance) => boolean) => TestInstance[];
}
interface Renderer {
  root: TestInstance;
  update: (node: React.ReactElement) => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => void) => void;
};
const { act } = TestRenderer;

jest.mock("../../../hooks/useEventOrders", () => ({
  useEventOrders: () => ({ data: [], status: "ready" }),
}));
jest.mock("../../ui/EventCoverMedia", () => ({ EventCoverMedia: (): null => null }));
jest.mock("../../ui/Icon", () => ({ Icon: (): null => null }));
jest.mock("../../offering/DraftSelectCheckbox", () => ({ DraftSelectCheckbox: (): null => null }));
jest.mock("../../offering/DraftSelectOverlay", () => ({
  DraftSelectOverlay: (): null => null,
  useDraftHoldRing: () => ({ ringOpacity: 0, pressHandlers: { onPressIn: () => {}, onPressOut: () => {} } }),
}));

import type { MultiDateEntry } from "../../../store/draftEventStore";
import type { LiveEvent } from "../../../store/liveEventStore";
import { EventListCard } from "../EventListCard";
import { EventDetailHeroStatusPill } from "../EventDetailHeroStatusPill";
import { deriveCardStatus } from "../../../../app/(tabs)/hub/eventCardStatus";
import { deriveEventPhase } from "../../../utils/eventLifecycle";

const blank = { title: null, description: null, venueName: null, address: null, onlineUrl: null };
const day = (id: string, date: string): MultiDateEntry => ({
  id,
  date,
  startTime: "20:00",
  endTime: "23:00",
  overrides: blank,
  cancelled: true,
});
// Far ahead so "every date cancelled" holds whatever the clock says.
const allCancelled = {
  id: "e1",
  name: "Harmattan Weekender",
  status: "scheduled",
  endedAt: null,
  whenMode: "multi_date",
  date: "2099-12-19",
  doorsOpen: "20:00",
  endsAt: "23:00",
  timezone: "Africa/Lagos",
  recurrenceRule: null,
  multiDates: [day("d1", "2099-12-19"), day("d2", "2099-12-20")],
  masterStartAtUtc: null,
  masterEndAtUtc: null,
  tickets: [],
  coverHue: 0,
  venueName: null,
  address: null,
  format: "in_person",
} as unknown as LiveEvent;

const textOf = (tree: Renderer): string =>
  tree.root
    .findAll((n) => typeof n.type === "string" && n.type === "Text")
    .map((n) => [n.props.children].flat().join(""))
    .join(" | ");

describe("#3281 every date cancelled: the pills", () => {
  test("the Hub buckets it as past and the list card says DATES CANCELLED", () => {
    const status = deriveCardStatus(allCancelled);
    expect(status).toBe("past");
    let tree!: Renderer;
    act(() => {
      tree = TestRenderer.create(
        <EventListCard
          event={allCancelled}
          kind="live"
          brand={{ id: "b1", displayName: "Brand" } as never}
          status={status}
          onOpen={() => {}}
          onManageOpen={() => {}}
        />,
      );
    });
    const text = textOf(tree);
    expect(text).toContain("Dates cancelled");
    expect(text).not.toContain("Ended");
    expect(text).not.toContain("Upcoming");
  });

  test("the detail hero pill says DATES CANCELLED for a past-bucketed event, ENDED otherwise", () => {
    expect(deriveEventPhase(allCancelled).noLiveDates).toBe(true);
    let tree!: Renderer;
    act(() => {
      tree = TestRenderer.create(<EventDetailHeroStatusPill status="past" noLiveDates />);
    });
    expect(textOf(tree)).toBe("Dates cancelled");
    act(() => {
      tree.update(<EventDetailHeroStatusPill status="past" />);
    });
    expect(textOf(tree)).toBe("Ended");
    act(() => {
      tree.update(<EventDetailHeroStatusPill status="past" cancelled noLiveDates />);
    });
    expect(textOf(tree)).toBe("Cancelled");
  });
});
