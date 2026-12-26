/**
 * issue #3281 (bundle 7e) — both Host event reads learn a single-date or
 * recurring event's cancelled days from the `events` read they already make:
 * `event_dates` embedded, filtered to cancelled rows, never `!inner` (an event
 * with no cancelled date must still come back).
 *
 * FAILS-ON-REVERT: drop the embed, the filter or withCancelledDays.
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const EVENT_ID = "11111111-1111-4111-8111-111111111111";
const mockCalls: Array<[string, string, ...unknown[]]> = [];
let mockProbe: { data: unknown; error: unknown } = { data: null, error: null };
let mockView: Record<string, unknown> = {};

jest.mock("../supabase", () => ({
  supabase: {
    from: (table: string) => {
      const answer = (one: boolean): { data: unknown; error: unknown } => {
        if (table === "events") {
          return one || mockProbe.data === null ? mockProbe : { ...mockProbe, data: [mockProbe.data] };
        }
        if (table === "business_management_events_view") return { data: one ? mockView : [mockView], error: null };
        return { data: [], error: null };
      };
      const chain: Record<string, unknown> = {
        maybeSingle: async () => answer(true),
        then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) =>
          Promise.resolve(answer(false)).then(ok, no),
      };
      for (const step of ["select", "eq", "in", "is", "order"]) {
        chain[step] = (...args: unknown[]) => {
          mockCalls.push([table, step, ...args]);
          return chain;
        };
      }
      return chain;
    },
  },
}));

import type { LiveEvent } from "../../store/liveEventStore";
import { doorSaleCandidates } from "../../components/door/doorSaleCandidates";
import { deriveLiveStatus } from "../../utils/eventLifecycle";
import { fetchBusinessEventById, fetchBusinessEventsForBrand } from "../businessEvents";

const view = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: EVENT_ID,
  brand_id: "brand-1",
  brand_slug: "harmattan",
  brand_name: "Harmattan Club",
  title: "Harmattan Night",
  slug: "harmattan-night",
  status: "scheduled",
  visibility: "public",
  is_multi_date: false,
  is_recurring: false,
  timezone: "UTC",
  updated_at: "2026-12-01T12:00:00Z",
  management_theme: { business_event: {} },
  // 00:30 on 20 Dec in Lagos is still 19 Dec in UTC.
  master_start_at: "2026-12-19T23:30:00Z",
  master_end_at: "2026-12-20T02:00:00Z",
  master_timezone: "Africa/Lagos",
  ...over,
});

const byId = async (): Promise<LiveEvent> => (await fetchBusinessEventById(EVENT_ID))!.event;
const byBrand = async (): Promise<LiveEvent> => (await fetchBusinessEventsForBrand("brand-1"))[0]!;

beforeEach(() => {
  mockCalls.length = 0;
  mockView = view();
  mockProbe = {
    data: { id: EVENT_ID, event_type: "event", event_dates: [{ start_at: "2026-12-19T23:30:00Z" }] },
    error: null,
  };
});

describe.each([
  { name: "by id", read: byId },
  { name: "by brand", read: byBrand },
])("#3281 the Host event read $name", ({ read }) => {
  test("asks for the cancelled dates only, without dropping events that have none", async () => {
    await read();
    const probe = mockCalls.filter(([table]) => table === "events");
    const select = String(probe.find(([, step]) => step === "select")![2]);
    expect(select).toMatch(/(^|, )event_dates\(start_at\)$/);
    expect(probe).toContainEqual(["events", "eq", "event_dates.status", "cancelled"]);
  });

  test("the cancelled day is the event's own local day, and Host reads it as cancelled", async () => {
    const event = await read();
    expect(event.date).toBe("2026-12-20");
    expect(event.cancelledDays).toEqual(["2026-12-20"]);
    const night = Date.parse("2026-12-20T00:30:00Z");
    expect(deriveLiveStatus(event, night)).toBe("cancelled");
    expect(doorSaleCandidates([event], night)).toEqual([]);
  });

  test("nothing cancelled: the event comes back as before, with no mark", async () => {
    mockProbe = { data: { id: EVENT_ID, event_type: "event", event_dates: [] }, error: null };
    const event = await read();
    expect("cancelledDays" in event).toBe(false);
    expect(deriveLiveStatus(event, Date.parse("2026-12-20T00:30:00Z"))).toBe("live");
  });

  test("a multi-date event keeps its marks on its dates only", async () => {
    mockView = view({ is_multi_date: true });
    expect("cancelledDays" in (await read())).toBe(false);
  });

  test("a failed read throws; it never reads as nothing cancelled", async () => {
    mockProbe = { data: null, error: { message: "network" } };
    await expect(read()).rejects.toEqual({ message: "network" });
  });
});
