// Loaded by issue_3859_expired_session_guard.implementor.happy.render.test.tsx,
// the registered ticket-cart render suite, the same way as the other #3281 cases.
//
// issue #3281 (one-day-left events) — reproduced on Android 8 Dec 2026: Buy
// ticket on the Lagos Edition opened "Pick your days · 1 day · We couldn't load
// the event days. Try again", the rows were greyed out and + did nothing. Now:
//   - one live date: the sheet has no day box, the date rides to the quote and
//     the button keeps Explorer's words (never "Pick at least one day above");
//   - offline still shows the day box (its message), with no dead Try again;
//   - an all-days pass with one date names that date;
//   - a real failure keeps Try again, and it calls the screen's refetch.
import React from "react";
import { readFileSync } from "fs";
import { join } from "path";

import {
  makeTicketCartProps,
  mockTicketQuote,
  mountTicketCart,
  renderedText,
  TestRenderer,
} from "./issue_3859_ticket_cart_session_harness";
import type { PublicEventOccurrenceLike } from "../../../hooks/usePublicEventBySlug";
import type { EventDayChooserProps } from "../EventDayChooser";

const { EventDayChooser } = jest.requireActual("../EventDayChooser") as {
  EventDayChooser: React.FC<EventDayChooserProps>;
};

const LAGOS = "day-lagos-20-dec";
const LAGOS_DAY: PublicEventOccurrenceLike = {
  id: LAGOS,
  startAt: "2030-12-20T10:00:00Z",
  endAt: "2030-12-20T20:00:00Z",
  timezone: "Africa/Lagos",
  isMaster: true,
};

const signedIn = {
  buyerUserId: "account-3281-one-day",
  buyerName: "Seth Explorer",
  buyerEmail: "seth@example.test",
  buyerPhone: "+15555550123",
};

const soleSelection = (status: "ready" | "offline" = "ready") => ({
  status,
  occurrences: [LAGOS_DAY] as never,
  selectedEventDateIds: [LAGOS],
  soleDay: true,
  soleDayLine: "Festival of African Cuisine: Lagos Edition · Sun, 20 Dec",
  pricingMode: "per_day" as const,
  timezone: "Africa/Lagos",
  onToggle: jest.fn(),
  onRetry: jest.fn(),
});

type Renderer = ReturnType<typeof TestRenderer.create>;
const chooserCount = (renderer: Renderer): number =>
  renderer.root.findAllByType("EventDayChooser" as never).length;

const mountChooser = (
  props: Partial<EventDayChooserProps> & Pick<EventDayChooserProps, "status">,
): Renderer => {
  let renderer: Renderer | null = null;
  TestRenderer.act(() => {
    renderer = TestRenderer.create(
      <EventDayChooser
        occurrences={[LAGOS_DAY]}
        selectedEventDateIds={[]}
        pricingMode="per_day"
        isPaid
        timezone="Africa/Lagos"
        highlightUnchosen={false}
        onToggle={jest.fn()}
        onRetry={jest.fn()}
        {...props}
      />,
    );
  });
  if (renderer === null) throw new Error("EventDayChooser did not mount");
  return renderer;
};

describe("issue #3281 — Explorer sells the one day left", () => {
  afterEach(() => {
    mockTicketQuote.data = null;
  });

  test("one live date: no day box, the date rides to the quote", () => {
    const renderer = mountTicketCart(
      makeTicketCartProps({ ...signedIn, multiDaySelection: soleSelection() }),
    );
    expect(chooserCount(renderer)).toBe(0);
    expect(
      (mockTicketQuote.input as { eventDateIds: string[] }).eventDateIds,
    ).toEqual([LAGOS]);
    const text = renderedText(renderer).join(" | ");
    // Explorer's own words, never the day block.
    expect(text).not.toContain("Pick at least one day above");
    expect(/Continue to Payment|Get tickets|Add tickets above/.test(text)).toBe(true);
    expect(text).not.toContain("We couldn’t load the event days.");
  });

  test("one live date: the date sits under the title; other carts have no such line", () => {
    const sole = mountTicketCart(
      makeTicketCartProps({ ...signedIn, multiDaySelection: soleSelection() }),
    );
    expect(renderedText(sole)).toContain(
      "Festival of African Cuisine: Lagos Edition · Sun, 20 Dec",
    );
    const twoDays = mountTicketCart(
      makeTicketCartProps({
        ...signedIn,
        multiDaySelection: { ...soleSelection(), soleDay: false },
      }),
    );
    expect(twoDays.root.findAllByProps({ testID: "issue-3281-sole-day-line" })).toHaveLength(0);
    const single = mountTicketCart(makeTicketCartProps({ ...signedIn }));
    expect(single.root.findAllByProps({ testID: "issue-3281-sole-day-line" })).toHaveLength(0);
  });

  test("offline still shows the day box with its message", () => {
    const renderer = mountTicketCart(
      makeTicketCartProps({ ...signedIn, multiDaySelection: soleSelection("offline") }),
    );
    expect(chooserCount(renderer)).toBe(1);
  });

  test("offline has no Try again (the paused read made it a dead tap)", () => {
    const renderer = mountChooser({ status: "offline" });
    const text = JSON.stringify(renderer.toJSON());
    expect(text).toContain("You’re offline. Reconnect to continue.");
    expect(renderer.root.findAllByProps({ testID: "issue-3281-day-retry" })).toHaveLength(0);
  });

  test("a real failure keeps Try again, and it calls the screen's refetch", () => {
    const onRetry = jest.fn();
    const renderer = mountChooser({ status: "error", onRetry });
    const retry = renderer.root.findByProps({ testID: "issue-3281-day-retry" });
    expect(retry.props.accessibilityLabel).toBe("Try again");
    TestRenderer.act(() => {
      retry.props.onPress();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test("an all-days pass with one date names it: 'Your dates · Every date of this event'", () => {
    const renderer = mountChooser({ status: "ready", pricingMode: "all_days", allDaysPass: true });
    const text = JSON.stringify(renderer.toJSON());
    expect(text).toContain("Your dates");
    expect(text).toContain("Every date of this event");
    expect(text).toContain("20 Dec");
    expect(text).not.toContain("Pass — all");
    expect(text).not.toContain("One price for all days");
  });

  test("the event screen picks the one live date and tells the sheet", () => {
    const screen = readFileSync(
      join(__dirname, "..", "..", "..", "screens", "Event", "ConsumerEventDetailScreen.tsx"),
      "utf8",
    );
    expect(screen).toContain("soleLiveOccurrenceId(validOccurrences)");
    expect(screen).toContain("selectedEventDateIds: chosenEventDateIds,");
    expect(screen).toContain("soleDay: soleLiveDateId !== null,");
    expect(screen).toContain("soleDayLine:");
  });
});
