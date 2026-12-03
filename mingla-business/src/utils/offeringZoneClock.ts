/**
 * issue #3281 — an offering's times, read on its own clock.
 *
 * A Host surface shows when an offering starts in the offering's time zone,
 * and names it ("6:00 PM Lagos time"), never in the zone of the phone or
 * browser looking at it (a host in New York checking a Lagos experience saw
 * "12:00 PM"). Small on purpose: no zone list (see ./timezones), so any date
 * line can use it.
 *
 * Only all-numeric Intl fields are read: they are typed correctly on V8, JSC
 * and Hermes (see the Hermes notes in ./timezones). An unknown zone gives null
 * and the caller keeps its old, zone-less line.
 */

import { timezoneCityName } from "./timezoneCityName";

const formatters = new Map<string, Intl.DateTimeFormat | null>();

const wallFormatter = (tz: string): Intl.DateTimeFormat | null => {
  const cached = formatters.get(tz);
  if (cached !== undefined) return cached;
  let formatter: Intl.DateTimeFormat | null = null;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    formatter = null; // RangeError: the runtime does not know this zone
  }
  formatters.set(tz, formatter);
  return formatter;
};

/** Minutes the zone is ahead of UTC at an instant; null when unknown. */
export function zoneOffsetMinutes(ms: number, tz: string): number | null {
  if (!Number.isFinite(ms) || tz.trim().length === 0) return null;
  const formatter = wallFormatter(tz.trim());
  if (formatter === null) return null;
  const instant = Math.floor(ms / 60000) * 60000;
  try {
    const parts = formatter.formatToParts(new Date(instant));
    const field = (type: string): number => {
      const part = parts.find((p) => p.type === type);
      return part !== undefined && /^\d+$/.test(part.value) ? Number(part.value) : Number.NaN;
    };
    const asUtc = Date.UTC(
      field("year"),
      field("month") - 1,
      field("day"),
      field("hour") % 24,
      field("minute"),
    );
    if (!Number.isFinite(asUtc)) return null;
    const minutes = Math.round((asUtc - instant) / 60000);
    return Math.abs(minutes) <= 18 * 60 ? minutes + 0 : null;
  } catch {
    return null;
  }
}

/**
 * The zone's wall clock at an instant, as a Date whose UTC fields hold it
 * (format it with timeZone "UTC"). Null when the instant or zone is unknown.
 */
export function wallClockInZone(iso: string, tz: string): Date | null {
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) return null;
  const offset = zoneOffsetMinutes(ms, tz);
  return offset === null ? null : new Date(ms + offset * 60000);
}

/**
 * The instant of a wall-clock date and time in a zone ("2026-12-10", "18:00",
 * "Africa/Lagos" → "2026-12-10T17:00:00.000Z"). Null when unreadable.
 */
export function zonedInstantIso(date: string, time: string | null, tz: string): string | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (d === null) return null;
  const t = /^(\d{1,2}):(\d{2})/.exec(time ?? "00:00") ?? ["", "0", "0"];
  const guess = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  if (!Number.isFinite(guess)) return null;
  const first = zoneOffsetMinutes(guess, tz);
  if (first === null) return null;
  const second = zoneOffsetMinutes(guess - first * 60000, tz);
  if (second === null) return null;
  return new Date(guess - second * 60000).toISOString();
}

/** "Lagos time" ("UTC" for UTC): how a Host line names the offering's zone. */
export function zoneTimeName(tz: string): string {
  const city = timezoneCityName(tz);
  return city === "UTC" ? "UTC" : `${city} time`;
}
