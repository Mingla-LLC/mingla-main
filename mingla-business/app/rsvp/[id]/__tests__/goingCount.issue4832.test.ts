/**
 * #4832 — the RSVP dashboard's going count.
 *
 * The store Host app showed "No one's responded yet · 0 going" for an RSVP
 * with 2 going guests, for 13+ minutes and across a cold start. These tests
 * pin the three parts of the fix:
 *   1. what the card and Guests tile say while the count is loading, failed,
 *      or known (the pure helper the screen renders);
 *   2. the screen reads this event's own count and re-reads it and the list
 *      on focus and when the app returns to the foreground;
 *   3. that wiring, and keeping it out of the Host web boot payload (source
 *      check — the screen's dependency graph does not mount under the default
 *      node jest config, like the sibling index.test.tsx).
 *
 * Fails on revert: restore the old `?? 0` count or the inline
 * `goingCount === 0` copy and the loading / failed cases read
 * "No one's responded yet"; drop the count read or the focus / foreground
 * refresh and the wiring checks fail.
 */
import { describe, expect, test } from "@jest/globals";
import { readFileSync } from "fs";
import { join } from "path";

import { rsvpDashboardGoing } from "../../../../src/utils/rsvpDashboardGoing";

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

describe("#4832 — the RSVP dashboard is wired to the fresh count", () => {
  const source = readFileSync(join(__dirname, "..", "index.tsx"), "utf8");
  test("reads this event's own count", () => {
    expect(source).toContain(
      'import { useRsvpGoingCount } from "../../../src/services/rsvpGoingCount";',
    );
    expect(source).toContain("useRsvpGoingCount(countEventId)");
    expect(source).toContain("detailCount: detailGoingCount");
  });

  test("re-reads the count and the list on refocus (not the mount) and on return to the foreground", () => {
    expect(source).toContain("refetchCount()");
    expect(source).toContain("refetchList()");
    expect(source).toMatch(
      /useFocusEffect\(\s*useCallback\(\(\) => \{\s*if \(seenFirstFocus\.current\) refreshGoing\.current\(\);/,
    );
    expect(source).toMatch(
      /AppState\.addEventListener\("change", \(next\) => \{\s*if \(next === "active"\) refreshGoing\.current\(\);/,
    );
  });

  test("does not import useScreenLifecycle (a second importer hoists it into the web boot payload, #3493)", () => {
    expect(source).not.toContain("components/programs/useScreenLifecycle");
  });

  test("the count read stays out of the shared event service (Host web boot payload, #3493)", () => {
    const service = readFileSync(
      join(__dirname, "..", "..", "..", "..", "src", "services", "businessEvents.ts"),
      "utf8",
    );
    expect(service).not.toContain("rsvpGoingCount\"");
    expect(service).not.toContain("fetchRsvpGoingCount");
  });

  test("renders the helper's copy, not an inline goingCount === 0 check", () => {
    expect(source).toContain("rsvpDashboardGoing({");
    expect(source).not.toMatch(/goingCount === 0/);
    expect(source).not.toMatch(/rsvpGoingCount \?\? 0/);
  });
});
