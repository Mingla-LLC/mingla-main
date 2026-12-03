/**
 * issue #3281 — an offering's times, read on its own clock.
 *
 * A Host surface shows when an offering starts in the offering's time zone,
 * and names it ("6:00 PM Lagos time"), never in the zone of the phone or
 * browser looking at it (a host in New York checking a Lagos experience saw
 * "12:00 PM"). A thin layer over ./timezones (already in the Host web boot
 * payload), so it adds almost nothing there: the zone offset is
 * getTimezoneOffsetMinutes, which reads only all-numeric Intl fields (typed
 * correctly on V8, JSC and Hermes). An unknown zone gives null and the caller
 * keeps its old, zone-less line.
 */

import { getTimezoneOffsetMinutes, timezoneCityName } from "./timezones";

/** Minutes the zone is ahead of UTC at an instant; null when unknown. */
export function zoneOffsetMinutes(ms: number, tz: string): number | null {
  const zone = tz.trim();
  return zone.length === 0 ? null : getTimezoneOffsetMinutes(zone, new Date(ms));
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

const CLOCK = /\b\d{1,2}(:\d{2})?\s?[AP]M\b/i;

/**
 * A buyer's checkout date line names the offering's zone. The event
 * checkout's day line (resolveChosenDaysLine) already reads each time on the
 * event's own clock; a buyer in New York still could not tell that "6:00 PM"
 * meant Lagos. When the line carries a clock time, it ends with the zone's
 * name: "Sat 10 Jan · 6:00 PM – 11:00 PM Lagos time". A line with no time
 * ("Date TBD", "3 days · …") is returned unchanged.
 */
export function withZoneName(line: string, timezone: string | null | undefined): string {
  const tz = (timezone ?? "").trim();
  if (tz.length === 0 || !CLOCK.test(line)) return line;
  const name = zoneTimeName(tz);
  if (name.length === 0 || line.endsWith(name)) return line;
  return `${line} ${name}`;
}
