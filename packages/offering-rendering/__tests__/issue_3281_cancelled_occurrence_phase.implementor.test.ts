// issue #3281 (bundle 2) — the one phase owner reads `cancelled` on each
// occurrence: a cancelled occurrence never runs and is never next; with every
// occurrence cancelled the event is "upcoming" with `noLiveDates` until the
// last would have ended, then "ended". The #4677 SQL parity fixtures carry no
// cancelled occurrence and are unchanged.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  nextEventPhaseBoundaryDelayMs,
  resolveEventPhaseDetail,
  type EventPhaseInput,
  type EventPhaseOccurrence,
} from "../eventPhase.ts";

const at = (iso: string): number => Date.parse(iso);
const night = (d: string, cancelled = false): EventPhaseOccurrence => ({
  startAt: `${d}T19:00:00Z`,
  endAt: `${d}T22:00:00Z`,
  ...(cancelled ? { cancelled: true } : {}),
});
const input = (occurrences: EventPhaseOccurrence[], now: string): EventPhaseInput => ({
  operatorStatus: "scheduled",
  endedAt: null,
  occurrences,
  timezone: "Africa/Lagos",
  nowMs: at(now),
});

Deno.test("#3281 a cancelled occurrence running now is not happening_now", () => {
  const d = resolveEventPhaseDetail(input([night("2026-12-19", true), night("2026-12-20")], "2026-12-19T20:00:00Z"));
  assertEquals(d.phase, "upcoming");
  assertEquals(d.activeStartMs, at("2026-12-20T19:00:00Z"));
  assertEquals(d.noLiveDates, false);
});

Deno.test("#3281 a cancelled next occurrence is skipped for the next live one", () => {
  const d = resolveEventPhaseDetail(
    input([night("2026-12-18"), night("2026-12-19", true), night("2026-12-20")], "2026-12-18T23:00:00Z"),
  );
  assertEquals(d.phase, "upcoming");
  assertEquals(d.betweenDates, true);
  assertEquals(d.activeStartMs, at("2026-12-20T19:00:00Z"));
});

Deno.test("#3281 only a cancelled occurrence left after a live one: ended", () => {
  const d = resolveEventPhaseDetail(input([night("2026-12-04"), night("2026-12-19", true)], "2026-12-10T12:00:00Z"));
  assertEquals(d.phase, "ended");
});

Deno.test("#3281 every occurrence cancelled: noLiveDates, never happening_now, then ended", () => {
  const all = [night("2026-12-19", true), night("2026-12-20", true)];
  for (const now of ["2026-12-01T00:00:00Z", "2026-12-19T20:00:00Z", "2026-12-20T21:59:59Z"]) {
    const d = resolveEventPhaseDetail(input(all, now));
    assertEquals(d.phase, "upcoming", now);
    assertEquals(d.noLiveDates, true, now);
    assertEquals(d.activeStartMs, null, now);
    assertEquals(d.betweenDates, false, now);
  }
  assertEquals(resolveEventPhaseDetail(input(all, "2026-12-20T22:00:00Z")).phase, "ended");
});

Deno.test("#3281 every occurrence cancelled: the operator's state still wins", () => {
  const all = [night("2026-12-19", true)];
  assertEquals(resolveEventPhaseDetail({ ...input(all, "2026-12-19T20:00:00Z"), operatorStatus: "cancelled" }).phase, "cancelled");
  assertEquals(resolveEventPhaseDetail({ ...input(all, "2026-12-19T20:00:00Z"), operatorStatus: "draft" }).phase, "draft");
  assertEquals(resolveEventPhaseDetail({ ...input(all, "2026-12-19T20:00:00Z"), endedAt: "2026-12-01T00:00:00Z" }).phase, "ended");
});

Deno.test("#3281 the boundary timer ignores cancelled edges", () => {
  const i = input([night("2026-12-19", true), night("2026-12-20")], "2026-12-19T12:00:00Z");
  assertEquals(nextEventPhaseBoundaryDelayMs(i), at("2026-12-20T19:00:00Z") - i.nowMs);
  const all = input([night("2026-12-19", true), night("2026-12-20", true)], "2026-12-19T12:00:00Z");
  assertEquals(nextEventPhaseBoundaryDelayMs(all), at("2026-12-20T22:00:00Z") - all.nowMs);
  assertEquals(nextEventPhaseBoundaryDelayMs({ ...all, nowMs: at("2026-12-20T22:00:00Z") }), null);
});

Deno.test("#3281 no cancelled occurrence: noLiveDates is false and the phase is unchanged", () => {
  const d = resolveEventPhaseDetail(input([night("2026-12-19"), night("2026-12-20")], "2026-12-19T20:00:00Z"));
  assertEquals(d.phase, "happening_now");
  assertEquals(d.noLiveDates, false);
  assertEquals(resolveEventPhaseDetail(input([], "2026-12-19T20:00:00Z")).noLiveDates, false);
});
