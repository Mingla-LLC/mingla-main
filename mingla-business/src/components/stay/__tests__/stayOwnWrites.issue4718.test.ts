/**
 * #4718 — the log of versions this device's own editor writes produced, which
 * lets a remounted editor keep the host's draft and version while an earlier
 * instance's save is still landing, and never treats another device's version
 * as the host's own.
 */
import type { StayOfferingRecord } from "../../../types/stayInventory";
import { noteStayDraftWipe } from "../../../utils/stayOfferingDraftStorageKey";
import {
  latestStayOwnRecord,
  noteStayOwnWrite,
  stayOwnRunReaches,
  subscribeStayOwnWrites,
} from "../stayOwnWrites";

const record = (version: number, id = "off-1"): StayOfferingRecord =>
  ({ id, version }) as StayOfferingRecord;

beforeEach(() => {
  noteStayDraftWipe();
});

describe("#4718 own-writes log", () => {
  it("follows a run of the host's own writes, and only that run", () => {
    noteStayOwnWrite(record(6), 5);
    noteStayOwnWrite(record(7), 6);
    expect(stayOwnRunReaches("off-1", 5, 7)).toBe(true);
    expect(stayOwnRunReaches("off-1", 6, 7)).toBe(true);
    expect(stayOwnRunReaches("off-1", 7, 7)).toBe(true);
    // Another device made v8 on top of v7: not the host's own.
    expect(stayOwnRunReaches("off-1", 7, 8)).toBe(false);
    expect(stayOwnRunReaches("off-1", 4, 7)).toBe(false);
    // Backwards, unknown versions and other rooms never count.
    expect(stayOwnRunReaches("off-1", 7, 5)).toBe(false);
    expect(stayOwnRunReaches("off-1", null, 7)).toBe(false);
    expect(stayOwnRunReaches("off-1", 5, null)).toBe(false);
    expect(stayOwnRunReaches("off-2", 5, 7)).toBe(false);
  });

  it("a gap made elsewhere breaks the run even when later writes are the host's", () => {
    noteStayOwnWrite(record(6), 5);
    // v7 came from another device; the host's next write expected 7.
    noteStayOwnWrite(record(8), 7);
    expect(stayOwnRunReaches("off-1", 5, 8)).toBe(false);
    expect(stayOwnRunReaches("off-1", 7, 8)).toBe(true);
  });

  it("keeps the newest record per room and tells listeners about every write", () => {
    const heard: number[] = [];
    const stop = subscribeStayOwnWrites((landed) => heard.push(landed.version));
    noteStayOwnWrite(record(7), 6);
    noteStayOwnWrite(record(6), 5);
    stop();
    noteStayOwnWrite(record(8), 7);
    expect(heard).toEqual([7, 6]);
    expect(latestStayOwnRecord("off-1")?.version).toBe(8);
    expect(latestStayOwnRecord("off-2")).toBeNull();
  });

  it("forgets everything when sign-out wipes the drafts", () => {
    noteStayOwnWrite(record(6), 5);
    noteStayDraftWipe();
    expect(stayOwnRunReaches("off-1", 5, 6)).toBe(false);
    expect(latestStayOwnRecord("off-1")).toBeNull();
  });
});
