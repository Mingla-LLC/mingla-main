// MINGLA-INVARIANT: I-4969-ONE-ENDED-RULE | issue #4969 | every client reader decides "has this offering ended" through offeringCurrency.ts over resolveEventAcquisitionState, from the END of the last scheduled date (the server's event_dates.end_at > now() rule); a recurring snapshot is never ended from dates alone; no dates is not ended.
/**
 * Issue #4969 (items 6 + 7) — the shared ended verdict, as a parity table
 * against an independent copy of the server's rule (`pg_eligible_experiences_
 * for_deck` / `ticket-checkout-create`: an offering is current while any
 * ACTIVE date has end_at > now()).
 *
 *   deno test --allow-read --no-check packages/offering-rendering/__tests__/issue_4969_offering_currency.test.ts
 *
 * FAILS-ON-REVERT: decide ended from START (the old buyer-web /exp/ rule),
 * from status alone (the old experience page), drop the +6 h start-only rule,
 * count a cancelled date, or let a recurring snapshot end -> red.
 */
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";

import {
  acquisitionInputFromOffering,
  isOccurrenceBookable,
  isOfferingEnded,
  nextOfferingEndDelayMs,
  OFFERING_ASSUMED_LENGTH_MS,
  offeringAcquisitionState,
  offeringTerminalEndAtUtc,
  type OfferingCurrencyFacts,
} from "../offeringCurrency.ts";

const NOW = Date.parse("2026-12-19T12:44:00Z");
const H = 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

/** Independent reference: the server's END rule over active dates. */
function serverSaysCurrent(dates: Array<{ endAt: string; status?: string }>, nowMs: number): boolean {
  return dates.some((d) => (d.status ?? "active") === "active" && Date.parse(d.endAt) > nowMs);
}

interface Row {
  name: string;
  facts: OfferingCurrencyFacts;
  source: "fresh" | "snapshot";
  ended: boolean;
  /** Dates the server would see, when the row is a plain dated offering. */
  server?: Array<{ endAt: string; status?: string }>;
}

const ROWS: Row[] = [
  {
    name: "single date ended 10 h ago (the Afro Konpa class)",
    facts: { status: "scheduled", occurrences: [{ id: "d1", startAt: "2026-12-19T01:45:00Z", endAt: "2026-12-19T02:45:00Z" }] },
    source: "fresh",
    ended: true,
    server: [{ endAt: "2026-12-19T02:45:00Z" }],
  },
  {
    name: "mid-event (started, not ended) is current — bookable until END",
    facts: { status: "scheduled", occurrences: [{ id: "d1", startAt: iso(NOW - H), endAt: iso(NOW + H) }] },
    source: "fresh",
    ended: false,
    server: [{ endAt: iso(NOW + H) }],
  },
  {
    name: "multi-date, first passed, one future",
    facts: {
      occurrences: [
        { id: "a", startAt: iso(NOW - 48 * H), endAt: iso(NOW - 46 * H) },
        { id: "b", startAt: iso(NOW + 24 * H), endAt: iso(NOW + 26 * H) },
      ],
    },
    source: "fresh",
    ended: false,
    server: [{ endAt: iso(NOW - 46 * H) }, { endAt: iso(NOW + 26 * H) }],
  },
  {
    name: "a cancelled future date does not keep it current",
    facts: {
      occurrences: [
        { id: "a", startAt: iso(NOW - 5 * H), endAt: iso(NOW - 4 * H), status: "active" },
        { id: "b", startAt: iso(NOW + 4 * H), endAt: iso(NOW + 5 * H), status: "cancelled" },
      ],
    },
    source: "fresh",
    ended: true,
    server: [{ endAt: iso(NOW - 4 * H), status: "active" }, { endAt: iso(NOW + 5 * H), status: "cancelled" }],
  },
  {
    name: "start-only date counts as start + 6 h (still on at +5 h)",
    facts: { masterDateUtc: iso(NOW - 5 * H) },
    source: "snapshot",
    ended: false,
  },
  {
    name: "start-only date over after start + 6 h",
    facts: { masterDateUtc: iso(NOW - 7 * H) },
    source: "snapshot",
    ended: true,
  },
  {
    name: "recurring snapshot is never ended from dates alone",
    facts: { isRecurring: true, masterDateUtc: "2026-10-01T18:00:00Z", masterEndAtUtc: "2026-10-01T20:00:00Z" },
    source: "snapshot",
    ended: false,
  },
  {
    name: "recurring FRESH detail with only past dates is ended",
    facts: { isRecurring: true, occurrences: [{ id: "a", startAt: "2026-10-01T18:00:00Z", endAt: "2026-10-01T20:00:00Z" }] },
    source: "fresh",
    ended: true,
  },
  {
    name: "operator ended with future dates is ended",
    facts: { status: "ended", occurrences: [{ id: "a", startAt: iso(NOW + H), endAt: iso(NOW + 2 * H) }] },
    source: "fresh",
    ended: true,
  },
  {
    name: "cancelled is not 'ended' (its own state)",
    facts: { status: "cancelled", occurrences: [{ id: "a", startAt: iso(NOW - 3 * H), endAt: iso(NOW - 2 * H) }] },
    source: "fresh",
    ended: false,
  },
  {
    name: "no dates at all is not ended (never fabricate)",
    facts: { status: "scheduled", occurrences: [] },
    source: "fresh",
    ended: false,
  },
  {
    name: "unparseable / offset-less timestamps are unknown, not ended",
    facts: { masterDateUtc: "not a date", masterEndAtUtc: "2026-11-03T11:00:00" },
    source: "snapshot",
    ended: false,
  },
  {
    name: "deck card: next date in the future beats a past master",
    facts: {
      masterDateUtc: iso(NOW - 30 * H),
      masterEndAtUtc: iso(NOW - 28 * H),
      nextStartAtUtc: iso(NOW + 2 * H),
      nextEndAtUtc: iso(NOW + 3 * H),
    },
    source: "snapshot",
    ended: false,
  },
  {
    name: "deck card: upcomingOccurrences (eventDateId, no id) all past",
    facts: {
      upcomingOccurrences: [
        { startAt: iso(NOW - 10 * H), endAt: iso(NOW - 9 * H) },
        { startAt: iso(NOW - 4 * H), endAt: iso(NOW - 3 * H) },
      ],
    } as OfferingCurrencyFacts,
    source: "snapshot",
    ended: true,
  },
];

