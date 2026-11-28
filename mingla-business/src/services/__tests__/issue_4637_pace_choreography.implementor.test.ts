import {
  ARI_REAL_STEP_MIN_DWELL_MS,
  ariActivityQueueDrainDelay,
  ariActivityTransitionDelay,
  ariTextReleaseDelay,
  nextAriActivityEvent,
} from "../ariPaceChoreography";

const event = (id: string, detail = true) => ({
  id,
  attempt_number: 1,
  sequence: Number(id),
  event_type: "workspace_read_started" as const,
  created_at: "2026-11-28T00:00:00.000Z",
  ...(detail
    ? {
        detail: {
          v: 1 as const,
          step_key: "read",
          label_key: "checking_settings",
          label: "Checking your records",
        },
      }
    : {}),
});

describe("#4637 activity choreography", () => {
  it("keeps real steps visible for at least 1200ms", () => {
    expect(ARI_REAL_STEP_MIN_DWELL_MS).toBe(1_200);
    expect(
      ariActivityTransitionDelay({
        current: event("1"),
        next: event("2"),
        currentShownAtMs: 1_000,
        nowMs: 1_450,
      }),
    ).toBe(750);
    expect(
      ariActivityTransitionDelay({
        current: event("1"),
        next: event("2"),
        currentShownAtMs: 1_000,
        nowMs: 2_300,
      }),
    ).toBe(0);
  });

  it("does not delay legacy or unchanged events", () => {
    expect(
      ariActivityTransitionDelay({
        current: event("1", false),
        next: event("2"),
        currentShownAtMs: 1_000,
        nowMs: 1_001,
      }),
    ).toBe(0);
    expect(
      ariActivityTransitionDelay({
        current: event("1"),
        next: event("1"),
        currentShownAtMs: 1_000,
        nowMs: 1_001,
      }),
    ).toBe(0);
    expect(
      ariActivityTransitionDelay({
        current: event("1"),
        next: event("2"),
        currentShownAtMs: 1_000,
        nowMs: 1_001,
        sameTurn: false,
      }),
    ).toBe(0);
  });

  it("buffers early text to the server pace floor and Stop releases it", () => {
    expect(
      ariTextReleaseDelay({
        sentAtMs: 1_000,
        nowMs: 2_000,
        hasCheckedWork: true,
      }),
    ).toBe(4_700);
    expect(
      ariTextReleaseDelay({
        sentAtMs: 1_000,
        nowMs: 7_000,
        hasCheckedWork: true,
      }),
    ).toBe(0);
    expect(
      ariTextReleaseDelay({
        sentAtMs: 1_000,
        nowMs: 1_050,
        hasCheckedWork: true,
        stopped: true,
      }),
    ).toBe(0);
  });

  it("plays every durable step in order when later events arrive together", () => {
    const events = [event("1"), event("2"), event("3")];
    expect(nextAriActivityEvent(events, events[0])?.id).toBe("2");
    expect(nextAriActivityEvent(events, events[1])?.id).toBe("3");
    expect(nextAriActivityEvent(events, events[2])).toBeNull();
  });

  it("keeps the terminal step mounted until its full dwell finishes", () => {
    expect(
      ariActivityQueueDrainDelay({
        current: event("3"),
        currentShownAtMs: 1_000,
        nowMs: 1_500,
        terminal: true,
      }),
    ).toBe(700);
    expect(
      ariActivityQueueDrainDelay({
        current: event("3"),
        currentShownAtMs: 1_000,
        nowMs: 2_500,
        terminal: true,
      }),
    ).toBe(0);
    expect(
      ariActivityQueueDrainDelay({
        current: event("3"),
        currentShownAtMs: 1_000,
        nowMs: 2_500,
        terminal: false,
      }),
    ).toBeNull();
  });
});
