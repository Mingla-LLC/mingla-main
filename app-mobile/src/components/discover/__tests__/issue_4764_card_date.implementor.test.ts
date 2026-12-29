// @ts-nocheck — Deno-discovered suite; app-mobile's tsc sweep has no Deno globals.
/* eslint-disable import/no-unresolved -- Deno-discovered suite; Expo ESLint does not resolve URL imports. */
// #4764 — a Discover card shows the host's day. A trip saved as Feb 26 (UTC
// midnight) said "Feb 25" on every phone west of UTC while its page said Feb 26.
//
// FAILS-ON-REVERT, on a machine in any time zone: drop `timeZone` → CD-1 fails
// west of UTC and CD-2 or CD-3 fails everywhere; read trips in card.timezone →
// CD-1 fails; read everything in UTC → CD-2 and CD-3 fail.
import { assert, assertEquals } from "https://deno.land/std@0.190.0/testing/asserts.ts";
import { discoverCardDate } from "../discoverCardDate.ts";

Deno.test("CD-1 a trip shows its saved calendar date, whatever its time zone", () => {
  for (const timezone of ["America/New_York", "America/Los_Angeles", "Africa/Lagos", "UTC"]) {
    assertEquals(discoverCardDate({ kind: "trip", startsAtUtc: "2027-02-26T00:00:00+00:00", timezone }, "en-US"), "Fri · Feb 26");
  }
});

Deno.test("CD-2 an event just after midnight in Lagos shows the Lagos day", () => {
  assertEquals(discoverCardDate({ kind: "event", startsAtUtc: "2027-01-01T23:30:00Z", timezone: "Africa/Lagos" }, "en-US"), "Sat · Jan 2");
});

Deno.test("CD-3 a late evening event in New York shows the New York day", () => {
  for (const kind of ["event", "rsvp", "experience"]) {
    assertEquals(discoverCardDate({ kind, startsAtUtc: "2027-01-02T03:00:00Z", timezone: "America/New_York" }, "en-US"), "Fri · Jan 1");
  }
});

Deno.test("CD-4 no date, or an unreadable one, shows nothing", () => {
  assertEquals(discoverCardDate({ kind: "trip", startsAtUtc: null, timezone: "UTC" }), "");
  assertEquals(discoverCardDate({ kind: "event", startsAtUtc: "soon", timezone: "UTC" }), "");
});

Deno.test("CD-5 the card uses this owner and formats no date itself", async () => {
  const card = await Deno.readTextFile(new URL("../DiscoverCard.tsx", import.meta.url));
  assert(card.includes("discoverCardDate(card)"));
  assert(!card.includes("toLocaleDateString"));
});
