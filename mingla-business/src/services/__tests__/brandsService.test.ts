/* eslint-disable import/first */
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const mockFrom = jest.fn();
// #4888 — brand totals come from the biz_brand_sales_stats RPC.
const mockRpc = jest.fn();

jest.mock("../supabase", () => ({
  supabase: {
    from: (...args: unknown[]) => mockFrom(...args),
    rpc: (...args: unknown[]) => mockRpc(...args),
    // #1062 [biz-jest-residual-burndown] Wave 1 / B3c [TEST-MOD-APPROVED ORCH-1062] —
    // getBrands precheck-reads supabase.auth.getSession() (META-ORCH-1232/1235) and
    // throws without a session, so the mock needs `auth`. Sourced from the shared
    // supabaseMock (defaults signed-in). Plumbing only.
    auth: require("./__helpers__/supabaseMock").createSupabaseAuthMock(),
  },
}));

// appsFlyerService transitively imports react-native — stub it for Node tests.
jest.mock("../appsFlyerService", () => ({
  logAppsFlyerEvent: jest.fn(),
}));

import {
  aggregateBrandStatsByBrandIds,
  getBrands,
} from "../brandsService";
// #1062 [biz-jest-residual-burndown] Wave 1 / B3c — shared chainable supabase mock.
import { createChainableQuery } from "./__helpers__/supabaseMock";
import type { BrandRow } from "../brandMapping";

const brandRow = (id: string, name: string): BrandRow => ({
  id,
  account_id: "account-1",
  name,
  slug: name.toLowerCase().replace(/\s+/g, "-"),
  description: null,
  profile_photo_url: null,
  contact_email: null,
  contact_phone: null,
  social_links: {},
  custom_links: [],
  display_attendee_count: true,
  tax_settings: {},
  default_currency: "GBP",
  stripe_connect_id: null,
  stripe_payouts_enabled: false,
  stripe_charges_enabled: false,
  address: null,
  cover_hue: 25,
  cover_media_url: null,
  cover_media_type: null,
  profile_photo_type: null,
  created_at: "2026-05-09T00:00:00.000Z",
  updated_at: "2026-05-09T00:00:00.000Z",
  deleted_at: null,
});

// #1062 [biz-jest-residual-burndown] Wave 1 / B3c [TEST-MOD-APPROVED ORCH-1062] —
// getBrands sources the brand list from brand_team_members (empty in these cases) +
// the META-ORCH-1232 H2 owner-union backstop from("brands"), whose chain ends on
// `.is("deleted_at", null)` (NOT `.order`). Use the shared chainable mock so the
// owner-union read resolves the brands regardless of the terminal method. No test
// asserts spies on this query; the event/order-query spies below are unchanged.
const brandsQuery = (result: { data: BrandRow[]; error: Error | null }) =>
  createChainableQuery(result);

const eventsQuery = (
  result: { data: { brand_id: string | null }[]; error: Error | null },
) => {
  const builder = {
    select: jest.fn(() => builder),
    in: jest.fn(() => builder),
    is: jest.fn(() => Promise.resolve(result)),
  };
  return builder;
};

// #4888 — one row per (brand, currency) from public.biz_brand_sales_stats.
interface SalesStatsRow {
  brand_id: string | null;
  currency: string | null;
  rev_cents: number | string | null;
  rev7d_cents: number | string | null;
  attendees: number | string | null;
}

const salesStats = (data: SalesStatsRow[] | null, error: Error | null = null) =>
  mockRpc.mockImplementation(async (name: unknown) => {
    if (name !== "biz_brand_sales_stats") throw new Error(`unexpected rpc ${String(name)}`);
    return { data, error };
  });

beforeEach(() => {
  mockFrom.mockReset();
  mockRpc.mockReset();
  salesStats([]);
});

