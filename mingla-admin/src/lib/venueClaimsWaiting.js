// Issue #4711 — venue claims waiting for review: the menu badge, the Brands
// "Venue claims" tab and the Dashboard's to-do. Pure module: no React, no
// Supabase (the node tests load it directly).

export const VENUE_CLAIMS_CHANGED = "mingla:venue-claims-changed";

// #4711 rework (P2): ONE count for every surface. Whichever copy of the hook
// reads the server first publishes the answer here, and every copy (menu
// badge, Brands tab, Dashboard) shows it, so they never disagree.
export const VENUE_CLAIMS_COUNT_EVENT = "mingla:venue-claims-count";

let latest = null;

/** The last count any surface read from the server, or null before the first read. */
export function latestVenueClaimsCount() {
  return latest;
}

/** Store a count read from the server and tell every surface. */
export function publishVenueClaimsCount(count) {
  const n = Number(count);
  if (!Number.isFinite(n) || n < 0) return;
  const value = Math.floor(n);
  if (value === latest) return;
  latest = value;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(VENUE_CLAIMS_COUNT_EVENT, { detail: value }));
}

/** The queue calls this after a review so every count refreshes now. */
export function announceVenueClaimsChange() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(VENUE_CLAIMS_CHANGED));
}

/**
 * The count as a state: loading, error or ready. A failed read is an error,
 * never 0; a person who may not open the queue reads ready with 0.
 */
export function venueClaimsWaitingState({ enabled = true, data = null, error = null } = {}) {
  if (!enabled) return { status: "ready", count: 0, error: null };
  if (data == null) return error ? { status: "error", count: null, error } : { status: "loading", count: null, error: null };
  const n = Number(data);
  return Number.isFinite(n) && n >= 0
    ? { status: "ready", count: Math.floor(n), error: null }
    : { status: "error", count: null, error: new Error("The venue claim count was not a number.") };
}

/** "1 venue claim waiting" / "3 venue claims waiting". */
export function venueClaimsWaitingTitle(n) {
  return `${n} ${n === 1 ? "venue claim" : "venue claims"} waiting`;
}
