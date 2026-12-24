/**
 * #4888 — adversarial: the order-reload storm Seth's Host Home hit.
 *
 * 50 order changes over 3 events inside 2 s, while every read hangs 8 s and
 * then fails with a Postgres statement timeout (57014). Then more changes
 * arrive while those reads are still in flight. Real useBrands (x11) and
 * useBrand (x6), the app's real QueryClient defaults, a fake realtime client.
 *
 * Must hold:
 *   - at most 2 queryFn runs per key (list, detail, each event's orders);
 *   - an in-flight read is never cancelled and restarted;
 *   - a 57014 is not retried (SC-4);
 *   - 0 brand_readiness reads;
 *   - after remount churn, the remaining subscribers still get changes.
 *
 * Fails on revert of A1 (per-hook channels), A2 (throttle / exact /
 * cancelRefetch:false) or A3 (57014 retried).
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

const ACC = "48880000-0000-4000-8000-0000000000a2";
const BRAND = "48880000-0000-4000-8000-0000000000b2";
const EVENTS = [
  "48880000-0000-4000-8000-0000000000e1",
  "48880000-0000-4000-8000-0000000000e2",
  "48880000-0000-4000-8000-0000000000e3",
];

let storm = false;
const runs = { list: 0, detail: 0, readiness: 0, events: new Map<string, number>() };
const hangThenTimeout = async <T>(value: T): Promise<T> => {
  if (!storm) return value;
  await new Promise((r) => setTimeout(r, 8_000));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  throw require("./issue4888Harness").statementTimeout();
};

jest.mock("../../services/supabase", () => ({
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  supabase: require("./issue4888Harness").fakeSupabase,
}));
jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "48880000-0000-4000-8000-0000000000a2" } }),
}));
jest.mock("../../services/brandsService", () => ({
  BrandsAuthSessionNotAttachedError: class BrandsAuthSessionNotAttachedError extends Error {},
  getBrands: async () => {
    runs.list += 1;
    return hangThenTimeout([{ id: "48880000-0000-4000-8000-0000000000b2" }]);
  },
  getBrand: async () => {
    runs.detail += 1;
    return hangThenTimeout({ id: "48880000-0000-4000-8000-0000000000b2" });
  },
  // #4888 B2 — the brand's three live events.
  getOrdersFeedEvents: async () =>
    ["e1", "e2", "e3"].map((n) => ({
      eventId: `48880000-0000-4000-8000-0000000000${n}`,
      brandId: "48880000-0000-4000-8000-0000000000b2",
    })),
}));
jest.mock("../../diagnostics/sentry", () => ({ captureException: () => undefined }));

import { emitOrderChange, realtime, resetRealtime } from "./issue4888Harness";
import { useBrand, useBrands } from "../../hooks/useBrands";
import { brandReadinessKeys } from "../../hooks/brandReadinessKeys";
import { eventOrdersKeys } from "../../hooks/useEventOrders";
import { queryClient as appQueryClient } from "../../config/queryClient";
import { __resetOrdersFeedsForTests } from "../ordersFeed";

function Home(): null {
  for (let i = 0; i < 11; i++) useBrands(ACC); // eslint-disable-line react-hooks/rules-of-hooks
  for (let i = 0; i < 6; i++) useBrand(BRAND); // eslint-disable-line react-hooks/rules-of-hooks
  return null;
}

const tick = async (ms: number): Promise<void> => {
  await TestRenderer.act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};

const snapshot = (): { list: number; detail: number; readiness: number; events: number[] } => ({
  list: runs.list,
  detail: runs.detail,
  readiness: runs.readiness,
  events: EVENTS.map((e) => runs.events.get(e) ?? 0),
});

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  resetRealtime();
  __resetOrdersFeedsForTests();
  storm = false;
  runs.list = 0;
  runs.detail = 0;
  runs.readiness = 0;
  runs.events.clear();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("#4888 storm: 50 changes, 3 events, every read hangs then times out", () => {
  test("<=2 runs per key, no in-flight restart, no 57014 retry, 0 readiness", async () => {
    const client = new QueryClient({ defaultOptions: appQueryClient.getDefaultOptions() });
    new QueryObserver(client, {
      queryKey: [...brandReadinessKeys.detail(BRAND, "brand_setup")],
      queryFn: async () => { runs.readiness += 1; return hangThenTimeout({}); },
      staleTime: 0,
    }).subscribe(() => undefined);
    for (const e of EVENTS) {
      new QueryObserver(client, {
        queryKey: [...eventOrdersKeys.detail(e)],
        queryFn: async () => { runs.events.set(e, (runs.events.get(e) ?? 0) + 1); return hangThenTimeout([]); },
        staleTime: 15_000,
      }).subscribe(() => undefined);
    }

    let tree!: { unmount: () => void };
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        React.createElement(QueryClientProvider, { client }, React.createElement(Home)),
      );
    });
    await tick(1_000);
    const base = snapshot();
    storm = true;

    // 50 changes across 3 events inside 2 s.
    for (let i = 0; i < 50; i++) {
      emitOrderChange(EVENTS[i % 3]);
      await tick(40);
    }
    // Reads started by the first flush are now hanging (8 s). More changes
    // land while they are in flight.
    await tick(5_000);
    for (let i = 0; i < 10; i++) {
      emitOrderChange(EVENTS[i % 3]);
      await tick(200);
    }
    // Let every hanging read fail with 57014 and any retry window pass.
    await tick(40_000);

    const after = snapshot();
    expect(after.list - base.list).toBeGreaterThanOrEqual(1);
    expect(after.list - base.list).toBeLessThanOrEqual(2);
    expect(after.detail - base.detail).toBeGreaterThanOrEqual(1);
    expect(after.detail - base.detail).toBeLessThanOrEqual(2);
    after.events.forEach((n, i) => {
      expect(n - base.events[i]).toBeGreaterThanOrEqual(1);
      expect(n - base.events[i]).toBeLessThanOrEqual(2);
    });
    // No in-flight restart: the second burst lands while the first flush's
    // reads still hang, so it joins them instead of cancelling + restarting.
    expect(after.list - base.list).toBe(1);
    expect(after.detail - base.detail).toBe(1);
    after.events.forEach((n, i) => expect(n - base.events[i]).toBe(1));
    // SC-3: the setup checklist is never reloaded by an order change.
    expect(after.readiness - base.readiness).toBe(0);
    // SC-1 still: one channel for the whole storm.
    expect(realtime.channelCalls).toHaveLength(1);

    await TestRenderer.act(async () => tree.unmount());
    client.clear();
  });

  test("a read that fails with 57014 is attempted once (SC-4)", async () => {
    const client = new QueryClient({ defaultOptions: appQueryClient.getDefaultOptions() });
    storm = true;
    let tree!: { unmount: () => void };
    await TestRenderer.act(async () => {
      tree = TestRenderer.create(
        React.createElement(QueryClientProvider, { client }, React.createElement(Home)),
      );
    });
    await tick(60_000);
    expect(runs.list).toBe(1);
    expect(runs.detail).toBe(1);
    await TestRenderer.act(async () => tree.unmount());
    client.clear();
  });

  test("after remount churn the remaining subscribers still get changes", async () => {
    const client = new QueryClient({ defaultOptions: appQueryClient.getDefaultOptions() });
    const mount = async (): Promise<{ unmount: () => void }> => {
      let t!: { unmount: () => void };
      await TestRenderer.act(async () => {
        t = TestRenderer.create(
          React.createElement(QueryClientProvider, { client }, React.createElement(Home)),
        );
      });
      return t;
    };
    const keeper = await mount();
    for (let i = 0; i < 5; i++) {
      const churn = await mount();
      await tick(10);
      await TestRenderer.act(async () => churn.unmount());
    }
    await tick(10_000); // past the release grace
    const before = runs.list;
    expect(emitOrderChange(EVENTS[0])).toBe(1);
    await tick(6_000);
    expect(runs.list).toBe(before + 1);
    expect(new Set(realtime.channelCalls)).toEqual(new Set([`feed:orders-feed:${ACC}`]));
    await TestRenderer.act(async () => keeper.unmount());
    client.clear();
  });
});
