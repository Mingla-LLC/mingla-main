// @ts-nocheck — Deno-runtime suite; app-mobile's tsc sweep has no Deno globals.
//
// #4656 SC-8 — formatTimeInTz read a missing `hour`/`minute` part as "", and
// Number("") is 0, so an engine whose formatToParts drops those parts (the
// Hermes iOS defect recorded at programFormat.ts) printed "12 AM" with no
// error. A missing part now yields NaN and the function's existing failure
// contract ("") applies. Real parts render unchanged.
//
// FAILS-ON-REVERT: restore `?.value ?? ""` in formatTimeInTz's `get` and the
// stubbed case prints "12 AM".
import { formatEventDateLine } from "../eventDateDisplay.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("#4656 SC-8 real parts are unchanged: 10 PM and 2:30 AM", () => {
  const evening = formatEventDateLine({ masterDateUtc: "2026-06-18T02:00:00Z", masterEndAtUtc: null, timezone: "America/New_York" });
  assert(evening.endsWith("· 10 PM"), evening);
  const night = formatEventDateLine({ masterDateUtc: "2026-06-18T02:30:00Z", masterEndAtUtc: null, timezone: "UTC" });
  assert(night.endsWith("· 2:30 AM"), night);
});

Deno.test("#4656 SC-8 formatToParts with no hour part gives an empty time, never 12 AM", () => {
  const original = Intl.DateTimeFormat.prototype.formatToParts;
  Intl.DateTimeFormat.prototype.formatToParts = function (date) {
    return original.call(this, date).filter((part) => part.type !== "hour");
  };
  try {
    const line = formatEventDateLine({ masterDateUtc: "2026-06-18T02:00:00Z", masterEndAtUtc: null, timezone: "America/New_York" });
    assert(!line.includes("AM") && !line.includes("PM"), `no fabricated meridiem: ${line}`);
    assert(line.endsWith("· "), `time is empty: ${line}`);
  } finally {
    Intl.DateTimeFormat.prototype.formatToParts = original;
  }
});
