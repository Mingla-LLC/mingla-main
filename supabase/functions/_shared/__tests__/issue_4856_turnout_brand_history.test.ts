// #4856 Spec Amendment 2, Step A — the demand unit per offering type.
// Ticketed: tickets × admits_count, void excluded. RSVP: going + plus-ones.
// Experience: bookings per SESSION. Brand-scoped. Zero-demand history is unusable.
//
// Run: deno test --allow-read supabase/functions/_shared/__tests__/issue_4856_turnout_brand_history.test.ts

import { assert, assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { loadBrandHistory, summarizeBrandHistory } from "../turnoutBrandHistory.ts";

type Row = Record<string, unknown>;
const NOW = Date.parse("2026-12-12T12:00:00Z");
const ago = (d: number) => new Date(NOW - d * 86400000).toISOString();

/** Minimal supabase-js stand-in: from().select().eq/in/is/not/order/limit → {data,error}. */
function fakeClient(tables: Record<string, Row[]>) {
  const reads: string[] = [];
  return {
    reads,
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), q),
        in: (k: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[k])), q),
        is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), q),
        not: (k: string, _op: string, _v: unknown) => (filters.push((r) => r[k] !== null && r[k] !== undefined), q),
        order: () => q,
        limit: () => q,
        then: (res: (v: { data: Row[]; error: null }) => unknown) => {
          reads.push(table);
          return Promise.resolve({ data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null }).then(res);
        },
      };
      return q;
    },
  };
}

const ev = (id: string, brand: string, type: string, city = "Lagos") => ({
  id, brand_id: brand, event_type: type, status: "live", city, deleted_at: null, published_at: ago(90),
});

Deno.test("ticketed: tickets × admits_count, void excluded, brand-scoped", async () => {
  const client = fakeClient({
    events: [ev("e1", "A", "event"), ev("e2", "A", "event"), ev("x1", "B", "event")],
    event_dates: [
      { id: "d1", event_id: "e1", end_at: ago(10) },
      { id: "d2", event_id: "e2", end_at: ago(20) },
      { id: "dx", event_id: "x1", end_at: ago(5) },
    ],
    tickets: [
      { event_id: "e1", admits_count: 2, status: "valid" },
      { event_id: "e1", admits_count: 1, status: "used", used_at: ago(10) },
      { event_id: "e1", admits_count: 5, status: "void" },
      { event_id: "e2", admits_count: 1, status: "valid" },
      { event_id: "x1", admits_count: 900, status: "valid" },
    ],
  });
  const h = await loadBrandHistory(client, "A", "event", "Lagos", NOW);
  assertEquals(h.n, 2);
  assertEquals([h.min, h.max], [1, 3], "e1 = 2 + 1 (void excluded); e2 = 1; brand B never counted");
  assertEquals(h.same_city_n, 2);
  assertEquals(h.checkins.scanned, 1);
});

Deno.test("rsvp: going + plus-ones; future and cancelled-date offerings are not past", async () => {
  const client = fakeClient({
    events: [ev("r1", "A", "rsvp"), ev("r2", "A", "rsvp"), ev("r3", "A", "rsvp")],
    event_dates: [
      { id: "d1", event_id: "r1", end_at: ago(3) },
      { id: "d2", event_id: "r2", end_at: ago(-10) }, // still to come
      { id: "d3", event_id: "r3", end_at: ago(4), status: "cancelled" },
    ],
    event_rsvps: [
      { event_id: "r1", rsvp_status: "going", plus_count: 2 },
      { event_id: "r1", rsvp_status: "going", plus_count: 0 },
      { event_id: "r1", rsvp_status: "maybe", plus_count: 0 },
      { event_id: "r2", rsvp_status: "going", plus_count: 0 },
    ],
  });
  const h = await loadBrandHistory(client, "A", "rsvp", "Lagos", NOW);
  assertEquals(h.n, 1);
  assertEquals(h.median, 4, "3 + 1 going, maybe excluded");
});

Deno.test("experience: one value per past session, bookings matched through the order's session", async () => {
  const client = fakeClient({
    events: [ev("x1", "A", "experience")],
    event_dates: [
      { id: "s1", event_id: "x1", end_at: ago(30) },
      { id: "s2", event_id: "x1", end_at: ago(20) },
      { id: "s3", event_id: "x1", end_at: ago(10) },
    ],
    tickets: [
      { event_id: "x1", order_id: "o1", admits_count: 1, status: "valid" },
      { event_id: "x1", order_id: "o1", admits_count: 1, status: "valid" },
      { event_id: "x1", order_id: "o2", admits_count: 3, status: "used" },
    ],
    orders: [{ id: "o1", event_date_id: "s1" }, { id: "o2", event_date_id: "s3" }],
  });
  const h = await loadBrandHistory(client, "A", "experience", "Lagos", NOW);
  assertEquals(h.n, 3, "three sessions");
  assertEquals([h.min, h.median, h.max], [0, 2, 3]);
});

Deno.test("zero demand everywhere is no history; the RSVP scan gate needs 2 offerings with ≥ 20 going", () => {
  const zero = summarizeBrandHistory(
    [{ eventId: "a", city: "Lagos", endedAt: ago(1), values: [0, 0], scanned: 0, demand: 0 }],
    "experience",
    "Lagos",
  );
  assertEquals(zero.n, 0);
  const one = summarizeBrandHistory(
    [
      { eventId: "a", city: "Lagos", endedAt: ago(1), values: [30], scanned: 20, demand: 30 },
      { eventId: "b", city: "Lagos", endedAt: ago(2), values: [19], scanned: 19, demand: 19 },
    ],
    "rsvp",
    "Lagos",
  );
  assertEquals(one.checkin_rate_pct, null, "the 19-going RSVP does not count toward the gate");
  const two = summarizeBrandHistory(
    [
      { eventId: "a", city: "Lagos", endedAt: ago(1), values: [30], scanned: 21, demand: 30 },
      { eventId: "b", city: "Lagos", endedAt: ago(2), values: [20], scanned: 14, demand: 20 },
    ],
    "rsvp",
    "Lagos",
  );
  assertEquals(two.checkin_rate_pct, 70);
  assert(summarizeBrandHistory(two.n > 0 ? [] : [], "rsvp", "Lagos").n === 0);
});
