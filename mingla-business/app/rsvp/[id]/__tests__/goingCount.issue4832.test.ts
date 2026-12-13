/**
 * #4832 — the RSVP dashboard's going count.
 *
 * The store Host app showed "No one's responded yet · 0 going" for an RSVP
 * with 2 going guests, for 13+ minutes and across a cold start. These tests
 * pin the three parts of the fix:
 *   1. what the card and Guests tile say while the count is loading, failed,
 *      or known (the pure helper the screen renders);
 *   2. the screen re-reads the detail and the list on focus and when the app
 *      returns to the foreground (the shared focus refresher it uses);
 *   3. the screen is wired to both (source check — the screen's dependency
 *      graph does not mount under the default node jest config, like the
 *      sibling index.test.tsx).
 *
 * Fails on revert: restore the old `?? 0` count or the inline
 * `goingCount === 0` copy and the loading / failed cases read
 * "No one's responded yet"; drop useRefreshOnFocus and the wiring checks fail.
 */
import { describe, expect, jest, test } from "@jest/globals";
import { readFileSync } from "fs";
import { join } from "path";

import { rsvpDashboardGoing } from "../../../../src/utils/rsvpHubMetrics";
import { createFocusRefresher } from "../../../../src/components/programs/screenLifecycle";

const ZERO_STATE = "No one's responded yet";
const base = { kind: "live" as const, capacity: null };

describe("#4832 — headcount card never says 'No one's responded yet' for an unknown count", () => {
  test("while the detail or list is loading: Loading…, not the zero state", () => {
    const out = rsvpDashboardGoing({ ...base, detailCount: null, listCount: null, loading: true });
    expect(out.title).toBe("Loading…");
    expect(out.title).not.toBe(ZERO_STATE);
    expect(out.sub).toBeNull();
    expect(out.tileSub).toBe("Loading…");
    expect(out.tileSub).not.toMatch(/0 going/);
  });

  test("when both reads failed: says it couldn't load, not the zero state", () => {
    const out = rsvpDashboardGoing({ ...base, detailCount: null, listCount: null, loading: false });
    expect(out.title).toBe("Couldn't load who's going");
    expect(out.title).not.toBe(ZERO_STATE);
    expect(out.sub).not.toBe("0 going");
    expect(out.tileSub).not.toMatch(/0 going/);
  });

  test("the detail count wins over a stale list row (the store-app case)", () => {
    const out = rsvpDashboardGoing({ ...base, detailCount: 2, listCount: 0, loading: false });
    expect(out.count).toBe(2);
    expect(out.title).toBe("2 going");
    expect(out.tileSub).toBe("2 going");
  });

  test("falls back to the list row when the detail count is unknown", () => {
    const out = rsvpDashboardGoing({ ...base, detailCount: null, listCount: 3, loading: true });
    expect(out.title).toBe("3 going");
  });

  test("a loaded 0 still shows the zero state; a past event shows its count", () => {
    expect(
      rsvpDashboardGoing({ ...base, detailCount: 0, listCount: null, loading: false }).title,
    ).toBe(ZERO_STATE);
    expect(
      rsvpDashboardGoing({ kind: "past", capacity: null, detailCount: 0, listCount: null, loading: false }).title,
    ).toBe("0 going");
  });
});

describe("#4832 — focus and foreground re-read the count", () => {
  test("refocusing the screen refetches (the first focus is the mount load)", () => {
    const refresh = jest.fn(() => undefined);
    const r = createFocusRefresher(refresh, "active");
    r.focus();
    expect(refresh).toHaveBeenCalledTimes(0);
    r.blur();
    r.focus();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  test("returning the app to the foreground while focused refetches", () => {
    const refresh = jest.fn(() => undefined);
    const r = createFocusRefresher(refresh, "active");
    r.focus();
    r.appState("background");
    r.appState("active");
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("#4832 — the RSVP dashboard is wired to the fresh count", () => {
  const source = readFileSync(join(__dirname, "..", "index.tsx"), "utf8");
  const hook = readFileSync(
    join(__dirname, "..", "..", "..", "..", "src", "hooks", "useManagedEventRoute.ts"),
    "utf8",
  );

  test("uses the shared focus / foreground refresher for the detail and the list", () => {
    expect(source).toContain("useRefreshOnFocus(");
    expect(source).toContain("refetchDetail()");
    expect(source).toContain("refetchList()");
    expect(hook).toContain("refetchDetail: businessEventQuery.refetch");
  });

  test("renders the helper's copy, not an inline goingCount === 0 check", () => {
    expect(source).toContain("rsvpDashboardGoing({");
    expect(source).not.toMatch(/goingCount === 0/);
    expect(source).not.toMatch(/rsvpGoingCount \?\? 0/);
  });
});
