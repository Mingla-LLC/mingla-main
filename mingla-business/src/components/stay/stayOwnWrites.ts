/**
 * #4718 — the versions this device's own Room / Place editor writes produced.
 *
 * A save is several server writes, and react-query keeps running it after
 * the editor unmounts (a resize moves the editor between the page and a
 * sheet, which remounts it). Writes that land after the remount reach the
 * cache but not the new editor, so without this log the new editor would
 * judge the host's own draft "stale", or send a version its own save already
 * moved past and refuse the host's work as someone else's change.
 *
 * Each landed write records the link it made (the version it expected, the
 * version it produced). A run of versions is the host's own only when every
 * link in it is here; a version made anywhere else breaks the run, so another
 * device's change is still caught. Kept in memory for this launch and dropped
 * when sign-out wipes the drafts.
 */
import type { StayOfferingRecord } from "../../types/stayInventory";
import { stayDraftWipeCount } from "../../utils/stayOfferingDraftStorageKey";

type Listener = (record: StayOfferingRecord) => void;

// offering id -> produced version -> the version that write expected
const links = new Map<string, Map<number, number>>();
const latest = new Map<string, StayOfferingRecord>();
const listeners = new Set<Listener>();
let wipesSeen = stayDraftWipeCount();

function forgetAfterSignOut(): void {
  const wipes = stayDraftWipeCount();
  if (wipes === wipesSeen) return;
  wipesSeen = wipes;
  links.clear();
  latest.clear();
}

/** A write the host's own editor made landed: `record` came from `expectedVersion`. */
export function noteStayOwnWrite(
  record: StayOfferingRecord,
  expectedVersion: number,
): void {
  forgetAfterSignOut();
  let produced = links.get(record.id);
  if (!produced) {
    produced = new Map();
    links.set(record.id, produced);
  }
  produced.set(record.version, expectedVersion);
  const known = latest.get(record.id);
  if (!known || known.version < record.version) latest.set(record.id, record);
  for (const listener of listeners) listener(record);
}

/**
 * Whether `to` is `from` or was reached from it only through this device's
 * own writes. Unknown versions (null) are never a run.
 */
export function stayOwnRunReaches(
  offeringId: string,
  from: number | null,
  to: number | null,
): boolean {
  if (from === null || to === null) return false;
  if (from === to) return true;
  forgetAfterSignOut();
  const produced = links.get(offeringId);
  if (!produced) return false;
  let version = to;
  // Each step goes strictly back; the bound stops a malformed loop.
  for (let steps = 0; steps < 1000; steps += 1) {
    const expected = produced.get(version);
    if (expected === undefined || expected >= version) return false;
    if (expected === from) return true;
    version = expected;
  }
  return false;
}

/** The newest record this device's own writes produced for the offering. */
export function latestStayOwnRecord(offeringId: string): StayOfferingRecord | null {
  forgetAfterSignOut();
  return latest.get(offeringId) ?? null;
}

export function subscribeStayOwnWrites(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
