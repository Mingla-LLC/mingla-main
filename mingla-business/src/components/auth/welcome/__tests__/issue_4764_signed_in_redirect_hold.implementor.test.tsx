// MINGLA-INVARIANT: I-4764-REDIRECT-HOLD | issue #4764 | The signed-in redirect waits while the sign-in screen holds it, and a hold is let go once: one task after the browser reports the history move, or after REWIND_SETTLE_FALLBACK_MS.
/**
 * #4764 F13 (PR review) — signedInRedirectHold: the one owner of "rewind the
 * sign-in steps, then redirect". The screen-level proof is in
 * issue_4764_welcome_screen_web (H-1 to H-6).
 *
 * fails-on-revert: release on the popstate itself (before the router took
 * it), never fall back, count a double release twice, or leave the readiness
 * hook stale.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

import {
  REWIND_SETTLE_FALLBACK_MS,
  holdSignedInRedirect,
  releaseAfterHistoryMove,
  resetSignedInRedirectHoldForTests,
  useSignedInRedirectReady,
} from "../signedInRedirectHold";

type RenderTree = { unmount: () => void };
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => RenderTree;
  act: (callback: () => void) => void;
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A window with popstate listeners only. */
const fakeWindow = () => {
  const listeners = new Set<() => void>();
  return {
    listeners,
    addEventListener: (type: string, listener: () => void) => {
      if (type === "popstate") listeners.add(listener);
    },
    removeEventListener: (type: string, listener: () => void) => {
      if (type === "popstate") listeners.delete(listener);
    },
    popstate: () => {
      for (const listener of [...listeners]) listener();
    },
  };
};

const g = globalThis as { window?: unknown };

beforeEach(() => {
  jest.useFakeTimers();
  resetSignedInRedirectHoldForTests();
});
afterEach(() => {
  jest.useRealTimers();
  delete g.window;
});

describe("#4764 signedInRedirectHold", () => {
  test("readiness follows holds, and a release counts once", () => {
    const seen: boolean[] = [];
    function Probe() {
      seen.push(useSignedInRedirectReady());
      return null;
    }
    let tree: RenderTree | null = null;
    TestRenderer.act(() => {
      tree = TestRenderer.create(<Probe />);
    });
    expect(seen.at(-1)).toBe(true);
    let first!: () => void;
    let second!: () => void;
    TestRenderer.act(() => {
      first = holdSignedInRedirect();
      second = holdSignedInRedirect();
    });
    expect(seen.at(-1)).toBe(false);
    TestRenderer.act(() => {
      first();
      first();
    });
    expect(seen.at(-1)).toBe(false);
    TestRenderer.act(() => second());
    expect(seen.at(-1)).toBe(true);
    TestRenderer.act(() => tree?.unmount());
  });

  test("released one task after the popstate, not during it, and the listener goes", () => {
    const win = fakeWindow();
    g.window = win;
    const release = jest.fn();
    releaseAfterHistoryMove(release);
    expect(win.listeners.size).toBe(1);
    win.popstate();
    expect(release).not.toHaveBeenCalled();
    expect(win.listeners.size).toBe(0);
    jest.advanceTimersByTime(0);
    expect(release).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(REWIND_SETTLE_FALLBACK_MS * 2);
    expect(release).toHaveBeenCalledTimes(1);
  });

  test("no popstate: released after the fallback, and a late popstate does nothing", () => {
    const win = fakeWindow();
    g.window = win;
    const release = jest.fn();
    releaseAfterHistoryMove(release);
    jest.advanceTimersByTime(REWIND_SETTLE_FALLBACK_MS - 1);
    expect(release).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    // The fallback landed; the release is the task after it.
    expect(win.listeners.size).toBe(0);
    jest.runOnlyPendingTimers();
    expect(release).toHaveBeenCalledTimes(1);
    win.popstate();
    jest.runOnlyPendingTimers();
    expect(release).toHaveBeenCalledTimes(1);
  });

  test("no browser: released at once", () => {
    const release = jest.fn();
    releaseAfterHistoryMove(release);
    expect(release).toHaveBeenCalledTimes(1);
  });
});
