// issue #4677 C — the Host event phase function: boundaries, the missing-end
// rule, multi-date gaps, operator overrides, and parity with the SQL
// classifier `issue_3426_offering_schedule` over shared fixtures.
import {
  endOfLocalDayMs,
  eventPhasePillLabel,
  nextEventPhaseBoundaryDelayMs,
  resolveEventPhase,
  resolveEventPhaseDetail,
  type EventPhaseInput,
} from "../eventPhase.ts";

const fixtures = JSON.parse(
  await Deno.readTextFile(
    new URL("./fixtures/issue_4677_event_phase_sql_parity.json", import.meta.url),
  ),
) as {
  cases: Array<{
    name: string;
    now: string;
    occurrences: Array<[string, string] | [string, string, "cancelled"]>;
    sql: "happening_now" | "upcoming" | "past";
  }>;
};

const eq = (actual: unknown, expected: unknown, label: string): void => {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${String(expected)}, received ${String(actual)}`);
  }
};

const base = (patch: Partial<EventPhaseInput>): EventPhaseInput => ({
  operatorStatus: "scheduled",
  endedAt: null,
  occurrences: [],
  timezone: "Africa/Lagos",
  nowMs: Date.parse("2026-12-06T18:00:00Z"),
  ...patch,
});

// Literal transcription of the SQL CASE in
// supabase/migrations/20270707003426_issue_3426_brand_offering_sections.sql,
// as re-emitted by 20290119003281_issue_3281_cancelled_nights_server.sql
// (#3281): it decides on the rows that are not cancelled, and gives no section
// ("none") when there are rows and every one is cancelled.
// (n_invalid = 0 is guaranteed by the event_dates end > start CHECK.)
type Occ = [string, string] | [string, string, "cancelled"];
const sqlSection = (
  occurrences: Array<Occ>,
  nowMs: number,
): "happening_now" | "upcoming" | "past" | "none" => {
  const rows = occurrences
    .filter((o) => o[2] !== "cancelled")
    .map(([s, e]) => [Date.parse(s), Date.parse(e)] as const);
  if (rows.length === 0 && occurrences.length > 0) return "none";
  if (rows.some(([s, e]) => s <= nowMs && e > nowMs)) return "happening_now";
  if (rows.some(([s]) => s > nowMs)) return "upcoming";
  return "past";
};

const toInput = (occurrences: Array<Occ>) =>
  occurrences.map(([startAt, endAt, c]) => ({ startAt, endAt, ...(c ? { cancelled: true } : {}) }));

Deno.test("issue #4677 C parity: phase equals issue_3426_offering_schedule on every fixture", () => {
  if (fixtures.cases.length < 10) throw new Error("fixtures went missing");
  for (const c of fixtures.cases) {
    const nowMs = Date.parse(c.now);
    eq(sqlSection(c.occurrences, nowMs), c.sql, `${c.name} (SQL transcription)`);
    const phase = resolveEventPhase(base({ nowMs, occurrences: toInput(c.occurrences) }));
    eq(phase, c.sql === "past" ? "ended" : c.sql, c.name);
  }
  if (!fixtures.cases.some((c) => c.occurrences.some((o) => o[2] === "cancelled"))) {
    throw new Error("the #3281 cancelled fixtures went missing");
  }
});

// The one place the two differ, on purpose: every date cancelled. The brand
// page gives the offering no section; Host's own pill reads "upcoming" (with
// noLiveDates) until the last cancelled date would have ended, then "ended".
Deno.test("issue #3281 parity: every date cancelled — SQL none, Host upcoming then ended", () => {
  const occ: Array<Occ> = [
    ["2026-12-06T19:00:00Z", "2026-12-06T23:00:00Z", "cancelled"],
    ["2026-12-07T19:00:00Z", "2026-12-07T23:00:00Z", "cancelled"],
  ];
  for (const [iso, host] of [["2026-12-06T12:00:00Z", "upcoming"], ["2026-12-06T20:00:00Z", "upcoming"],
                             ["2026-12-08T00:00:00Z", "ended"]] as const) {
    const nowMs = Date.parse(iso);
    eq(sqlSection(occ, nowMs), "none", `SQL at ${iso}`);
    const d = resolveEventPhaseDetail(base({ nowMs, occurrences: toInput(occ) }));
    eq(d.phase, host, `Host at ${iso}`);
    if (host === "upcoming") eq(d.noLiveDates, true, `Host noLiveDates at ${iso}`);
  }
});

Deno.test("issue #4677 C parity: randomised valid schedules agree with the SQL rule", () => {
  let seed = 4677;
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const origin = Date.parse("2026-12-01T00:00:00Z");
  for (let i = 0; i < 500; i++) {
    const n = 1 + Math.floor(rand() * 4);
    const occ: Array<Occ> = [];
    for (let k = 0; k < n; k++) {
      const s = origin + Math.floor(rand() * 20 * 86_400_000 / 60_000) * 60_000;
      const e = s + (1 + Math.floor(rand() * 600)) * 60_000;
      const window: [string, string] = [new Date(s).toISOString(), new Date(e).toISOString()];
      // #3281: about one date in four is cancelled.
      occ.push(rand() < 0.25 ? [...window, "cancelled"] : window);
    }
    const nowMs = origin + Math.floor(rand() * 22 * 86_400_000 / 60_000) * 60_000;
    const sql = sqlSection(occ, nowMs);
    if (sql === "none") continue; // every date cancelled: pinned in its own test below
    const phase = resolveEventPhase(base({ nowMs, occurrences: toInput(occ) }));
    eq(phase, sql === "past" ? "ended" : sql, `random case ${i}`);
  }
});

Deno.test("issue #4677 C boundaries: before doors, at doors, during, at end, 1 min after end", () => {
  const occ = [{
    doorsOpenAt: "2026-12-06T19:00:00Z",
    startAt: "2026-12-06T20:00:00Z",
    endAt: "2026-12-07T00:00:00Z",
  }];
  const at = (iso: string) =>
    resolveEventPhaseDetail(base({ occurrences: occ, nowMs: Date.parse(iso) }));
  eq(at("2026-12-06T18:59:00Z").phase, "upcoming", "1 min before doors");
  eq(at("2026-12-06T19:00:00Z").phase, "happening_now", "at doors");
  eq(at("2026-12-06T21:00:00Z").phase, "happening_now", "during");
  eq(at("2026-12-07T00:00:00Z").phase, "ended", "exactly at end (hard cut)");
  eq(at("2026-12-07T00:01:00Z").phase, "ended", "1 min after end");
  eq(eventPhasePillLabel(at("2026-12-07T00:01:00Z")), "ENDED", "pill after end");
  eq(eventPhasePillLabel(at("2026-12-06T21:00:00Z")), "LIVE", "pill during");
});

Deno.test("issue #4677 C the old start+24h window is gone", () => {
  // Prod shape: 29 Nov 23:00 → 30 Nov 04:00 UTC was LIVE until 30 Nov 23:00.
  const phase = resolveEventPhase(base({
    occurrences: [{ startAt: "2026-11-29T23:00:00Z", endAt: "2026-11-30T04:00:00Z" }],
    nowMs: Date.parse("2026-11-30T04:01:00Z"),
  }));
  eq(phase, "ended", "one minute after the real end");
});

Deno.test("issue #4677 C missing end: LIVE until the end of that local day", () => {
  // Lagos is UTC+1: 20:00 local start; local midnight is 23:00Z.
  const occ = [{ startAt: "2026-12-06T19:00:00Z", endAt: null }];
  const at = (iso: string) =>
    resolveEventPhase(base({ occurrences: occ, nowMs: Date.parse(iso) }));
  eq(at("2026-12-06T22:59:00Z"), "happening_now", "before local midnight");
  eq(at("2026-12-06T23:00:00Z"), "ended", "at local midnight");
  eq(
    new Date(endOfLocalDayMs(Date.parse("2026-12-06T19:00:00Z"), "Africa/Lagos")).toISOString(),
    "2026-12-06T23:00:00.000Z",
    "end of local day in Lagos",
  );
  eq(
    new Date(endOfLocalDayMs(Date.parse("2026-12-06T19:00:00Z"), null)).toISOString(),
    "2026-12-07T00:00:00.000Z",
    "UTC fallback",
  );
  eq(
    new Date(endOfLocalDayMs(Date.parse("2026-03-08T05:00:00Z"), "America/New_York")).toISOString(),
    "2026-03-09T04:00:00.000Z",
    "DST spring-forward day in New York",
  );
});

Deno.test("issue #4677 C multi-date gap reads UPCOMING · NEXT DATE", () => {
  const occ = [
    { startAt: "2026-12-06T19:00:00Z", endAt: "2026-12-07T00:00:00Z" },
    { startAt: "2026-12-13T19:00:00Z", endAt: "2026-12-14T00:00:00Z" },
  ];
  const d = resolveEventPhaseDetail(base({ occurrences: occ, nowMs: Date.parse("2026-12-07T12:00:00Z") }));
  eq(d.phase, "upcoming", "between dates phase");
  eq(d.betweenDates, true, "between dates flag");
  eq(eventPhasePillLabel(d), "UPCOMING · NEXT DATE", "between dates label");
  eq(d.activeStartMs, Date.parse("2026-12-13T19:00:00Z"), "next date start");
  const first = resolveEventPhaseDetail(base({ occurrences: occ, nowMs: Date.parse("2026-12-01T00:00:00Z") }));
  eq(first.betweenDates, false, "before the first date is plain upcoming");
});

Deno.test("issue #4677 C operator status wins over the clock", () => {
  const occ = [{ startAt: "2026-12-06T19:00:00Z", endAt: "2026-12-07T00:00:00Z" }];
  const during = Date.parse("2026-12-06T20:00:00Z");
  eq(resolveEventPhase(base({ operatorStatus: "cancelled", occurrences: occ, nowMs: during })), "cancelled", "cancelled");
  eq(resolveEventPhase(base({ operatorStatus: "ended", occurrences: occ, nowMs: during })), "ended", "ended operator");
  eq(resolveEventPhase(base({ endedAt: "2026-12-06T19:30:00Z", occurrences: occ, nowMs: during })), "ended", "endedAt set");
  eq(resolveEventPhase(base({ operatorStatus: "draft", occurrences: occ, nowMs: during })), "draft", "draft");
  eq(resolveEventPhase(base({ operatorStatus: "live", occurrences: occ, nowMs: during })), "happening_now", "live operator still uses the clock");
  eq(resolveEventPhase(base({ occurrences: [], nowMs: during })), "upcoming", "no dates is never LIVE");
  eq(resolveEventPhase(base({ occurrences: [{ startAt: "not-a-date" }], nowMs: during })), "upcoming", "bad date is never LIVE");
});

Deno.test("issue #4677 C boundary delay points at the next edge", () => {
  const occ = [{ startAt: "2026-12-06T19:00:00Z", endAt: "2026-12-07T00:00:00Z" }];
  eq(nextEventPhaseBoundaryDelayMs(base({ occurrences: occ, nowMs: Date.parse("2026-12-06T18:00:00Z") })), 3_600_000, "to start");
  eq(nextEventPhaseBoundaryDelayMs(base({ occurrences: occ, nowMs: Date.parse("2026-12-06T23:00:00Z") })), 3_600_000, "to end");
  eq(nextEventPhaseBoundaryDelayMs(base({ occurrences: occ, nowMs: Date.parse("2026-12-08T00:00:00Z") })), null, "ended");
});

Deno.test("issue #4677 C RSVP banner with no end time stops at the end of that local day", async () => {
  const { resolveRsvpStatusBanner } = await import("../rsvpStatusBanner.ts");
  const input = {
    startAtUtc: "2026-12-06T19:00:00Z",
    endAtUtc: null,
    timezone: "Africa/Lagos",
    capacityFull: false,
    waitlistEnabled: false,
    manualApproval: false,
  };
  eq(resolveRsvpStatusBanner({ ...input, nowMs: Date.parse("2026-12-06T22:00:00Z") })?.label, "Happening now", "same evening");
  eq(resolveRsvpStatusBanner({ ...input, nowMs: Date.parse("2026-12-06T23:00:00Z") })?.label, "Ended", "local midnight");
  eq(resolveRsvpStatusBanner({ ...input, nowMs: Date.parse("2026-12-09T12:00:00Z") })?.label, "Ended", "days later (was 'Happening now' forever)");
});
