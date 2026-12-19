/* eslint-disable import/first -- supabase must be mocked before importing the service. */
/**
 * issue #4943 — the Host order list reads biz_event_orders_page (brand access
 * checked once on the server) instead of the per-row row-security select.
 *
 *   RPC       the list comes from the RPC with no orders select at all, and its
 *             rows map exactly like the old select's rows did.
 *   PAGES     a full page (200) asks for the next page with the last row's
 *             (created_at, id) as the cursor; a short page stops; every page
 *             is kept in order.
 *   FALLBACK  only PGRST202 on the FIRST page (migration not applied yet)
 *             falls back to the old select; that is reported.
 *   ERRORS    any other error is thrown (no silent empty or short list),
 *             including PGRST202 on a later page.
 *   OVERFLOW  more than EVENT_ORDERS_MAX_PAGES full pages throws rather than
 *             returning a truncated list.
 *   EMPTY     zero rows (not a member, or no orders) is an empty list.
 *
 * FAILS-ON-REVERT: point fetchEventOrders back at the select (RPC red), drop
 * the cursor (PAGES red), or fall back on every error (ERRORS red).
 */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

type RpcResult = {
  data: unknown;
  error: { code?: string; message: string } | null;
};
const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
const rpcResults: RpcResult[] = [];
const selects: string[] = [];
const selectResults: RpcResult[] = [];
const mockReport = jest.fn();

jest.mock("../supabase", () => ({
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return Promise.resolve(rpcResults.shift() ?? { data: [], error: null });
    },
    from: () => {
      const chain = {
        select: (text: string) => {
          selects.push(text);
          return chain;
        },
        eq: () => chain,
        order: () =>
          Promise.resolve(selectResults.shift() ?? { data: [], error: null }),
      };
      return chain;
    },
  },
}));
jest.mock("../../diagnostics/reportNonFatal", () => ({
  reportNonFatal: (...args: unknown[]) => mockReport(...args),
}));

import {
  EVENT_ORDERS_MAX_PAGES,
  EVENT_ORDERS_PAGE_RPC,
  EVENT_ORDERS_PAGE_SIZE,
  fetchEventOrders,
  mapEventOrderRows,
  type OrderRow,
} from "../eventOrdersService";

const orderRow = (
  n: number,
  createdAt = `2026-12-01T10:00:${String(n % 60).padStart(2, "0")}.000000+00:00`,
): OrderRow => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  event_id: "ev-1",
  buyer_email: `b${n}@mingla.test`,
  buyer_name: `Buyer ${n}`,
  buyer_phone_e164: "+447700904943",
  buyer_phone: null,
  total_cents: 1000,
  currency: "GBP",
  payment_method: "online_card",
  payment_status: "partial_refund",
  confirmed_at: createdAt,
  created_at: createdAt,
  cancelled_at: null,
  cancelled_by: null,
  cancellation_reason: null,
  refunded_amount_cents: 500,
  stripe_application_fee_amount_cents: null,
  pricing_breakdown: null,
  source: "online_checkout",
  ticket_type_links: { label: "Friends list" },
  experience_meeting_points: null,
  events: { brand_id: "brand-1" },
  tickets: [
    {
      id: `t-${n}`,
      ticket_type_id: "tt-1",
      admits_count: 1,
      status: "valid",
      used_at: null,
      ticket_event_dates: [{ event_date_id: "d-1" }],
    },
  ],
  order_line_items: [
    {
      id: `li-${n}`,
      ticket_type_id: "tt-1",
      quantity: 2,
      unit_price_cents: 500,
      total_cents: 1000,
      ticket_types: { name: "Standard", is_free: false },
    },
  ],
  refunds: [
    {
      id: `r-${n}`,
      amount_cents: 500,
      currency: "GBP",
      reason: "Buyer could not come",
      status: "succeeded",
      processed_at: createdAt,
      created_at: createdAt,
      stripe_refund_id: null,
      application_fee_refunded_cents: 0,
      application_fee_refund_status: "not_applicable",
      refund_line_items: [
        {
          order_line_item_id: `li-${n}`,
          ticket_type_id: "tt-1",
          quantity: 1,
          amount_cents: 500,
        },
      ],
    },
  ],
});
const page = (rows: OrderRow[]): RpcResult => ({
  data: rows.map((row) => ({ order_row: row })),
  error: null,
});

