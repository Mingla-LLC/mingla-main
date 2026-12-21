/**
 * issue #3281 — the guest export wait outlasts the worker's one-minute tick.
 *
 * Before: 15 asks, 2 s apart (30 s), then "tap Export again". A job the
 * worker picked up after 49 s (seen in production) never opened.
 *
 * FAILS ON REVERT: cut the wait back to 30 s -> "a file ready after 49 s
 * opens" fails; drop the cancel checks -> "stops asking when the host
 * leaves" fails; say still-waiting on every ask -> "says so once" fails.
 */
import {
  GUEST_ROSTER_EXPORT_ASK_TIMEOUT_MS,
  GUEST_ROSTER_EXPORT_POLL_MS,
  GUEST_ROSTER_EXPORT_STILL_WAITING_MS,
  GUEST_ROSTER_EXPORT_WAIT_MS,
  waitForGuestRosterExport,
} from "../guestRosterExportWait";

/** A clock that only moves when the wait sleeps. */
const harness = (statusAt: (elapsedMs: number, call: number) => Record<string, unknown>) => {
  let clock = 1_000_000;
  const start = clock;
  const calls: number[] = [];
  const sleeps: number[] = [];
  return {
    calls,
    sleeps,
    elapsed: () => clock - start,
    advance: (ms: number) => { clock += ms; },
    deps: {
      jobId: "job-1",
      now: () => clock,
      sleep: (ms: number) => { sleeps.push(ms); clock += ms; return Promise.resolve(); },
      getStatus: (jobId: string) => {
        expect(jobId).toBe("job-1");
        calls.push(clock - start);
        return Promise.resolve(statusAt(clock - start, calls.length));
      },
    },
  };
};

