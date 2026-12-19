/* eslint-disable import/first -- supabase must be mocked before importing the service. */
/**
 * issue #3281 3e rework (tester P2-2, release order) — the orders list still
 * loads when the web runs before the 3e migration has created
 * experience_meeting_points.
 *
 *   FALLBACK  PostgREST refuses the embed (PGRST200 naming the table): the list
 *             is read again without it and loads, with no meeting points.
 *   NORMAL    with the table there, one read carries the embed.
 *   OTHER     any other error is still thrown (no silent empty list).
 *
 * FAILS-ON-REVERT: drop the `meetingPointEmbedMissing(error)` retry in
 * fetchEventOrders (FALLBACK red).
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

type Result = { data: unknown; error: { code?: string; message: string; details?: string } | null };
const selects: string[] = [];
const mockResults: Result[] = [];

jest.mock("../supabase", () => ({
  supabase: {
    // #4943: the list reads biz_event_orders_page first; these cases cover the
    // pre-migration select it falls back to when the RPC is not there yet.
    rpc: () => Promise.resolve({ data: null, error: { code: "PGRST202", message: "missing" } }),
    from: () => {
      const chain = {
        select: (text: string) => {
          selects.push(text);
          return chain;
        },
        eq: () => chain,
        order: () => Promise.resolve(mockResults.shift() ?? { data: [], error: null }),
      };
      return chain;
    },
  },
}));
jest.mock("../../diagnostics/reportNonFatal", () => ({ reportNonFatal: jest.fn() }));

import { fetchEventOrders, meetingPointEmbedMissing } from "../eventOrdersService";

const MISSING: Result = {
  data: null,
  error: {
    code: "PGRST200",
    message: "Could not find a relationship between 'orders' and 'experience_meeting_points' in the schema cache",
    details: "Searched for a foreign key relationship between 'orders' and 'experience_meeting_points'",
  },
};

describe("#3281 3e the orders list loads before the meeting point migration", () => {
  beforeEach(() => {
    selects.length = 0;
    mockResults.length = 0;
  });

  test("FALLBACK: a missing meeting point table re-reads without it", async () => {
    mockResults.push(MISSING, { data: [], error: null });
    await expect(fetchEventOrders("ev-1")).resolves.toEqual([]);
    expect(selects).toHaveLength(2);
    expect(selects[0]).toContain("experience_meeting_points ( meeting_point, sent_at, revision )");
    expect(selects[1]).not.toContain("experience_meeting_points");
    expect(selects[1]).toContain("refund_line_items");
    expect(selects[1]).toContain("booked_start_at");
  });

  test("NORMAL: one read carries the embed", async () => {
    mockResults.push({ data: [], error: null });
    await expect(fetchEventOrders("ev-1")).resolves.toEqual([]);
    expect(selects).toHaveLength(1);
    expect(selects[0]).toContain("experience_meeting_points ( meeting_point, sent_at, revision )");
  });

  test("OTHER: any other error is thrown", async () => {
    mockResults.push({ data: null, error: { code: "42501", message: "permission denied" } });
    await expect(fetchEventOrders("ev-1")).rejects.toMatchObject({ code: "42501" });
    expect(selects).toHaveLength(1);
    expect(meetingPointEmbedMissing({ code: "PGRST200", message: "between 'orders' and 'refunds'" })).toBe(false);
    expect(meetingPointEmbedMissing(null)).toBe(false);
  });
});
