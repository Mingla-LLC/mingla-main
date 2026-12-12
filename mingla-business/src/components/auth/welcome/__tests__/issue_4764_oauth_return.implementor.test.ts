// MINGLA-INVARIANT: I-4764-OAUTH-RETURN | issue #4764 | The sign-in screen takes the OAuth return reason from sessionStorage once per return (React's same-task double mount sees it too, a later mount does not), removes it, and accepts only "cancelled" or "failed".
/**
 * #4764 Phase 1 (F6) — public/auth/callback.html writes why a web Google/Apple
 * sign-in came back to sessionStorage; `takeOAuthReturn` is the one reader.
 *
 * fails-on-revert: accept any value (a page that can write storage chooses the
 * words), leave the key behind (the note shows again on the next load), lose
 * it for React's dev double mount (read twice in the same task), keep handing
 * it out after that task (sign out, or / <-> /auth, shows a stale note), cache
 * "nothing stored", or throw without storage.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

import {
  OAUTH_RETURN_KEY,
  OAUTH_RETURN_VALUES,
  parseOAuthReturn,
  resetOAuthReturnForTests,
  takeOAuthReturn,
} from "../oauthReturn";

class FakeStorage {
  readonly map = new Map<string, string>();
  reads = 0;
  getItem(key: string): string | null {
    this.reads += 1;
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

const globalWithWindow = globalThis as unknown as { window?: unknown };
let storage: FakeStorage;

beforeEach(() => {
  jest.useFakeTimers();
  resetOAuthReturnForTests();
  storage = new FakeStorage();
  globalWithWindow.window = { sessionStorage: storage };
});
afterEach(() => {
  jest.useRealTimers();
  delete globalWithWindow.window;
  resetOAuthReturnForTests();
});

describe("#4764 F6 parseOAuthReturn", () => {
  test("the fixed list and key", () => {
    expect([...OAUTH_RETURN_VALUES]).toEqual(["cancelled", "failed"]);
    expect(OAUTH_RETURN_KEY).toBe("mingla.biz.auth.return");
  });

  test.each([
    ["cancelled", "cancelled"],
    ["failed", "failed"],
    [["cancelled"], null],
    ["other", null],
    ["Cancelled", null],
    [" cancelled", null],
    ["", null],
    ["<script>", null],
    [undefined, null],
    [null, null],
    [1, null],
  ] as [unknown, string | null][])("%p -> %p", (value, expected) => {
    expect(parseOAuthReturn(value)).toBe(expected);
  });
});

describe("#4764 F6 takeOAuthReturn", () => {
  test.each([["cancelled"], ["failed"]])("reads %s and removes the key", (value) => {
    storage.setItem(OAUTH_RETURN_KEY, value);
    expect(takeOAuthReturn()).toBe(value);
    expect(storage.map.has(OAUTH_RETURN_KEY)).toBe(false);
  });

  test.each([["<script>"], ["other"], [""]])("an unknown value (%p) is ignored and still removed", (value) => {
    storage.setItem(OAUTH_RETURN_KEY, value);
    expect(takeOAuthReturn()).toBeNull();
    expect(storage.map.has(OAUTH_RETURN_KEY)).toBe(false);
  });

  test("nothing stored -> null", () => {
    expect(takeOAuthReturn()).toBeNull();
  });

  test("React's dev double mount (same task) sees the value twice, from one read", () => {
    storage.setItem(OAUTH_RETURN_KEY, "cancelled");
    expect(takeOAuthReturn()).toBe("cancelled");
    expect(takeOAuthReturn()).toBe("cancelled");
    expect(storage.reads).toBe(1);
  });

  test.each([["cancelled"], ["failed"]])("%s is handed out once: a mount after the task sees nothing", (value) => {
    storage.setItem(OAUTH_RETURN_KEY, value);
    expect(takeOAuthReturn()).toBe(value);
    jest.runOnlyPendingTimers();
    expect(takeOAuthReturn()).toBeNull();
    expect(takeOAuthReturn()).toBeNull();
    expect(storage.map.has(OAUTH_RETURN_KEY)).toBe(false);
  });

  test("the hand-out ends at the end of the task, not before", () => {
    storage.setItem(OAUTH_RETURN_KEY, "failed");
    expect(takeOAuthReturn()).toBe("failed");
    expect(jest.getTimerCount()).toBe(1);
    jest.advanceTimersByTime(0);
    expect(jest.getTimerCount()).toBe(0);
    expect(takeOAuthReturn()).toBeNull();
  });

  test("nothing stored is not remembered: a value written later is read", () => {
    expect(takeOAuthReturn()).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
    storage.setItem(OAUTH_RETURN_KEY, "failed");
    expect(takeOAuthReturn()).toBe("failed");
    expect(storage.reads).toBe(2);
  });

  test("an unknown value is not remembered either", () => {
    storage.setItem(OAUTH_RETURN_KEY, "other");
    expect(takeOAuthReturn()).toBeNull();
    storage.setItem(OAUTH_RETURN_KEY, "cancelled");
    expect(takeOAuthReturn()).toBe("cancelled");
  });

  test("no window (native) -> null, no throw", () => {
    delete globalWithWindow.window;
    expect(takeOAuthReturn()).toBeNull();
  });

  test("storage that throws (privacy mode) -> null, no throw", () => {
    globalWithWindow.window = {
      get sessionStorage(): never {
        throw new Error("SecurityError");
      },
    };
    expect(takeOAuthReturn()).toBeNull();
  });
});
