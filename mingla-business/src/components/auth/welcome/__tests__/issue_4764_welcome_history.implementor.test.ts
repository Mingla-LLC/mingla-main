// MINGLA-INVARIANT: I-4764-WELCOME-HISTORY | issue #4764 | Sign-in steps live in history state under one key on top of the router's own state, never in the URL (no third pushState/replaceState argument) and never with the email address.
/**
 * #4764 Phase 1 (F13) — browser Back steps through sign-in. The router's own
 * entry state (its `id`) must survive, the URL must not change (so `?next=`
 * stays), and the address typed must never reach history.
 *
 * fails-on-revert: push `{ step }` alone (router id lost, expo-router resets
 * its stack), pass a `?step=` URL, strip other keys on load, or restamp when
 * the step is already there.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

import {
  WELCOME_STEP_KEY,
  clearWelcomeStepOnLoad,
  popWelcomeStep,
  pushWelcomeStep,
  restampWelcomeStep,
  stepFromHistoryState,
} from "../welcomeHistory";

type Call = unknown[];

const makeHistory = (initial: unknown) => {
  const fake = {
    state: initial as unknown,
    pushCalls: [] as Call[],
    replaceCalls: [] as Call[],
    backCalls: 0,
    pushState: jest.fn((...args: Call) => {
      fake.pushCalls.push(args);
      fake.state = args[0];
    }),
    replaceState: jest.fn((...args: Call) => {
      fake.replaceCalls.push(args);
      fake.state = args[0];
    }),
    back: jest.fn(() => {
      fake.backCalls += 1;
    }),
  };
  return fake;
};

const globalWithWindow = globalThis as unknown as { window?: unknown };
let history: ReturnType<typeof makeHistory>;

const install = (initial: unknown) => {
  history = makeHistory(initial);
  globalWithWindow.window = { history };
};

const neverMentionsAnAddress = () => {
  for (const call of [...history.pushCalls, ...history.replaceCalls]) {
    expect(JSON.stringify(call)).not.toContain("@");
  }
};

beforeEach(() => install({ id: "router-entry-1", __EXPO_ROUTER_key: "k1" }));
afterEach(() => {
  neverMentionsAnAddress();
  delete globalWithWindow.window;
});

describe("#4764 F13 stepFromHistoryState", () => {
  test.each([
    [{ [WELCOME_STEP_KEY]: "email" }, "email"],
    [{ [WELCOME_STEP_KEY]: "code", id: "x" }, "code"],
    [{ [WELCOME_STEP_KEY]: "choices" }, "choices"],
    [{ [WELCOME_STEP_KEY]: "admin" }, "choices"],
    [{ step: "code" }, "choices"],
    [{ id: "x" }, "choices"],
    [null, "choices"],
    [undefined, "choices"],
    ["code", "choices"],
    [42, "choices"],
  ] as [unknown, string][])("%p -> %s", (state, step) => {
    expect(stepFromHistoryState(state)).toBe(step);
  });
});

describe("#4764 F13 pushWelcomeStep", () => {
  test("keeps the router's keys, adds only the step, never a URL", () => {
    pushWelcomeStep("email");
    expect(history.pushCalls).toHaveLength(1);
    expect(history.pushCalls[0]).toHaveLength(2);
    expect(history.pushCalls[0]).toEqual([
      { id: "router-entry-1", __EXPO_ROUTER_key: "k1", [WELCOME_STEP_KEY]: "email" },
      "",
    ]);
  });

  test("email then code: each entry keeps the router id", () => {
    pushWelcomeStep("email");
    pushWelcomeStep("code");
    expect(history.pushCalls.map((call) => call.length)).toEqual([2, 2]);
    expect(history.state).toEqual({ id: "router-entry-1", __EXPO_ROUTER_key: "k1", [WELCOME_STEP_KEY]: "code" });
  });

  test("a null state is fine", () => {
    install(null);
    pushWelcomeStep("email");
    expect(history.pushCalls[0]).toEqual([{ [WELCOME_STEP_KEY]: "email" }, ""]);
  });

  test("does not mutate the previous state object", () => {
    const before = { id: "router-entry-1" };
    install(before);
    pushWelcomeStep("code");
    expect(before).toEqual({ id: "router-entry-1" });
  });
});

describe("#4764 F13 restampWelcomeStep", () => {
  test("puts the step back after the router rewrote the entry to { id }", () => {
    install({ id: "router-entry-2" });
    restampWelcomeStep("code");
    expect(history.replaceCalls).toHaveLength(1);
    expect(history.replaceCalls[0]).toHaveLength(2);
    expect(history.replaceCalls[0]).toEqual([{ id: "router-entry-2", [WELCOME_STEP_KEY]: "code" }, ""]);
    expect(history.pushCalls).toHaveLength(0);
  });

  test("does nothing when the entry already carries that step", () => {
    install({ id: "router-entry-2", [WELCOME_STEP_KEY]: "email" });
    restampWelcomeStep("email");
    expect(history.replaceCalls).toHaveLength(0);
  });

  test("replaces a different step", () => {
    install({ id: "router-entry-2", [WELCOME_STEP_KEY]: "email" });
    restampWelcomeStep("code");
    expect(history.replaceCalls[0]).toEqual([{ id: "router-entry-2", [WELCOME_STEP_KEY]: "code" }, ""]);
  });

  test("never stamps the first step", () => {
    install({ id: "router-entry-2" });
    restampWelcomeStep("choices");
    expect(history.replaceCalls).toHaveLength(0);
    install({ id: "router-entry-2", [WELCOME_STEP_KEY]: "email" });
    restampWelcomeStep("choices");
    expect(history.replaceCalls).toHaveLength(0);
  });
});

describe("#4764 F13 clearWelcomeStepOnLoad", () => {
  test("strips only our key, with replaceState and no URL", () => {
    install({ id: "router-entry-3", other: 1, [WELCOME_STEP_KEY]: "code" });
    clearWelcomeStepOnLoad();
    expect(history.replaceCalls).toHaveLength(1);
    expect(history.replaceCalls[0]).toHaveLength(2);
    expect(history.replaceCalls[0]).toEqual([{ id: "router-entry-3", other: 1 }, ""]);
    expect(history.pushCalls).toHaveLength(0);
  });

  test.each([[{ id: "router-entry-3" }], [null], [{ [WELCOME_STEP_KEY]: "choices", id: "x" }]])(
    "leaves an entry with no step alone (%p)",
    (state) => {
      install(state);
      clearWelcomeStepOnLoad();
      expect(history.replaceCalls).toHaveLength(0);
    },
  );
});

describe("#4764 F13 popWelcomeStep", () => {
  test("goes back one entry", () => {
    popWelcomeStep();
    expect(history.backCalls).toBe(1);
  });
});

describe("#4764 F13 no window (native)", () => {
  test("every function is a no-op", () => {
    delete globalWithWindow.window;
    expect(() => {
      pushWelcomeStep("email");
      restampWelcomeStep("code");
      clearWelcomeStepOnLoad();
      popWelcomeStep();
    }).not.toThrow();
    expect(history.pushCalls).toHaveLength(0);
    expect(history.replaceCalls).toHaveLength(0);
  });
});
