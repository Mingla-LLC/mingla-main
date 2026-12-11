/**
 * issue #3281 — the live guest roster reloads through one coalescing owner.
 *
 * Before: a 15 s poll plus a full reload on EVERY change event, no debounce,
 * each one from the first page. A busy door (a scan or sale every second or
 * two) meant back-to-back full rebuilds.
 *
 * FAILS ON REVERT: run every request straight away -> "a burst of change
 * events" fails (20 runs, not 1); let runs overlap -> "never two at once"
 * fails; drop the gap -> "a slow refresh spaces the next one" fails.
 */
import { createGuestRosterRefresher } from "../guestRosterRefresh";

type Deferred = { resolve: () => void; promise: Promise<void> };
const deferred = (): Deferred => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { resolve, promise };
};

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe("issue #3281 — guest roster refresh coalescing", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-10T20:00:00Z"));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("a burst of change events at a busy door becomes one refresh", async () => {
    const run = jest.fn(() => Promise.resolve());
    const r = createGuestRosterRefresher({ run });
    for (let i = 0; i < 20; i += 1) {
      r.request();
      jest.advanceTimersByTime(100);
    }
    expect(run).toHaveBeenCalledTimes(0);
    jest.advanceTimersByTime(1_500);
    expect(run).toHaveBeenCalledTimes(1);
    r.dispose();
  });

  it("a steady stream still refreshes by the max wait, and only a few times a minute", async () => {
    const run = jest.fn(() => Promise.resolve());
    const r = createGuestRosterRefresher({ run });
    // One change event every 500 ms for a minute: 120 events.
    for (let i = 0; i < 120; i += 1) {
      r.request();
      jest.advanceTimersByTime(500);
      await flushMicrotasks();
    }
    jest.advanceTimersByTime(10_000);
    await flushMicrotasks();
    expect(run.mock.calls.length).toBeGreaterThanOrEqual(6);
    expect(run.mock.calls.length).toBeLessThanOrEqual(13);
    r.dispose();
  });

  it("never runs two refreshes at once; a request during one runs once after it", async () => {
    const gates: Deferred[] = [];
    let active = 0;
    let maxActive = 0;
    const run = jest.fn(() => {
      const gate = deferred();
      gates.push(gate);
      active += 1;
      maxActive = Math.max(maxActive, active);
      return gate.promise.then(() => { active -= 1; });
    });
    const r = createGuestRosterRefresher({ run });
    r.flush();
    expect(run).toHaveBeenCalledTimes(1);
    r.flush();
    r.request();
    r.flush();
    expect(run).toHaveBeenCalledTimes(1);
    gates[0].resolve();
    await flushMicrotasks();
    jest.advanceTimersByTime(10_000);
    await flushMicrotasks();
    expect(run).toHaveBeenCalledTimes(2);
    expect(maxActive).toBe(1);
    gates[1].resolve();
    await flushMicrotasks();
    jest.advanceTimersByTime(30_000);
    expect(run).toHaveBeenCalledTimes(2);
    r.dispose();
  });

  it("a slow refresh spaces the next one by twice its duration", async () => {
    const gates: Deferred[] = [];
    const run = jest.fn(() => {
      const gate = deferred();
      gates.push(gate);
      return gate.promise;
    });
    const r = createGuestRosterRefresher({ run });
    r.flush();
    jest.advanceTimersByTime(4_000); // the refresh takes 4 s
    gates[0].resolve();
    await flushMicrotasks();
    r.request();
    jest.advanceTimersByTime(7_900);
    expect(run).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(200);
    expect(run).toHaveBeenCalledTimes(2);
    r.dispose();
  });

  it("a person's refresh skips the wait, and a failed refresh does not stop the next", async () => {
    const run = jest.fn()
      .mockImplementationOnce(() => Promise.reject(new Error("offline")))
      .mockImplementation(() => Promise.resolve());
    const r = createGuestRosterRefresher({ run });
    r.flush();
    expect(run).toHaveBeenCalledTimes(1);
    await flushMicrotasks();
    r.flush();
    expect(run).toHaveBeenCalledTimes(2);
    r.dispose();
  });

  it("a run that throws before returning its promise does not stop live refresh (tester P3-1)", async () => {
    const run = jest.fn()
      .mockImplementationOnce(() => { throw new Error("sync boom"); })
      .mockImplementation(() => Promise.resolve());
    const r = createGuestRosterRefresher({ run });
    r.flush();
    expect(run).toHaveBeenCalledTimes(1);
    await flushMicrotasks();
    r.flush();
    expect(run).toHaveBeenCalledTimes(2);
    r.dispose();
  });

  it("dispose leaves no timer behind", () => {
    const run = jest.fn(() => Promise.resolve());
    const r = createGuestRosterRefresher({ run });
    r.request();
    r.dispose();
    jest.advanceTimersByTime(60_000);
    expect(run).not.toHaveBeenCalled();
  });
});