describe("#4943 the Host order list reads biz_event_orders_page", () => {
  beforeEach(() => {
    rpcCalls.length = 0;
    rpcResults.length = 0;
    selects.length = 0;
    selectResults.length = 0;
    mockReport.mockClear();
  });

  test("RPC: one short page, no select, same mapping as the old rows", async () => {
    const rows = [orderRow(2), orderRow(1)];
    rpcResults.push(page(rows));
    const orders = await fetchEventOrders("ev-1");
    expect(selects).toHaveLength(0);
    expect(rpcCalls).toEqual([
      {
        name: EVENT_ORDERS_PAGE_RPC,
        args: {
          p_event_id: "ev-1",
          p_limit: EVENT_ORDERS_PAGE_SIZE,
          p_before_created_at: null,
          p_before_id: null,
        },
      },
    ]);
    expect(orders).toEqual(mapEventOrderRows(rows));
    expect(orders[0]?.refunds).toHaveLength(1);
    expect(orders[0]?.lines[0]?.refundedQuantity).toBe(1);
    expect(orders[0]?.viaLinkLabel).toBe("Friends list");
    expect(orders[0]?.ticketDays?.[0]?.eventDateIds).toEqual(["d-1"]);
    expect(orders[0]?.brandId).toBe("brand-1");
  });

  test("PAGES: a full page asks for the next one with the last row as cursor", async () => {
    const first = Array.from({ length: EVENT_ORDERS_PAGE_SIZE }, (_, i) =>
      orderRow(1000 - i),
    );
    const second = [orderRow(5), orderRow(4)];
    rpcResults.push(page(first), page(second));
    const orders = await fetchEventOrders("ev-1");
    expect(rpcCalls).toHaveLength(2);
    const last = first[first.length - 1];
    expect(rpcCalls[1]?.args).toEqual({
      p_event_id: "ev-1",
      p_limit: EVENT_ORDERS_PAGE_SIZE,
      p_before_created_at: last?.created_at,
      p_before_id: last?.id,
    });
    expect(orders.map((o) => o.id)).toEqual(
      [...first, ...second].map((row) => row.id),
    );
  });

  test("PAGES: an exactly-full last page ends on the following empty page", async () => {
    const first = Array.from({ length: EVENT_ORDERS_PAGE_SIZE }, (_, i) =>
      orderRow(i + 1),
    );
    rpcResults.push(page(first), page([]));
    const orders = await fetchEventOrders("ev-1");
    expect(rpcCalls).toHaveLength(2);
    expect(orders).toHaveLength(EVENT_ORDERS_PAGE_SIZE);
  });

  test("FALLBACK: PGRST202 on the first page reads the old select and reports it", async () => {
    rpcResults.push({
      data: null,
      error: { code: "PGRST202", message: "Could not find the function" },
    });
    selectResults.push({ data: [orderRow(1)], error: null });
    const orders = await fetchEventOrders("ev-1");
    expect(orders).toHaveLength(1);
    expect(selects).toHaveLength(1);
    expect(selects[0]).toContain("refund_line_items");
    expect(mockReport).toHaveBeenCalledWith(
      "event-orders.page-rpc-missing",
      expect.any(Error),
      { feature: "event-orders", eventId: "ev-1" },
    );
  });

  test("ERRORS: any other RPC error is thrown, never a silent fallback", async () => {
    rpcResults.push({
      data: null,
      error: {
        code: "57014",
        message: "canceling statement due to statement timeout",
      },
    });
    await expect(fetchEventOrders("ev-1")).rejects.toMatchObject({
      code: "57014",
    });
    expect(selects).toHaveLength(0);
  });

  test("ERRORS: PGRST202 on a later page is thrown (no half list from two sources)", async () => {
    const first = Array.from({ length: EVENT_ORDERS_PAGE_SIZE }, (_, i) =>
      orderRow(i + 1),
    );
    rpcResults.push(page(first), {
      data: null,
      error: { code: "PGRST202", message: "gone" },
    });
    await expect(fetchEventOrders("ev-1")).rejects.toMatchObject({
      code: "PGRST202",
    });
    expect(selects).toHaveLength(0);
  });

  test("OVERFLOW: more full pages than the cap throws instead of truncating", async () => {
    const full = Array.from({ length: EVENT_ORDERS_PAGE_SIZE }, (_, i) =>
      orderRow(i + 1),
    );
    for (let i = 0; i < EVENT_ORDERS_MAX_PAGES; i += 1)
      rpcResults.push(page(full));
    await expect(fetchEventOrders("ev-1")).rejects.toThrow(
      "event_orders_page_overflow",
    );
    expect(rpcCalls).toHaveLength(EVENT_ORDERS_MAX_PAGES);
  });

  test("EMPTY: zero rows is an empty list (non-members get zero rows)", async () => {
    rpcResults.push({ data: [], error: null });
    await expect(fetchEventOrders("ev-1")).resolves.toEqual([]);
    rpcResults.push({ data: null, error: null });
    await expect(fetchEventOrders("ev-1")).resolves.toEqual([]);
  });
});
