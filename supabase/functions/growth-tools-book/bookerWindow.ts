// #4238 wave 2 — the booker-local window. A scheduler profile may say
// availability.booker_window = {start_minute, end_minute}: a slot is offered
// (and a booking accepted) only when it starts at or after start_minute and
// ends at or before end_minute on the same day in the BOOKER's own time zone.
// Absent (or invalid) = no booker window, exactly as before. Pure.

export interface BookerWindow {
  startMinute: number;
  endMinute: number;
}

/** availability.booker_window → a window, or null when absent or malformed. */
export function parseBookerWindow(raw: unknown): BookerWindow | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const w = raw as Record<string, unknown>;
  const s = w.start_minute;
  const e = w.end_minute;
  if (
    typeof s !== "number" || typeof e !== "number" || !Number.isInteger(s) ||
    !Number.isInteger(e) || s < 0 || e > 1440 || s >= e
  ) return null;
  return { startMinute: s, endMinute: e };
}

/** Minutes after local midnight of `ms` in `tz` (0–1439). */
export function localMinute(ms: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return (h % 24) * 60 + m;
}

/**
 * True when [start, start + duration) sits inside the window in `tz`. A slot
 * that crosses the booker's midnight is outside (its end would pass 24:00).
 */
export function insideBookerWindow(
  startMs: number,
  durationMinutes: number,
  window: BookerWindow | null | undefined,
  tz: string,
): boolean {
  if (!window) return true;
  const start = localMinute(startMs, tz);
  return start >= window.startMinute &&
    start + durationMinutes <= window.endMinute;
}

/** The last instant a booking may start: the slot list's own horizon. */
export function withinLookahead(
  startMs: number,
  nowMs: number,
  lookaheadDays: number,
): boolean {
  return startMs <= nowMs + (lookaheadDays + 1) * 24 * 60 * 60 * 1000;
}
