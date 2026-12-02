// Issue #4711 — venue claims waiting for review: the menu badge, the Brands
// "Venue claims" tab and the Dashboard's to-do. Pure module: no React, no
// Supabase (the node tests load it directly).

export const VENUE_CLAIMS_CHANGED = "mingla:venue-claims-changed";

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
