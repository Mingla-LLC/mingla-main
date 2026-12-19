/**
 * #4928 — Home's lifetime revenue (brand_get_payout_screen) now counts a sale
 * the moment it is paid, so the shared orders feed refreshes the payout-screen
 * read of the brand whose event sold — and only that one, with exact matching.
 *
 *   PS-1  one order change on the brand's event -> 1 payout-screen read
 *   PS-2  another brand's payout screen is not re-read
 *   PS-3  a key nested under the payout-screen key is not re-read (exact)
 *
 * Fails on revert: drop the payoutScreen invalidate from ordersFeed flush and
 * PS-1 reads 0.
 */

import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { window?: unknown }).window ??= globalThis;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { QueryClient, QueryClientProvider, QueryObserver } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => { unmount: () => void };
  act: (callback: () => Promise<void> | void) => Promise<void> | void;
};

const ACC = "48880000-0000-4000-8000-0000000000a1";
const BRAND = "48880000-0000-4000-8000-0000000000b1";
const EVENT = "48880000-0000-4000-8000-0000000000e1";

const getBrands = jest.fn(async () => [{ id: BRAND }]);
const getBrand = jest.fn(async () => ({ id: BRAND }));

jest.mock("../../services/supabase", () => ({
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  supabase: require("./issue4888Harness").fakeSupabase,
}));
jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "48880000-0000-4000-8000-0000000000a1" } }),
}));
jest.mock("../../services/brandsService", () => ({
  BrandsAuthSessionNotAttachedError: class BrandsAuthSessionNotAttachedError extends Error {},
  getBrands: (...a: unknown[]) => (getBrands as (...x: unknown[]) => unknown)(...a),
  getBrand: (...a: unknown[]) => (getBrand as (...x: unknown[]) => unknown)(...a),
  // #4888 B2 — the brand's one live event.
  getOrdersFeedEvents: async () => [
    { eventId: "48880000-0000-4000-8000-0000000000e1", brandId: "48880000-0000-4000-8000-0000000000b1" },
  ],
}));
jest.mock("../../diagnostics/sentry", () => ({ captureException: () => undefined }));

import { emitOrderChange, resetRealtime } from "./issue4888Harness";
import { useBrand, useBrands } from "../../hooks/useBrands";
import { brandKeys } from "../../hooks/brandKeys";
import { businessRecentKeys } from "../../services/businessRecentKeys";
import { queryClient as appQueryClient } from "../../config/queryClient";
import { __resetOrdersFeedsForTests, ORDERS_FEED_FLUSH_MS } from "../ordersFeed";

function Home(): null {
  useBrands(ACC);
  useBrand(BRAND);
  return null;
}

const OTHER = "48880000-0000-4000-8000-0000000000b2";

const tick = async (ms: number): Promise<void> => {
  await TestRenderer.act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};

const runs = { mine: 0, other: 0, nested: 0, recent: 0, recentOther: 0 };

const makeClient = (): InstanceType<typeof QueryClient> => {
  const client = new QueryClient({ defaultOptions: appQueryClient.getDefaultOptions() });
  for (const [key, bump] of [
    [brandKeys.payoutScreen(BRAND), () => { runs.mine++; }],
    [brandKeys.payoutScreen(OTHER), () => { runs.other++; }],
    [[...brandKeys.payoutScreen(BRAND), "nested"], () => { runs.nested++; }],
    // #4928 PS-4 — Home > Recent pages (hydrated tiles carry each item's sales).
    [businessRecentKeys.page(ACC, BRAND, 1, "c"), () => { runs.recent++; }],
    [businessRecentKeys.page(ACC, OTHER, 1, "c"), () => { runs.recentOther++; }],
  ] as const) {
    new QueryObserver(client, {
      queryKey: [...key],
      queryFn: async () => { bump(); return { ok: true }; },
      staleTime: 5 * 60_000,
    }).subscribe(() => undefined);
  }
  return client;
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  resetRealtime();
  __resetOrdersFeedsForTests();
  getBrands.mockClear();
  getBrand.mockClear();
  runs.mine = 0;
  runs.other = 0;
  runs.nested = 0;
  runs.recent = 0;
  runs.recentOther = 0;
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("#4928 an order change refreshes the brand's lifetime revenue", () => {
  test("PS-1/PS-2/PS-3: the touched brand's payout screen re-reads once, exact, no other brand", async () => {
    const client = makeClient();
    let tree!: { unmount: () => void };
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        React.createElement(QueryClientProvider, { client }, React.createElement(Home)),
      );
    });
    await tick(1_000);
    const base = { ...runs };
    expect(base.mine).toBe(1);

    expect(emitOrderChange(EVENT)).toBe(1);
    await tick(ORDERS_FEED_FLUSH_MS + 1_000);

    expect(runs.mine - base.mine).toBe(1); // PS-1
    expect(runs.other - base.other).toBe(0); // PS-2
    expect(runs.nested - base.nested).toBe(0); // PS-3
    expect(runs.recent - base.recent).toBe(1); // PS-4 the touched brand's Recent pages
    expect(runs.recentOther - base.recentOther).toBe(0); // PS-4 not another brand's

    await TestRenderer.act(async () => tree.unmount());
    client.clear();
  });
});
