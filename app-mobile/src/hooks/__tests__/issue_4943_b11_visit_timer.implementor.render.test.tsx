// MINGLA-INVARIANT: I-4943-EXPLORER-VISIT-PROMPT-ON-TIME | issue #4943 | the Explorer post-visit prompt waits for the visit's own time with one timer and never polls.
// #4943 B11: the "how was it?" prompt keeps its clock without polling.
// FAILS-ON-REVERT: put the 60 s interval back and "asks once" fails; drop the
// waiting timer and "falls due" fails; drop the calendar watch and "moved" fails.

import React from "react";
import { AppState } from "react-native";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const mockRead = jest.fn();
jest.mock("../../services/supabase", () => {
  const builder: Record<string, unknown> = {};
  for (const step of ["select", "eq", "in", "not", "is", "lt", "order"]) builder[step] = () => builder;
  builder.limit = () => mockRead();
  return { supabase: { from: () => builder } };
});
const mockUser = { id: "me" };
jest.mock("../../store/appStore", () => ({ useAppStore: () => ({ user: mockUser }) }));

const { QueryClient, QueryClientProvider } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const { usePostExperienceCheck } = require("../usePostExperienceCheck") as typeof import("../usePostExperienceCheck");

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const visitAt = (ms: number) => ({
  data: [{ id: "visit-1", card_id: "c", card_data: { title: "Lantern Room" }, scheduled_at: new Date(ms).toISOString(), status: "confirmed", feedback_status: null }],
  error: null,
});

let hook: ReturnType<typeof usePostExperienceCheck>;
function Harness(): null {
  hook = usePostExperienceCheck();
  return null;
}
async function pass(ms: number): Promise<void> {
  await TestRenderer.act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

describe("#4943 post-visit prompt", () => {
  let client: InstanceType<typeof QueryClient>;
  let renderer: ReturnType<typeof TestRenderer.create>;
  let appState: (state: string) => void;

  const mount = async () => {
    await TestRenderer.act(async () => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={client}><Harness /></QueryClientProvider>,
      );
    });
    await pass(0);
  };

  beforeEach(() => {
    jest.useFakeTimers();
    mockRead.mockReset();
    client = new QueryClient();
    jest.spyOn(console, "error").mockImplementation(() => {});
    jest.spyOn(AppState, "addEventListener").mockImplementation(((_: string, listener: (state: string) => void) => {
      appState = listener;
      return { remove: () => undefined };
    }) as never);
  });
  afterEach(() => {
    TestRenderer.act(() => renderer.unmount());
    client.clear();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("asks once when nothing is planned, then stays quiet", async () => {
    mockRead.mockResolvedValue({ data: [], error: null });
    await mount();
    await pass(HOUR);
    expect(mockRead).toHaveBeenCalledTimes(1);
    expect(hook.showReviewModal).toBe(false);
  });

  it("shows the prompt within a minute of the visit falling due, with one wait and no polling", async () => {
    mockRead.mockResolvedValue(visitAt(Date.now() + 2 * HOUR));
    await mount();
    await pass(2 * HOUR - 1_000);
    expect(mockRead).toHaveBeenCalledTimes(1);
    expect(hook.showReviewModal).toBe(false);
    await pass(MINUTE);
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(hook.showReviewModal).toBe(true);
    expect(hook.pendingReview?.placeName).toBe("Lantern Room");
  });

  it("a visit moved earlier is picked up from the calendar change", async () => {
    mockRead.mockResolvedValue(visitAt(Date.now() + 5 * HOUR));
    await mount();
    mockRead.mockResolvedValue(visitAt(Date.now() + 10 * MINUTE));
    client.setQueryData(["calendarEntries", "me"], []);
    await pass(11 * MINUTE);
    expect(hook.showReviewModal).toBe(true);
  });

  it("a change that lands while a read is running is read again", async () => {
    let finishFirst: (value: unknown) => void = () => {};
    mockRead.mockReturnValueOnce(new Promise((resolve) => { finishFirst = resolve; }));
    await mount();
    mockRead.mockResolvedValue(visitAt(Date.now() - MINUTE));
    await TestRenderer.act(async () => appState("active"));
    finishFirst({ data: [], error: null });
    await pass(5_000);
    expect(mockRead).toHaveBeenCalledTimes(2);
    expect(hook.showReviewModal).toBe(true);
  });

  it("a visit weeks away does not overflow the phone timer", async () => {
    mockRead.mockResolvedValue(visitAt(Date.now() + 60 * 24 * HOUR));
    await mount();
    await pass(HOUR);
    expect(mockRead).toHaveBeenCalledTimes(1);
  });

  it("a failed read is retried with growing gaps", async () => {
    mockRead.mockResolvedValue({ data: null, error: { message: "offline" } });
    await mount();
    await pass(HOUR);
    expect(mockRead.mock.calls.length).toBeGreaterThan(3);
    expect(mockRead.mock.calls.length).toBeLessThan(10);
  });

  it("closing the prompt without a review brings it back about a minute later, as before", async () => {
    mockRead.mockResolvedValue(visitAt(Date.now() - MINUTE));
    await mount();
    await pass(3_000);
    expect(hook.showReviewModal).toBe(true);
    await TestRenderer.act(async () => hook.dismissReview());
    expect(hook.showReviewModal).toBe(false);
    await pass(MINUTE + 3_000);
    expect(hook.showReviewModal).toBe(true);
  });
});