for (const row of ROWS) {
  Deno.test(`#4969 parity: ${row.name}`, () => {
    assertEquals(isOfferingEnded(row.facts, NOW, row.source), row.ended);
    if (row.server !== undefined && row.facts.status !== "ended") {
      // The client verdict and the server's END rule agree.
      assertEquals(!serverSaysCurrent(row.server, NOW), row.ended);
    }
  });
}

Deno.test("#4969 the END is the boundary: ended exactly at end, current 1 ms before", () => {
  const facts: OfferingCurrencyFacts = {
    occurrences: [{ id: "a", startAt: "2026-12-19T01:45:00Z", endAt: "2026-12-19T02:45:00Z" }],
  };
  const end = Date.parse("2026-12-19T02:45:00Z");
  assertEquals(isOfferingEnded(facts, end - 1, "fresh"), false);
  assertEquals(isOfferingEnded(facts, end, "fresh"), true);
  // Never START-based: one ms after the start it is still current.
  assertEquals(isOfferingEnded(facts, Date.parse("2026-12-19T01:45:00Z") + 1, "fresh"), false);
});

Deno.test("#4969 bookable dates are END-based and active-only", () => {
  assertEquals(isOccurrenceBookable({ startAt: iso(NOW - H), endAt: iso(NOW + H) }, NOW), true);
  assertEquals(isOccurrenceBookable({ startAt: iso(NOW - 2 * H), endAt: iso(NOW - H) }, NOW), false);
  assertEquals(isOccurrenceBookable({ startAt: iso(NOW + H), endAt: iso(NOW + 2 * H), status: "cancelled" }, NOW), false);
  assertEquals(isOccurrenceBookable({ startAt: iso(NOW - 5 * H), endAt: "" }, NOW), true);
  assertEquals(isOccurrenceBookable({ startAt: "", endAt: "" }, NOW), false);
});

Deno.test("#4969 one constant for the assumed length (6 h)", () => {
  assertEquals(OFFERING_ASSUMED_LENGTH_MS, 6 * H);
});

Deno.test("#4969 the adapter feeds the shared resolver an occurrences terminal", () => {
  const input = acquisitionInputFromOffering({
    status: "live",
    endedAt: null,
    occurrences: [{ id: "a", startAt: iso(NOW), endAt: iso(NOW + H) }],
  });
  assertEquals(input.operatorStatus, "live");
  assertEquals(input.terminalSource?.kind, "occurrences");
  assertEquals(offeringAcquisitionState({ endedAt: iso(NOW - H) }, NOW, "fresh"), {
    kind: "ended",
    reason: "operator_ended_at",
  });
});

Deno.test("#4969 the page re-checks at the next END; terminal end is the latest date", () => {
  const facts: OfferingCurrencyFacts = {
    occurrences: [
      { id: "a", startAt: iso(NOW - H), endAt: iso(NOW + H) },
      { id: "b", startAt: iso(NOW + 2 * H), endAt: iso(NOW + 3 * H) },
    ],
  };
  assertEquals(nextOfferingEndDelayMs([facts], NOW), 3 * H);
  assertEquals(offeringTerminalEndAtUtc(facts), iso(NOW + 3 * H));
  assertEquals(nextOfferingEndDelayMs([{ occurrences: [] }], NOW), null);
});
