// MINGLA-INVARIANT: I-4764-OAUTH-RETURN | issue #4764 | The sign-in screen takes the OAuth return reason from sessionStorage once per page load, removes it, and accepts only "cancelled" or "failed".
/**
 * #4764 Phase 1 (F6) — public/auth/callback.html writes why a web Google/Apple
 * sign-in came back to sessionStorage; `takeOAuthReturn` is the one reader.
 *
 * fails-on-revert: accept any value (a page that can write storage chooses the
 * words), leave the key behind (the note shows again on the next load), read
 * it twice in one load (a remount loses the note), or throw without storage.
 */
import { afterEach, beforeEach, describe, expect, test } from "@jest/globals";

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
  resetOAuthReturnForTests();
  storage = new FakeStorage();
  globalWithWindow.window = { sessionStorage: storage };
});
afterEach(() => {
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

  test("one answer per page load: a remount sees the same value without reading again", () => {
    storage.setItem(OAUTH_RETURN_KEY, "cancelled");
    expect(takeOAuthReturn()).toBe("cancelled");
    expect(takeOAuthReturn()).toBe("cancelled");
    expect(storage.reads).toBe(1);
  });

  test("a value written after the first read waits for the next page load", () => {
    expect(takeOAuthReturn()).toBeNull();
    storage.setItem(OAUTH_RETURN_KEY, "failed");
    expect(takeOAuthReturn()).toBeNull();
    resetOAuthReturnForTests();
    expect(takeOAuthReturn()).toBe("failed");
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