describe("issue #3281 — waiting for the guest export", () => {
  it("waits 90 s, asks every 2 s and speaks up at 30 s", () => {
    expect(GUEST_ROSTER_EXPORT_POLL_MS).toBe(2_000);
    expect(GUEST_ROSTER_EXPORT_WAIT_MS).toBe(90_000);
    expect(GUEST_ROSTER_EXPORT_STILL_WAITING_MS).toBe(30_000);
    // The worker is kicked once a minute: the wait must outlast it.
    expect(GUEST_ROSTER_EXPORT_WAIT_MS).toBeGreaterThan(60_000 + 10_000);
  });

  it("opens a file that is ready on the first ask, with no sleep", async () => {
    const h = harness(() => ({ status: "ready", signedUrl: "https://files.test/a.csv", omittedPersonCount: 2 }));
    await expect(waitForGuestRosterExport(h.deps)).resolves.toEqual({
      kind: "ready", signedUrl: "https://files.test/a.csv", omittedPersonCount: 2,
    });
    expect(h.calls).toEqual([0]);
    expect(h.sleeps).toEqual([]);
  });

  it("a file ready after 49 s opens (the old 30 s wait gave up)", async () => {
    const onStillWaiting = jest.fn();
    const h = harness((elapsed) => elapsed >= 49_000
      ? { status: "ready", signedUrl: "https://files.test/b.csv", omittedPersonCount: 0 }
      : { status: "queued" });
    const result = await waitForGuestRosterExport({ ...h.deps, onStillWaiting });
    expect(result).toEqual({ kind: "ready", signedUrl: "https://files.test/b.csv", omittedPersonCount: 0 });
    expect(h.calls[h.calls.length - 1]).toBe(50_000);
    expect(onStillWaiting).toHaveBeenCalledTimes(1);
  });

  it("says it is still working once, as the wait reaches 30 s", async () => {
    const seen: number[] = [];
    const h = harness(() => ({ status: "running" }));
    await waitForGuestRosterExport({ ...h.deps, onStillWaiting: () => seen.push(h.elapsed()) });
    // Said just before the sleep that lands on 30 s, and never again.
    expect(seen).toEqual([28_000]);
  });

  it("gives up after 90 s, having asked at 90 s", async () => {
    const h = harness(() => ({ status: "queued" }));
    await expect(waitForGuestRosterExport(h.deps)).resolves.toEqual({ kind: "timeout" });
    expect(h.calls[0]).toBe(0);
    expect(h.calls[h.calls.length - 1]).toBe(90_000);
    expect(h.calls).toHaveLength(46);
    expect(h.sleeps.every((ms) => ms === 2_000)).toBe(true);
  });

  it("a file that turns up on the last ask still opens", async () => {
    const h = harness((elapsed) => elapsed >= 90_000
      ? { status: "ready", signedUrl: "https://files.test/c.csv" }
      : { status: "running" });
    await expect(waitForGuestRosterExport(h.deps)).resolves.toEqual({
      kind: "ready", signedUrl: "https://files.test/c.csv", omittedPersonCount: undefined,
    });
  });

  it("slow answers count against the wait", async () => {
    const h = harness(() => ({ status: "queued" }));
    const slow = { ...h.deps, getStatus: async (jobId: string) => { h.advance(10_000); return h.deps.getStatus(jobId); } };
    await expect(waitForGuestRosterExport(slow)).resolves.toEqual({ kind: "timeout" });
    // 12 s a round: asks land at 10, 22, ... 82 s; the next would pass 90 s.
    expect(h.calls).toHaveLength(8);
  });

  it("a failed job stops at once", async () => {
    const h = harness((_elapsed, call) => (call === 3 ? { status: "failed" } : { status: "running" }));
    await expect(waitForGuestRosterExport(h.deps)).resolves.toEqual({ kind: "failed" });
    expect(h.calls).toHaveLength(3);
  });

  it("ready without a link is not ready", async () => {
    const h = harness((_elapsed, call) => {
      if (call === 1) return { status: "ready" };
      if (call === 2) return { status: "ready", signedUrl: "" };
      if (call === 3) return { status: "ready", signedUrl: 7 };
      return { status: "ready", signedUrl: "https://files.test/d.csv" };
    });
    const result = await waitForGuestRosterExport(h.deps);
    expect(result.kind).toBe("ready");
    expect(h.calls).toHaveLength(4);
  });

  it("stops asking when the host leaves", async () => {
    let left = false;
    const h = harness((_elapsed, call) => {
      if (call === 3) left = true;
      return { status: "ready", signedUrl: "https://files.test/e.csv" };
    });
    const waiting = harness((_elapsed, call) => {
      if (call === 3) left = true;
      return { status: "running" };
    });
    await expect(waitForGuestRosterExport({ ...waiting.deps, isCancelled: () => left })).resolves.toEqual({ kind: "cancelled" });
    expect(waiting.calls).toHaveLength(3);
    // Already gone before the first ask: no call at all, and a ready file is not opened.
    await expect(waitForGuestRosterExport({ ...h.deps, isCancelled: () => true })).resolves.toEqual({ kind: "cancelled" });
    expect(h.calls).toHaveLength(0);
  });

  it("a ready answer that lands after the host left is not opened", async () => {
    let left = false;
    const h = harness(() => { left = true; return { status: "ready", signedUrl: "https://files.test/f.csv" }; });
    await expect(waitForGuestRosterExport({ ...h.deps, isCancelled: () => left })).resolves.toEqual({ kind: "cancelled" });
  });

  it("one dropped ask is asked again; three in a row are the caller's error", async () => {
    const flaky = harness(() => ({ status: "ready", signedUrl: "https://files.test/h.csv" }));
    let n = 0;
    const once = {
      ...flaky.deps,
      getStatus: (jobId: string) => {
        n += 1;
        return n <= 2 ? Promise.reject(new Error("network")) : flaky.deps.getStatus(jobId);
      },
    };
    await expect(waitForGuestRosterExport(once)).resolves.toMatchObject({ kind: "ready" });
    expect(n).toBe(3);
    expect(flaky.sleeps).toEqual([2_000, 2_000]);

    const down = harness(() => ({ status: "running" }));
    let asks = 0;
    const failing = {
      ...down.deps,
      getStatus: () => { asks += 1; return Promise.reject(new Error("guest_roster_export_status_failed")); },
    };
    await expect(waitForGuestRosterExport(failing)).rejects.toThrow("guest_roster_export_status_failed");
    expect(asks).toBe(3);

    // Failures that are not in a row never add up to an error.
    const patchy = harness(() => ({ status: "running" }));
    let k = 0;
    const alternating = {
      ...patchy.deps,
      getStatus: (jobId: string) => {
        k += 1;
        return k % 2 === 0 ? Promise.reject(new Error("network")) : patchy.deps.getStatus(jobId);
      },
    };
    await expect(waitForGuestRosterExport(alternating)).resolves.toEqual({ kind: "timeout" });
  });

  it("a ready file at 28 s opens with no still-waiting note", async () => {
    const onStillWaiting = jest.fn();
    const h = harness((elapsed) => elapsed >= 28_000
      ? { status: "ready", signedUrl: "https://files.test/i.csv" }
      : { status: "queued" });
    await expect(waitForGuestRosterExport({ ...h.deps, onStillWaiting })).resolves.toMatchObject({ kind: "ready" });
    expect(onStillWaiting).not.toHaveBeenCalled();
  });

  it("leaving during a sleep stops the wait with no further ask and no note", async () => {
    let left = false;
    const onStillWaiting = jest.fn();
    const h = harness(() => ({ status: "running" }));
    const deps = {
      ...h.deps,
      onStillWaiting,
      isCancelled: () => left,
      sleep: (ms: number) => { left = true; return h.deps.sleep(ms); },
    };
    await expect(waitForGuestRosterExport(deps)).resolves.toEqual({ kind: "cancelled" });
    expect(h.calls).toHaveLength(1);
    expect(onStillWaiting).not.toHaveBeenCalled();
  });

  it("an expired file is over: the next tap must start again", async () => {
    const h = harness(() => ({ status: "expired" }));
    await expect(waitForGuestRosterExport(h.deps)).resolves.toEqual({ kind: "failed" });
    expect(h.calls).toHaveLength(1);
  });

  it("an ask that never answers is given up after 10 s and counts as missed", async () => {
    expect(GUEST_ROSTER_EXPORT_ASK_TIMEOUT_MS).toBe(10_000);
    jest.useFakeTimers();
    try {
      let asks = 0;
      // Hangs twice, then answers: the wait recovers and the file opens.
      const recovering = waitForGuestRosterExport({
        jobId: "job-1",
        getStatus: () => {
          asks += 1;
          return asks <= 2
            ? new Promise<Record<string, unknown>>(() => undefined)
            : Promise.resolve({ status: "ready", signedUrl: "https://files.test/j.csv" });
        },
      });
      await jest.advanceTimersByTimeAsync(9_999);
      expect(asks).toBe(1);
      await jest.advanceTimersByTimeAsync(1 + 2_000);
      expect(asks).toBe(2);
      await jest.advanceTimersByTimeAsync(10_000 + 2_000);
      await expect(recovering).resolves.toMatchObject({ kind: "ready" });
      expect(asks).toBe(3);

      // Hangs for ever: three missed asks end the wait with an error, so
      // Export is never left frozen.
      let hung = 0;
      const stuck = waitForGuestRosterExport({
        jobId: "job-1",
        getStatus: () => { hung += 1; return new Promise<Record<string, unknown>>(() => undefined); },
      });
      const settled = stuck.then(() => "resolved", (e: Error) => e.message);
      await jest.advanceTimersByTimeAsync(3 * 10_000 + 2 * 2_000);
      await expect(settled).resolves.toBe("guest_roster_export_status_timeout");
      expect(hung).toBe(3);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it("an answered ask leaves no timer behind", async () => {
    jest.useFakeTimers();
    try {
      await waitForGuestRosterExport({
        jobId: "job-1",
        getStatus: () => Promise.resolve({ status: "ready", signedUrl: "https://files.test/k.csv" }),
      });
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it("uses a real timer when no sleep is passed", async () => {
    jest.useFakeTimers();
    try {
      let call = 0;
      const promise = waitForGuestRosterExport({
        jobId: "job-1",
        getStatus: () => { call += 1; return Promise.resolve(call === 2 ? { status: "ready", signedUrl: "https://files.test/g.csv" } : { status: "queued" }); },
      });
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
      expect(call).toBe(1);
      jest.advanceTimersByTime(1_999);
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
      expect(call).toBe(1);
      jest.advanceTimersByTime(1);
      await expect(promise).resolves.toMatchObject({ kind: "ready" });
    } finally {
      jest.useRealTimers();
    }
  });
});
