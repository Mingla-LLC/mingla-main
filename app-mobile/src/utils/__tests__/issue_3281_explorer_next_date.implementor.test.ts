/**
 * issue #3281 — Explorer's event page names a repeating event's running or
 * next night, not the series' first, already-past night. Seen on the Android
 * phone on 15 Dec 2026: a weekly Tuesday event that began 24 Nov showed
 * "$28 · Tue, 24 Nov · 7 PM – 11 PM" in the buy bar and the date row, while
 * Host (#4915/#4917) and the buyer web page showed Tue 15 Dec.
 * Deno-runnable (pure Intl helpers). [TEST-MOD-APPROVED #3281]
 */
import {
  assert,
  assertEquals,
  assertMatch,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  formatEventDateLine,
  formatPrimaryDateLine,
  type ConsumerOccurrenceDateLike,
} from "../eventDateDisplay.ts";
import { resolveEventPhaseDetail } from "../../../../packages/offering-rendering/eventPhase.ts";

const TZ = "America/New_York";
// Weekly on Tuesday, 7 PM – 11 PM New York (00:00Z – 04:00Z the next day),
// eight nights from Tue 24 Nov 2026.
const NIGHTS = [
  "2026-11-25",
  "2026-12-02",
  "2026-12-09",
  "2026-12-16",
  "2026-12-23",
  "2026-12-30",
  "2027-01-06",
  "2027-01-13",
];
const night = (
  utcDay: string,
  extra: Partial<ConsumerOccurrenceDateLike> = {},
): ConsumerOccurrenceDateLike => ({
  startAt: `${utcDay}T00:00:00Z`,
  endAt: `${utcDay}T04:00:00Z`,
  ...extra,
});
const SERIES = NIGHTS.map((d) => night(d));
const MASTER = {
  masterDateUtc: "2026-11-25T00:00:00Z",
  masterEndAtUtc: "2026-11-25T04:00:00Z",
  timezone: TZ,
};
const lineFor = (utcDay: string): string =>
  formatEventDateLine({
    masterDateUtc: `${utcDay}T00:00:00Z`,
    masterEndAtUtc: `${utcDay}T04:00:00Z`,
    timezone: TZ,
  });
const at = (iso: string): number => Date.parse(iso);

Deno.test("between nights, the line names the next night, not the past first night", () => {
  // Tue 15 Dec, 7 AM New York: the 24 Nov to 8 Dec nights are over.
  const line = formatPrimaryDateLine(MASTER, SERIES, at("2026-12-15T12:00:00Z"));
  assertEquals(line, lineFor("2026-12-16"));
  assertMatch(line, /15 Dec/);
  assert(!/24 Nov/.test(line));
});

Deno.test("while a night is running, it names that night", () => {
  // Tue 15 Dec, 8 PM New York.
  assertEquals(
    formatPrimaryDateLine(MASTER, SERIES, at("2026-12-16T01:00:00Z")),
    lineFor("2026-12-16"),
  );
});

Deno.test("once tonight ends, it moves to the next week", () => {
  // Wed 16 Dec, 12:30 AM New York: the 15 Dec night ended at 11 PM.
  assertEquals(
    formatPrimaryDateLine(MASTER, SERIES, at("2026-12-16T05:30:00Z")),
    lineFor("2026-12-23"),
  );
});

Deno.test("before the series starts, the master (first night) line is unchanged", () => {
  assertEquals(
    formatPrimaryDateLine(MASTER, SERIES, at("2026-11-20T12:00:00Z")),
    formatEventDateLine(MASTER),
  );
});

Deno.test("a cancelled next night gives way to the next night still on", () => {
  const series = NIGHTS.map((d) => night(d, d === "2026-12-16" ? { cancelled: true } : {}));
  assertEquals(
    formatPrimaryDateLine(MASTER, series, at("2026-12-15T12:00:00Z")),
    lineFor("2026-12-23"),
  );
});

