/* eslint-disable import/first */
/**
 * #4832 — fetchBusinessEventById reads the real RSVP going count.
 *
 * The store Host app showed "0 going" on an RSVP dashboard with 2 going guests:
 * the by-id read hard-coded rsvpGoingCount to 0. These tests run the real read
 * against an in-memory event_rsvps table that honours the .eq filters and the
 * .range page, so the counting rule (going + approved, 1 + plus_count each) is
 * what is checked, not the mock.
 *
 * Fails on revert: put `rsvpGoingCount: 0` back and the count is 0 (not 4),
 * and the failed read is 0 (not null).
 */

import { beforeEach, describe, expect, jest, test } from "@jest/globals";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fromMock = jest.fn() as any;

jest.mock("../supabase", () => ({
  supabase: {
    from: (table: string) => fromMock(table),
  },
}));

jest.mock("../appsFlyerService", () => ({
  logAppsFlyerEvent: jest.fn(),
}));

import { fetchBusinessEventById } from "../businessEvents";

type RsvpRow = {
  event_id: string;
  rsvp_status: string;
  approval_status: string;
  plus_count: number | null;
};

const eventsChain = (eventType: string) => {
  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: () =>
      Promise.resolve({
        data: { id: "rsvp-1", event_type: eventType, rsvp_approval_mode: "auto" },
        error: null,
      }),
  };
  return chain;
};

const viewChain = () => {
  const chain = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: () =>
      Promise.resolve({
        data: {
          id: "rsvp-1",
          brand_id: "brand-1",
          brand_slug: "brand",
          title: "House Party",
          slug: "house-party",
          status: "scheduled",
          visibility: "public",
          timezone: "America/New_York",
          created_at: "2026-12-01T11:00:00.000Z",
          updated_at: "2026-12-01T12:00:00.000Z",
          published_at: "2026-12-01T12:00:00.000Z",
        },
        error: null,
      }),
  };
  return chain;
};

const ticketsChain = () => {
  const chain = {
    select: () => chain,
    eq: () => chain,
    is: () => chain,
    order: () => Promise.resolve({ data: [], error: null }),
  };
  return chain;
};

/** An event_rsvps read that applies .eq filters and the .range page. */
const rsvpTable = (rows: RsvpRow[], pages: Array<[number, number]>) => {
  const filters: Array<[string, unknown]> = [];
  const chain = {
    select: () => chain,
    eq: (col: string, val: unknown) => {
      filters.push([col, val]);
      return chain;
    },
    order: () => chain,
    range: (from: number, to: number) => {
      pages.push([from, to]);
      const matched = rows.filter((r) =>
        filters.every(([c, v]) => (r as Record<string, unknown>)[c] === v),
      );
      return Promise.resolve({
        data: matched.slice(from, to + 1).map((r) => ({ plus_count: r.plus_count })),
        error: null,
      });
    },
  };
  return chain;
};

const wire = (
  eventType: string,
  rsvp: () => unknown,
): void => {
  fromMock.mockImplementation((table: string) => {
    if (table === "events") return eventsChain(eventType);
    if (table === "business_management_events_view") return viewChain();
    if (table === "ticket_types") return ticketsChain();
    if (table === "event_rsvps") return rsvp();
    throw new Error(`Unexpected table: ${table}`);
  });
};

beforeEach(() => {
  fromMock.mockReset();
});

describe("#4832 — fetchBusinessEventById RSVP going count", () => {
  test("counts going + approved guests with their plus-ones; skips pending and not-going", async () => {
    const rows: RsvpRow[] = [
      { event_id: "rsvp-1", rsvp_status: "going", approval_status: "approved", plus_count: 0 },
      { event_id: "rsvp-1", rsvp_status: "going", approval_status: "approved", plus_count: 2 },
      { event_id: "rsvp-1", rsvp_status: "going", approval_status: "pending", plus_count: 1 },
      { event_id: "rsvp-1", rsvp_status: "not_going", approval_status: "approved", plus_count: 0 },
    ];
    const pages: Array<[number, number]> = [];
    wire("rsvp", () => rsvpTable(rows, pages));

    const detail = await fetchBusinessEventById("rsvp-1");

    // 1 + (1 + 2) = 4
    expect(detail?.event.rsvpGoingCount).toBe(4);
  });

  test("reads past the 1000-row page cap", async () => {
    const rows: RsvpRow[] = Array.from({ length: 1001 }, () => ({
      event_id: "rsvp-1",
      rsvp_status: "going",
      approval_status: "approved",
      plus_count: 0,
    }));
    const pages: Array<[number, number]> = [];
    wire("rsvp", () => rsvpTable(rows, pages));

    const detail = await fetchBusinessEventById("rsvp-1");

    expect(detail?.event.rsvpGoingCount).toBe(1001);
    expect(pages).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  test("a failed count read is unknown (null), not a false 0", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    wire("rsvp", () => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        range: () =>
          Promise.resolve({
            data: null,
            error: { code: "42501", message: "permission denied" },
          }),
      };
      return chain;
    });

    const detail = await fetchBusinessEventById("rsvp-1");

    expect(detail).not.toBeNull();
    expect(detail?.event.rsvpGoingCount).toBeNull();
    warn.mockRestore();
  });

  test("a non-RSVP event does not read event_rsvps and keeps 0", async () => {
    let rsvpReads = 0;
    wire("event", () => {
      rsvpReads += 1;
      return rsvpTable([], []);
    });

    const detail = await fetchBusinessEventById("rsvp-1");

    expect(rsvpReads).toBe(0);
    expect(detail?.event.rsvpGoingCount).toBe(0);
  });
});
