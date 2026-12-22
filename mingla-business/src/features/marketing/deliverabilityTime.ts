/**
 * #4962 / #4972 — times and counts the deliverability words share ("about", "over the next day or so").
 * Split by screen from deliverabilityCopy (which re-exports it) so each screen loads only its
 * own words.
 */

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
/** Past this the honest phrase is "over the next day or so", not a clock. */
export const MAX_CLOCK_HOURS = 18;

export function parseIso(value: string | null | undefined): number | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/** "about 40 minutes", "about 3 hours", "about 3 days", "over the next day or so" (no estimate). */
export function formatPacedDuration(etaIso: string | null, nowMs: number): string {
  const eta = parseIso(etaIso);
  if (eta === null) return "over the next day or so";
  const diff = Math.max(0, eta - nowMs);
  if (diff < HOUR_MS) {
    const minutes = Math.max(5, Math.round(diff / MINUTE_MS / 5) * 5);
    return `about ${minutes} minutes`;
  }
  const hours = Math.max(1, Math.round(diff / HOUR_MS));
  if (hours > MAX_CLOCK_HOURS) {
    const days = Math.max(1, Math.round(diff / DAY_MS));
    return days === 1 ? "about a day" : `about ${days} days`;
  }
  return `about ${hours} ${hours === 1 ? "hour" : "hours"}`;
}

/** "4:10 PM" today, "Dec 20, 4:10 PM" another day. Null when there is no estimate. */
export function formatEtaClock(etaIso: string | null, nowMs: number): string | null {
  const eta = parseIso(etaIso);
  if (eta === null) return null;
  const when = new Date(eta);
  const time = when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const sameDay = when.toDateString() === new Date(nowMs).toDateString();
  if (sameDay) return time;
  const day = when.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${day}, ${time}`;
}

/**
 * When a paced send should finish: "4:10 PM" if that is today, otherwise the day only
 * ("Mon, Dec 22"): a finish days away is held to a daily allowance, so a clock time would
 * promise more than the estimate knows. Null when there is no estimate.
 */
export function formatEtaFinish(etaIso: string | null, nowMs: number): string | null {
  const eta = parseIso(etaIso);
  if (eta === null) return null;
  const when = new Date(eta);
  if (when.toDateString() === new Date(nowMs).toDateString()) {
    return when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  return when.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

export const formatCount = (value: number): string => value.toLocaleString();