Deno.test("the order the nights arrive in does not matter", () => {
  assertEquals(
    formatPrimaryDateLine(MASTER, [...SERIES].reverse(), at("2026-12-15T12:00:00Z")),
    lineFor("2026-12-16"),
  );
});

Deno.test("every night over: the master line stays (the page reads as ended)", () => {
  assertEquals(
    formatPrimaryDateLine(MASTER, SERIES, at("2027-02-01T12:00:00Z")),
    formatEventDateLine(MASTER),
  );
});

Deno.test("a single-date event keeps its own line, before and during it", () => {
  const one = [night("2026-11-25")];
  assertEquals(
    formatPrimaryDateLine(MASTER, one, at("2026-11-20T12:00:00Z")),
    formatEventDateLine(MASTER),
  );
  assertEquals(
    formatPrimaryDateLine(MASTER, one, at("2026-11-25T01:00:00Z")),
    formatEventDateLine(MASTER),
  );
});

Deno.test("only the last night left: the page names it, not the first night", () => {
  // The canonical read may return just the one night still to come.
  assertEquals(
    formatPrimaryDateLine(MASTER, [night("2027-01-13")], at("2027-01-10T12:00:00Z")),
    lineFor("2027-01-13"),
  );
});

Deno.test("a night with no end time runs to the end of its local day", () => {
  // 15 Dec night starts 7 PM New York with no end; at 11:30 PM it still leads.
  const series = NIGHTS.map((d) => night(d, d === "2026-12-16" ? { endAt: null } : {}));
  assertEquals(
    formatPrimaryDateLine(MASTER, series, at("2026-12-16T04:30:00Z")),
    formatEventDateLine({ masterDateUtc: "2026-12-16T00:00:00Z", masterEndAtUtc: null, timezone: TZ }),
  );
  // After local midnight (12:30 AM New York) it gives way to the next week.
  assertEquals(
    formatPrimaryDateLine(MASTER, series, at("2026-12-16T05:30:00Z")),
    lineFor("2026-12-23"),
  );
});

Deno.test("parity: the night it picks is the shared phase rule's active night", () => {
  const cancelledNext = NIGHTS.map((d) => night(d, d === "2026-12-16" ? { cancelled: true } : {}));
  const noEnd = NIGHTS.map((d) => night(d, d === "2026-12-16" ? { endAt: null } : {}));
  const times = [
    "2026-11-20T12:00:00Z",
    "2026-11-25T01:00:00Z",
    "2026-12-15T12:00:00Z",
    "2026-12-16T01:00:00Z",
    "2026-12-16T04:30:00Z",
    "2026-12-16T05:30:00Z",
    "2027-01-13T02:00:00Z",
  ];
  for (const occurrences of [SERIES, cancelledNext, noEnd]) {
    for (const t of times) {
      const nowMs = at(t);
      const { activeStartMs } = resolveEventPhaseDetail({
        operatorStatus: "scheduled",
        endedAt: null,
        occurrences: occurrences.map((o) => ({
          startAt: o.startAt,
          endAt: o.endAt ?? null,
          cancelled: o.cancelled === true,
        })),
        timezone: TZ,
        nowMs,
      });
      const expected =
        activeStartMs === null || activeStartMs === at(MASTER.masterDateUtc)
          ? formatEventDateLine(MASTER)
          : (() => {
            const o = occurrences.find((x) => at(x.startAt) === activeStartMs)!;
            return formatEventDateLine({
              masterDateUtc: o.startAt,
              masterEndAtUtc: o.endAt ?? null,
              timezone: TZ,
            });
          })();
      assertEquals(formatPrimaryDateLine(MASTER, occurrences, nowMs), expected, t);
    }
  }
});

Deno.test("the event page reads it whenever there is at least one canonical date", () => {
  const screen = Deno.readTextFileSync(
    new URL("../../screens/Event/ConsumerEventDetailScreen.tsx", import.meta.url),
  );
  assertMatch(
    screen,
    /const primaryDateLine =\s*validOccurrences\.length > 0\s*\?\s*formatPrimaryDateLine\(/,
  );
});
