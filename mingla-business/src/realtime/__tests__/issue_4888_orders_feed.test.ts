/**
 * #4888 — happy path: Home's hooks share ONE throttled orders feed.
 *
 * Mounts the real useBrands (x11) and useBrand (x6) hooks the way Host Home
 * does, plus the brand readiness read and one live event's orders read on the
 * same QueryClient. Only Supabase, auth and the brand service network calls
 * are faked (see issue4888Harness.ts).
 *
 *   SC-1  one Home mount opens exactly 1 orders channel per account
 *   SC-2  one change -> 1 run each of list, detail and event orders
 *   SC-3  an order change causes 0 brand_readiness reads
 *   SC-5  remounting Home 10 times leaves 1 live channel, no new channel name
 *
 * Fails on revert: restore the per-hook channels (A1) and SC-1/SC-5 go red;
 * drop the 5 s throttle or `exact: true` (A2) and SC-2/SC-3 go red.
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

import { emitOrderChange, liveTableChannels, realtime, resetRealtime } from "./issue4888Harness";
import { useBrand, useBrands } from "../../hooks/useBrands";
import { brandReadinessKeys } from "../../hooks/brandReadinessKeys";
import { eventOrdersKeys } from "../../hooks/useEventOrders";
import { queryClient as appQueryClient } from "../../config/queryClient";
import { __resetOrdersFeedsForTests, ORDERS_FEED_FLUSH_MS } from "../ordersFeed";

const USE_BRANDS_MOUNTS = 11;
const USE_BRAND_MOUNTS = 6;

function Home(): null {
  for (let i = 0; i < USE_BRANDS_MOUNTS; i++) useBrands(ACC); // eslint-disable-line react-hooks/rules-of-hooks
  for (let i = 0; i < USE_BRAND_MOUNTS; i++) useBrand(BRAND); // eslint-disable-line react-hooks/rules-of-hooks
  return null;
}

const tick = async (ms: number): Promise<void> => {
  await TestRenderer.act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};

let readinessRuns = 0;
let eventOrdersRuns = 0;

const makeClient = (): InstanceType<typeof QueryClient> => {
  const client = new QueryClient({ defaultOptions: appQueryClient.getDefaultOptions() });
  // The setup checklist (nested under brandKeys.detail) and one live event card.
  for (const [key, fn, staleTime] of [
    [brandReadinessKeys.detail(BRAND, null), () => { readinessRuns++; return { ok: true }; }, 30_000],
    [brandReadinessKeys.detail(BRAND, "brand_setup"), () => { readinessRuns++; return { ok: true }; }, 0],
    [eventOrdersKeys.detail(EVENT), () => { eventOrdersRuns++; return []; }, 15_000],
  ] as const) {
    new QueryObserver(client, { queryKey: [...key], queryFn: async () => fn(), staleTime }).subscribe(() => undefined);
  }
  return client;
};

beforeEach(() => {
  jest.useFakeTimers();
  // react-test-renderer prints a deprecation notice on every create().
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  resetRealtime();
  __resetOrdersFeedsForTests();
  getBrands.mockClear();
  getBrand.mockClear();
  readinessRuns = 0;
  eventOrdersRuns = 0;
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("#4888 Home shares one throttled orders feed", () => {
  test("SC-1/SC-2/SC-3: 17 hooks, 1 channel; 1 change -> 1 run per key, 0 readiness", async () => {
    const client = makeClient();
    let tree!: { unmount: () => void };
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        React.createElement(QueryClientProvider, { client }, React.createElement(Home)),
      );
    });
    await tick(1_000);

    // SC-1
    expect(realtime.channelCalls).toEqual([`feed:orders-feed:${ACC}`]);
    expect(liveTableChannels("orders")).toHaveLength(1);

    const base = {
      list: getBrands.mock.calls.length,
      detail: getBrand.mock.calls.length,
      readiness: readinessRuns,
      eventOrders: eventOrdersRuns,
    };

    expect(emitOrderChange(EVENT)).toBe(1); // delivered once, not 17 times
    await tick(ORDERS_FEED_FLUSH_MS + 1_000);

    // SC-2
    expect(getBrands.mock.calls.length - base.list).toBe(1);
    expect(getBrand.mock.calls.length - base.detail).toBe(1);
    expect(eventOrdersRuns - base.eventOrders).toBe(1);
    // SC-3
    expect(readinessRuns - base.readiness).toBe(0);

    await TestRenderer.act(async () => tree.unmount());
    client.clear();
  });

  test("the first change lands within 5 s, not before it is collected", async () => {
    const client = makeClient();
    let tree!: { unmount: () => void };
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        React.createElement(QueryClientProvider, { client }, React.createElement(Home)),
      );
    });
    await tick(1_000);
    const before = getBrands.mock.calls.length;
    emitOrderChange(EVENT);
    await tick(10);
    expect(getBrands.mock.calls.length).toBe(before); // collected, not yet flushed
    await tick(ORDERS_FEED_FLUSH_MS);
    expect(getBrands.mock.calls.length).toBe(before + 1);
    await TestRenderer.act(async () => tree.unmount());
    client.clear();
  });

  test("SC-5: remounting Home 10 times leaves 1 live channel and no new name", async () => {
    const client = makeClient();
    for (let i = 0; i < 10; i++) {
      let tree!: { unmount: () => void };
      await TestRenderer.act(async () => {
        tree = TestRenderer.create(
          React.createElement(QueryClientProvider, { client }, React.createElement(Home)),
        );
      });
      await tick(50);
      await TestRenderer.act(async () => tree.unmount());
      await tick(50);
    }
    await TestRenderer.act(async () => {
      TestRenderer.create(
        React.createElement(QueryClientProvider, { client }, React.createElement(Home)),
      );
    });
    await tick(1_000);
    expect(liveTableChannels("orders")).toHaveLength(1);
    expect(new Set(realtime.channelCalls)).toEqual(new Set([`feed:orders-feed:${ACC}`]));
    // And it still delivers: a change reaches the remounted Home.
    const before = getBrands.mock.calls.length;
    emitOrderChange(EVENT);
    await tick(ORDERS_FEED_FLUSH_MS + 1_000);
    expect(getBrands.mock.calls.length).toBe(before + 1);
    client.clear();
  });
});
