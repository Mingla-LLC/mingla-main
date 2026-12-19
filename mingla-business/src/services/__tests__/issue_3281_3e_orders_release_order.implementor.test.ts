/* eslint-disable import/first -- supabase must be mocked before importing the service. */
/**
 * issue #3281 3e — the orders list carries each order's meeting point.
 *
 * #4943: the list reads biz_event_orders_page, whose SQL embeds
 * experience_meeting_points (that migration ships before the function, so the
 * old "table missing" retry is gone with the old select).
 *
 *   MEETING   an order row with a meeting point maps to order.meetingPoint.
 *   NONE      a null embed maps to no meeting point.
 *   ERRORS    any read error is thrown (no silent empty list, no second read).
 *
 * FAILS-ON-REVERT: drop meetingPointFromRow from mapEventOrderRows (MEETING red).
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

type Result = {
  data: unknown;
  error: { code?: string; message: string } | null;
};
const rpcNames: string[] = [];
const mockResults: Result[] = [];

jest.mock("../supabase", () => ({
  supabase: {
    rpc: (name: string) => {
      rpcNames.push(name);
      return Promise.resolve(mockResults.shift() ?? { data: [], error: null });
    },
  },
}));
jest.mock("../../diagnostics/reportNonFatal", () => ({
  reportNonFatal: jest.fn(),
}));

import { fetchEventOrders, type OrderRow } from "../eventOrdersService";

const row = (
  meeting: OrderRow["experience_meeting_points"],
): { order_row: OrderRow } => ({
  order_row: {
    id: "o-1",
    event_id: "ev-1",
    buyer_email: "b@mingla.test",
    buyer_name: "Ada",
    buyer_phone_e164: "+447700904943",
    buyer_phone: null,
    total_cents: 0,
    currency: null,
    payment_method: "free",
    payment_status: "paid",
    confirmed_at: "2026-12-01T10:00:00+00:00",
    created_at: "2026-12-01T10:00:00+00:00",
    cancelled_at: null,
    cancelled_by: null,
    cancellation_reason: null,
    refunded_amount_cents: 0,
    stripe_application_fee_amount_cents: null,
    pricing_breakdown: null,
    experience_meeting_points: meeting,
    events: { brand_id: "brand-1" },
    order_line_items: [],
    refunds: [],
  },
});

describe("#3281 3e the orders list carries the meeting point", () => {
  beforeEach(() => {
    rpcNames.length = 0;
    mockResults.length = 0;
  });

  test("MEETING: the embedded meeting point maps onto the order", async () => {
    mockResults.push({
      data: [
        row({
          meeting_point: "North gate",
          sent_at: "2026-12-03T09:00:00+00:00",
          revision: 2,
        }),
      ],
      error: null,
    });
    const [order] = await fetchEventOrders("ev-1");
    expect(rpcNames).toEqual(["biz_event_orders_page"]);
    expect(order?.meetingPoint).toEqual({
      text: "North gate",
      sentAt: "2026-12-03T09:00:00+00:00",
      revision: 2,
    });
  });

  test("NONE: no meeting point embed, no meeting point", async () => {
    mockResults.push({ data: [row(null)], error: null });
    const [order] = await fetchEventOrders("ev-1");
    expect(order?.meetingPoint).toBeUndefined();
  });

  test("ERRORS: a read error is thrown, with no second read", async () => {
    mockResults.push({
      data: null,
      error: { code: "42501", message: "permission denied" },
    });
    await expect(fetchEventOrders("ev-1")).rejects.toMatchObject({
      code: "42501",
    });
    expect(rpcNames).toHaveLength(1);
  });
});
