/**
 * issue #3281 — a buyer's checkout date line names the offering's zone.
 *
 * The event checkout's day line (resolveChosenDaysLine) already reads each
 * time on the event's own clock; a buyer in New York still could not tell
 * that "6:00 PM" meant Lagos. When the line carries a clock time, it ends
 * with the zone's name from the one shared namer (zoneTimeName in
 * ./offeringZoneClock): "Sat 10 Jan · 6:00 PM – 11:00 PM Lagos time".
 * A line with no time ("Date TBD", "3 days · …") is returned unchanged.
 */

import { zoneTimeName } from "./offeringZoneClock";

const CLOCK = /\b\d{1,2}(:\d{2})?\s?[AP]M\b/i;

export function withZoneName(line: string, timezone: string | null | undefined): string {
  const tz = (timezone ?? "").trim();
  if (tz.length === 0 || !CLOCK.test(line)) return line;
  const name = zoneTimeName(tz);
  if (name.length === 0 || line.endsWith(name)) return line;
  return `${line} ${name}`;
}