describe("getBrands", () => {
  test("attaches accurate non-deleted event counts to each brand", async () => {
    const brandListQuery = brandsQuery({
      data: [brandRow("brand-1", "One"), brandRow("brand-2", "Two")],
      error: null,
    });
    const eventCountQuery = eventsQuery({
      data: [
        { brand_id: "brand-1" },
        { brand_id: "brand-1" },
        { brand_id: "brand-2" },
      ],
      error: null,
    });
    mockFrom.mockImplementation((table: unknown) => {
      // #1062 Wave 1 / B3c — getBrands reads brand_team_members (empty here) before the
      // owner-union from("brands"); route it so it does not throw. Plumbing only.
      if (table === "brand_team_members") return createChainableQuery({ data: [] });
      if (table === "brands") return brandListQuery;
      if (table === "events") return eventCountQuery;
      throw new Error(`unexpected table ${String(table)}`);
    });

    const brands = await getBrands("account-1");

    expect(brands.map((brand) => [brand.id, brand.stats.events])).toEqual([
      ["brand-1", 2],
      ["brand-2", 1],
    ]);
    expect(eventCountQuery.select).toHaveBeenCalledWith("brand_id");
    expect(eventCountQuery.in).toHaveBeenCalledWith("brand_id", [
      "brand-1",
      "brand-2",
    ]);
    expect(eventCountQuery.is).toHaveBeenCalledWith("deleted_at", null);
  });

  test("attaches real attendees + GMV from confirmed orders in default currency", async () => {
    const brandListQuery = brandsQuery({
      data: [brandRow("brand-1", "One")],
      error: null,
    });
    const eventCountQuery = eventsQuery({
      data: [{ brand_id: "brand-1" }],
      error: null,
    });
    // #4888 — the server sums: GBP paid 5000 + 7500 and partial refund 4000-1000
    // (2 + 3 + 1 attendees); a USD order (1 attendee) is a separate row.
    salesStats([
      { brand_id: "brand-1", currency: "GBP", rev_cents: 15500, rev7d_cents: 0, attendees: 6 },
      { brand_id: "brand-1", currency: "USD", rev_cents: 9999, rev7d_cents: 0, attendees: "1" },
    ]);
    mockFrom.mockImplementation((table: unknown) => {
      // #1062 Wave 1 / B3c — getBrands reads brand_team_members (empty here) before the
      // owner-union from("brands"); route it so it does not throw. Plumbing only.
      if (table === "brand_team_members") return createChainableQuery({ data: [] });
      if (table === "brands") return brandListQuery;
      if (table === "events") return eventCountQuery;
      throw new Error(`unexpected table ${String(table)}`);
    });

    const brands = await getBrands("account-1");
    expect(brands).toHaveLength(1);
    // Attendees: 6 + 1 = 7 (USD order still adds attendees, just not GMV)
    expect(brands[0].stats.attendees).toBe(7);
    // GMV in GBP: (5000 + 7500 + (4000 - 1000)) / 100 = 155
    expect(brands[0].stats.rev).toBe(155);
    expect(mockRpc).toHaveBeenCalledWith("biz_brand_sales_stats", {
      p_brand_ids: ["brand-1"],
    });
    // SC-6: no order rows are read for the tiles.
    expect(mockFrom).not.toHaveBeenCalledWith("orders");
  });

  test("does not query event counts when the account has no brands", async () => {
    const brandListQuery = brandsQuery({ data: [], error: null });
    mockFrom.mockImplementation((table: unknown) => {
      // #1062 Wave 1 / B3c — route brand_team_members (empty) before the owner-union
      // from("brands"). Plumbing only.
      if (table === "brand_team_members") return createChainableQuery({ data: [] });
      if (table === "brands") return brandListQuery;
      throw new Error(`unexpected table ${String(table)}`);
    });

    await expect(getBrands("account-1")).resolves.toEqual([]);
    // META-ORCH-1232 H2 — getBrands now runs TWO brand-source reads before it can
    // decide the account has zero brands: the brand_team_members membership read
    // AND the owner-union backstop `from("brands")`. Both empty here → it still
    // short-circuits BEFORE any events/orders count read, so the total from()
    // count is exactly 2 (was 1 pre-owner-union). Preserves the original intent:
    // no event-count query when there are no brands.
    expect(mockFrom).toHaveBeenCalledTimes(2);
  });
});

describe("aggregateBrandStatsByBrandIds (#4888: one server sum)", () => {
  test("returns zeroed buckets without querying when brandIds is empty", async () => {
    const result = await aggregateBrandStatsByBrandIds([]);
    expect(result.size).toBe(0);
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  test("one RPC for all brands, and zero order-row reads (SC-6)", async () => {
    salesStats([]);
    await aggregateBrandStatsByBrandIds(["brand-A", "brand-B"]);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith("biz_brand_sales_stats", {
      p_brand_ids: ["brand-A", "brand-B"],
    });
    expect(mockFrom).not.toHaveBeenCalled();
  });

  test("buckets attendees and revenue per brand across multiple brands", async () => {
    salesStats([
      { brand_id: "brand-A", currency: "GBP", rev_cents: 1000, rev7d_cents: 400, attendees: 3 },
      { brand_id: "brand-B", currency: "GBP", rev_cents: "2000", rev7d_cents: "0", attendees: "5" },
    ]);
    const result = await aggregateBrandStatsByBrandIds(["brand-A", "brand-B"]);
    expect(result.get("brand-A")?.attendees).toBe(3);
    expect(result.get("brand-A")?.revByCurrencyCents.get("GBP")).toBe(1000);
    expect(result.get("brand-A")?.rev7dByCurrencyCents.get("GBP")).toBe(400);
    expect(result.get("brand-B")?.attendees).toBe(5);
    expect(result.get("brand-B")?.revByCurrencyCents.get("GBP")).toBe(2000);
  });

  test("a no-currency row adds attendees only; currencies stay isolated", async () => {
    salesStats([
      { brand_id: "brand-A", currency: null, rev_cents: 0, rev7d_cents: 0, attendees: 4 },
      { brand_id: "brand-A", currency: "gbp ", rev_cents: 500, rev7d_cents: 500, attendees: 1 },
      { brand_id: "brand-A", currency: "NGN", rev_cents: 90000, rev7d_cents: 0, attendees: 2 },
    ]);
    const result = await aggregateBrandStatsByBrandIds(["brand-A"]);
    const a = result.get("brand-A");
    expect(a?.attendees).toBe(7);
    expect(a?.revByCurrencyCents.get("GBP")).toBe(500);
    expect(a?.rev7dByCurrencyCents.get("GBP")).toBe(500);
    expect(a?.revByCurrencyCents.get("NGN")).toBe(90000);
    expect(a?.rev7dByCurrencyCents.get("NGN")).toBe(0);
    expect(a?.revByCurrencyCents.size).toBe(2);
  });

  test("skips rows with null brand_id or unknown brandIds", async () => {
    salesStats([
      { brand_id: null, currency: "GBP", rev_cents: 1000, rev7d_cents: 0, attendees: 99 },
      { brand_id: "unrelated-brand", currency: "GBP", rev_cents: 1000, rev7d_cents: 0, attendees: 99 },
    ]);
    const result = await aggregateBrandStatsByBrandIds(["brand-A"]);
    expect(result.get("brand-A")?.attendees).toBe(0);
    expect(result.get("brand-A")?.revByCurrencyCents.size).toBe(0);
  });

  test("an RPC error surfaces (never a silent zero)", async () => {
    const boom = Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
    salesStats(null, boom);
    await expect(aggregateBrandStatsByBrandIds(["brand-A"])).rejects.toBe(boom);
  });
});
