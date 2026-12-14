/* eslint-disable import/first */
/**
 * #4832 — the RSVP dashboard reads the real going count.
 *
 * The store Host app showed "0 going" on an RSVP dashboard with 2 going guests:
 * the count fell back to fetchBusinessEventById's hard-coded 0. These tests run
 * the dashboard's own read against an in-memory event_rsvps table that honours
 * the .eq filters and the .range page, so the counting rule (going + approved,
 * 1 + plus_count each) is what is checked, not the mock.
 *
 * Fails on revert: without this module the dashboard has no real count source.
 */

import { beforeEach, describe, expect, jest, test } from "@jest/globals";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const fromMock = jest.fn() as any;

jest.mock("../supabase", () => ({
  supabase: {
    from: (table: string) => fromMock(table),
  },
}));

import { fetchRsvpGoingCount } from "../rsvpGoingCount";

type RsvpRow = {
  event_id: string;
  rsvp_status: string;
  approval_status: string;
  plus_count: number | null;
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

beforeEach(() => {
  fromMock.mockReset();
});

describe("#4832 — fetchRsvpGoingCount", () => {
  test("counts going + approved guests with their plus-ones; skips pending, not-going and other events", async () => {
    const rows: RsvpRow[] = [
      { event_id: "rsvp-1", rsvp_status: "going", approval_status: "approved", plus_count: 0 },
      { event_id: "rsvp-1", rsvp_status: "going", approval_status: "approved", plus_count: 2 },
      { event_id: "rsvp-1", rsvp_status: "going", approval_status: "pending", plus_count: 1 },
      { event_id: "rsvp-1", rsvp_status: "not_going", approval_status: "approved", plus_count: 0 },
      { event_id: "rsvp-2", rsvp_status: "going", approval_status: "approved", plus_count: 0 },
    ];
    const pages: Array<[number, number]> = [];
    fromMock.mockImplementation((table: string) => {
      expect(table).toBe("event_rsvps");
      return rsvpTable(rows, pages);
    });

    // 1 + (1 + 2) = 4
    await expect(fetchRsvpGoingCount("rsvp-1")).resolves.toBe(4);
  });

  test("reads past the 1000-row page cap", async () => {
    const rows: RsvpRow[] = Array.from({ length: 1001 }, () => ({
      event_id: "rsvp-1",
      rsvp_status: "going",
      approval_status: "approved",
      plus_count: 0,
    }));
    const pages: Array<[number, number]> = [];
    fromMock.mockImplementation(() => rsvpTable(rows, pages));

    await expect(fetchRsvpGoingCount("rsvp-1")).resolves.toBe(1001);
    expect(pages).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  test("a failed read throws (the screen shows could-not-load), never a false 0", async () => {
    fromMock.mockImplementation(() => {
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

    await expect(fetchRsvpGoingCount("rsvp-1")).rejects.toMatchObject({ code: "42501" });
  });
});
