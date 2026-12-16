// MINGLA-INVARIANT: I-4764-OTA-RESTART-WAITS-FOR-FOREGROUND | issue #4764 | A critical-update restart happens only after the app has been in front, uninterrupted, for FOREGROUND_SETTLE_MS; if it never settles, no attempt is recorded, nothing restarts and the person is let in.
/**
 * #4764 — 15 Dec 2026, store Host on a Samsung A72: the person answered the
 * Android notification-permission dialog, the app returned to the front, the
 * foreground check found critical update 11 and restarted about 0.5 s later.
 * The new code ran (its logs printed) but nothing was ever drawn and no
 * analytics left the phone: a white screen until the app was reopened.
 * FAILS-ON-REVERT: drop the waitForForegroundSettled step from
 * installAndReload, or make createForegroundSettleWaiter resolve at once.
 */
import {
  CRITICAL_UPDATE_MAX_ATTEMPTS,
  FOREGROUND_SETTLE_MS,
  OtaGateCoordinator,
  createForegroundSettleWaiter,
  type AppStateLike,
  type OtaGateDependencies,
} from "../otaUpdatePolicy";

type FakeAppState = AppStateLike & {
  set: (state: string) => void;
  listeners: number;
};

function fakeAppState(initial: string): FakeAppState {
  const listeners = new Set<(state: string) => void>();
  const fake: FakeAppState = {
    currentState: initial,
    addEventListener: (_type, listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    set: (state: string) => {
      fake.currentState = state;
      for (const listener of [...listeners]) listener(state);
    },
    get listeners() {
      return listeners.size;
    },
  };
  return fake;
}

describe("#4764 createForegroundSettleWaiter", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("answers true only after the app has been in front for the settle time", async () => {
    const appState = fakeAppState("active");
    let answer: boolean | null = null;
    void createForegroundSettleWaiter(appState)(20_000).then((value) => {
      answer = value;
    });
    await jest.advanceTimersByTimeAsync(FOREGROUND_SETTLE_MS - 1);
    expect(answer).toBeNull();
    await jest.advanceTimersByTimeAsync(1);
    expect(answer).toBe(true);
    expect(appState.listeners).toBe(0);
  });

  it("leaving the front (a system dialog) restarts the count", async () => {
    const appState = fakeAppState("background");
    let answer: boolean | null = null;
    void createForegroundSettleWaiter(appState)(20_000).then((value) => {
      answer = value;
    });
    await jest.advanceTimersByTimeAsync(5_000);
    expect(answer).toBeNull();
    appState.set("active");
    await jest.advanceTimersByTimeAsync(FOREGROUND_SETTLE_MS - 500);
    appState.set("background"); // permission dialog over the app
    await jest.advanceTimersByTimeAsync(2_000);
    expect(answer).toBeNull();
    appState.set("active"); // dialog answered
    await jest.advanceTimersByTimeAsync(FOREGROUND_SETTLE_MS - 1);
    expect(answer).toBeNull();
    await jest.advanceTimersByTimeAsync(1);
    expect(answer).toBe(true);
  });

  it("answers false when the app never settles in front, and stops listening", async () => {
    const appState = fakeAppState("background");
    let answer: boolean | null = null;
    void createForegroundSettleWaiter(appState)(10_000).then((value) => {
      answer = value;
    });
    await jest.advanceTimersByTimeAsync(10_000);
    expect(answer).toBe(false);
    expect(appState.listeners).toBe(0);
  });

  it("an AppState that throws never holds anyone (fails open)", async () => {
    const broken: AppStateLike = {
      currentState: "active",
      addEventListener: () => {
        throw new Error("no AppState");
      },
    };
    await expect(createForegroundSettleWaiter(broken)(10_000)).resolves.toBe(true);
  });
});

type Run = { events: string[]; saved: string[]; reloaded: number; order: string[] };

function coordinator(waitForForegroundSettled?: OtaGateDependencies["waitForForegroundSettled"]): {
  gate: OtaGateCoordinator;
  run: Run;
} {
  const run: Run = { events: [], saved: [], reloaded: 0, order: [] };
  const deps: OtaGateDependencies = {
    platform: "android",
    updates: {
      isEnabled: true,
      runtimeVersion: "1.3.1",
      runningUpdateId: "running-10",
      runningCriticalIndex: 10,
      isEmergencyLaunch: false,
      checkForUpdate: async () => ({
        isAvailable: true,
        isRollBackToEmbedded: false,
        updateId: "update-11",
        criticalIndex: 11,
        reason: null,
      }),
      fetchUpdate: async () => ({ isNew: true, updateId: "update-11" }),
      reload: async () => {
        run.reloaded += 1;
        run.order.push("reload");
      },
    },
    fetchPolicy: async () => {
      throw new Error("offline policy means enforce");
    },
    loadAttemptRecord: async () => null,
    saveAttemptRecord: async (value) => {
      run.saved.push(value);
      run.order.push("save");
    },
    clearAttemptRecord: async () => undefined,
    report: (event) => run.events.push(event),
    waitForForegroundSettled:
      waitForForegroundSettled === undefined
        ? undefined
        : async (timeoutMs) => {
            run.order.push("settle");
            return waitForForegroundSettled(timeoutMs);
          },
    policyTimeoutMs: 50,
    checkTimeoutMs: 50,
    downloadTimeoutMs: 50,
    recordTimeoutMs: 50,
    reloadGraceMs: 5,
    foregroundSettleTimeoutMs: 50,
  };
  return { gate: new OtaGateCoordinator(deps), run };
}

describe("#4764 critical restart waits for the app to settle in front", () => {
  it("settled: the restart happens only after the settle check, then as before", async () => {
    const { gate, run } = coordinator(async () => true);
    await gate.check();
    expect(run.order).toEqual(["settle", "save", "reload"]);
    expect(run.events).toContain("critical_update_reloading");
  });

  it("never settled: no attempt recorded, no restart, the person is let in", async () => {
    const { gate, run } = coordinator(async () => false);
    const snapshot = await gate.check();
    expect(snapshot.phase).toBe("open");
    expect(run.reloaded).toBe(0);
    expect(run.saved).toEqual([]);
    expect(run.events).toContain("critical_update_deferred_not_foreground");
    expect(run.events).not.toContain("critical_update_reloading");
  });

  it("a deferral does not use up an attempt: the next foreground restarts", async () => {
    let settled = false;
    const { gate, run } = coordinator(async () => settled);
    for (let i = 0; i < CRITICAL_UPDATE_MAX_ATTEMPTS + 1; i += 1) await gate.check();
    expect(run.saved).toEqual([]);
    settled = true;
    await gate.check();
    expect(run.reloaded).toBe(1);
  });

  it("a waiter that hangs is bounded and lets the person in", async () => {
    const { gate, run } = coordinator(() => new Promise<boolean>(() => undefined));
    const snapshot = await gate.check();
    expect(snapshot.phase).toBe("open");
    expect(run.reloaded).toBe(0);
  });

  it("the runtime wires the waiter to React Native's AppState", () => {
    const fs = jest.requireActual<typeof import("fs")>("fs");
    const path = jest.requireActual<typeof import("path")>("path");
    const src = fs.readFileSync(path.join(__dirname, "..", "otaUpdateRuntime.ts"), "utf8");
    expect(src).toMatch(/waitForForegroundSettled: createForegroundSettleWaiter\(AppState\)/);
  });
});
