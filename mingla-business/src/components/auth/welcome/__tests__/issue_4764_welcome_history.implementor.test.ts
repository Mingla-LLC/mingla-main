// MINGLA-INVARIANT: I-4764-WELCOME-HISTORY | issue #4764 | Sign-in steps live in history state under one key on top of the router's own state, never in the URL (no third pushState/replaceState argument) and never with the email address.
/**
 * #4764 Phase 1 (F13) — browser Back steps through sign-in. The router's own
 * entry state (its `id`) must survive, the URL must not change (so `?next=`
 * stays), and the address typed must never reach history.
 *
 * fails-on-revert: push `{ step }` alone (router id lost, expo-router resets
 * its stack), pass a `?step=` URL, restamp when the step is already there, or
 * rewind by the wrong number of entries (a reload on a step, or a signed-in
 * redirect, must land on the first step's own entry: code 2, email 1, choices
 * none), report a step for a load that was not a reload, report it twice in
 * one page load, or write anything but the step to storage.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

import {
  WELCOME_STEP_KEY,
  WELCOME_STEP_STORAGE_KEY,
  popWelcomeStep,
  pushWelcomeStep,
  rememberWelcomeStep,
  resetReloadCheckForTests,
  restampWelcomeStep,
  rewindWelcomeSteps,
  stepFromHistoryState,
  takeReloadedWelcomeStep,
  welcomeStepDepth,
} from "../welcomeHistory";

type Call = unknown[];

const makeHistory = (initial: unknown) => {
  const fake = {
    state: initial as unknown,
    pushCalls: [] as Call[],
    replaceCalls: [] as Call[],
    backCalls: 0,
    goCalls: [] as number[],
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
    go: jest.fn((delta: number) => {
      fake.goCalls.push(delta);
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

describe("#4764 F13 welcomeStepDepth", () => {
  test.each([
    ["choices", 0],
    ["email", 1],
    ["code", 2],
  ] as ["choices" | "email" | "code", number][])("%s sits %i entries above the first step's own entry", (step, depth) => {
    expect(welcomeStepDepth(step)).toBe(depth);
  });
});

describe("#4764 F13 rewindWelcomeSteps", () => {
  test.each([
    ["code", -2],
    ["email", -1],
  ] as ["email" | "code", number][])("from %s goes back to the first step's entry (history.go(%i)), in one move", (step, delta) => {
    expect(rewindWelcomeSteps(step)).toBe(true);
    expect(history.goCalls).toEqual([delta]);
    expect(history.backCalls).toBe(0);
    expect(history.pushCalls).toHaveLength(0);
    expect(history.replaceCalls).toHaveLength(0);
  });

  test("from the first step does nothing and says so", () => {
    expect(rewindWelcomeSteps("choices")).toBe(false);
    expect(history.go).not.toHaveBeenCalled();
    expect(history.backCalls).toBe(0);
  });

});

class FakeStorage {
  readonly map = new Map<string, string>();
  writes: [string, string][] = [];
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.writes.push([key, value]);
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

describe("#4764 F13 reload: rememberWelcomeStep / takeReloadedWelcomeStep", () => {
  let storage: FakeStorage;
  let navigationType: string | null;
  let getEntries: jest.SpiedFunction<typeof performance.getEntriesByType>;

  beforeEach(() => {
    resetReloadCheckForTests();
    storage = new FakeStorage();
    navigationType = "reload";
    globalWithWindow.window = { history, sessionStorage: storage };
    getEntries = jest
      .spyOn(performance, "getEntriesByType")
      .mockImplementation(((kind: string) =>
        kind === "navigation" && navigationType !== null ? [{ type: navigationType }] : []) as never);
  });
  afterEach(() => {
    getEntries.mockRestore();
    resetReloadCheckForTests();
    // Only the step ever reaches storage, never an address.
    for (const [key, value] of storage.writes) {
      expect(key).toBe(WELCOME_STEP_STORAGE_KEY);
      expect(["email", "code"]).toContain(value);
    }
  });

  test("the key", () => {
    expect(WELCOME_STEP_STORAGE_KEY).toBe("mingla.biz.welcome.step");
  });

  test("remember: email and code are stored, choices removes the key", () => {
    rememberWelcomeStep("email");
    expect(storage.map.get(WELCOME_STEP_STORAGE_KEY)).toBe("email");
    rememberWelcomeStep("code");
    expect(storage.map.get(WELCOME_STEP_STORAGE_KEY)).toBe("code");
    rememberWelcomeStep("choices");
    expect(storage.map.has(WELCOME_STEP_STORAGE_KEY)).toBe(false);
  });

  test.each([
    ["code", -2],
    ["email", -1],
  ] as ["email" | "code", number][])("a reload on %s: the stored step, consumed; rewinding goes %i", (step, delta) => {
    rememberWelcomeStep(step);
    const taken = takeReloadedWelcomeStep();
    expect(taken).toBe(step);
    expect(storage.map.has(WELCOME_STEP_STORAGE_KEY)).toBe(false);
    expect(rewindWelcomeSteps(taken)).toBe(true);
    expect(history.goCalls).toEqual([delta]);
  });

  test.each([["navigate"], ["back_forward"], ["prerender"], [null]] as [string | null][])(
    "a %p load with a stored step: choices, and the key is cleared",
    (type) => {
      navigationType = type;
      rememberWelcomeStep("code");
      expect(takeReloadedWelcomeStep()).toBe("choices");
      expect(storage.map.has(WELCOME_STEP_STORAGE_KEY)).toBe(false);
    },
  );

  test("once per page load: a second mount sees choices even with a step stored again", () => {
    rememberWelcomeStep("code");
    expect(takeReloadedWelcomeStep()).toBe("code");
    rememberWelcomeStep("code");
    expect(takeReloadedWelcomeStep()).toBe("choices");
    resetReloadCheckForTests();
    expect(takeReloadedWelcomeStep()).toBe("code");
  });

  test.each([["choices"], ["admin"], [""]])("a stored %p reads as choices", (value) => {
    storage.map.set(WELCOME_STEP_STORAGE_KEY, value);
    expect(takeReloadedWelcomeStep()).toBe("choices");
    expect(storage.map.has(WELCOME_STEP_STORAGE_KEY)).toBe(false);
  });

  test("nothing stored on a reload: choices", () => {
    expect(takeReloadedWelcomeStep()).toBe("choices");
  });

  test("storage that throws, or no navigation timing: choices, no throw", () => {
    globalWithWindow.window = {
      history,
      get sessionStorage(): never {
        throw new Error("SecurityError");
      },
    };
    expect(() => rememberWelcomeStep("code")).not.toThrow();
    expect(takeReloadedWelcomeStep()).toBe("choices");
    resetReloadCheckForTests();
    globalWithWindow.window = { history, sessionStorage: storage };
    storage.map.set(WELCOME_STEP_STORAGE_KEY, "code");
    getEntries.mockImplementation(() => {
      throw new Error("no timing");
    });
    expect(takeReloadedWelcomeStep()).toBe("choices");
  });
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
      popWelcomeStep();
    }).not.toThrow();
    expect(rewindWelcomeSteps("code")).toBe(false);
    expect(history.go).not.toHaveBeenCalled();
    expect(() => rememberWelcomeStep("code")).not.toThrow();
    resetReloadCheckForTests();
    expect(takeReloadedWelcomeStep()).toBe("choices");
    resetReloadCheckForTests();
    expect(history.pushCalls).toHaveLength(0);
    expect(history.replaceCalls).toHaveLength(0);
  });
});
