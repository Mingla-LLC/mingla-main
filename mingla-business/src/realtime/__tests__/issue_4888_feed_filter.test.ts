/**
 * #4888 Slice B2 — the orders feed listens only to the brands' scheduled /
 * live events, re-subscribes when that set changes, opens no channel when
 * there are none, and refreshes only the touched brand's detail.
 *
 * Real useBrands / useBrand hooks on a real QueryClient; Supabase realtime is
 * the fake in issue4888Harness.ts (it honours `event_id=in.(...)` filters).
 *
 * Fails on revert of B2: drop the filter and the "not delivered" case and the
 * filter-string case fail; drop the re-subscribe and the "set changes" case
 * fails; drop the event -> brand targeting and the "touched brand" case fails.
 */

import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { window?: unknown }).window ??= globalThis;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => { unmount: () => void };
  act: (callback: () => Promise<void> | void) => Promise<void> | void;
};

const ACC = "48880000-0000-4000-8000-0000000000a3";
const BRAND_A = "48880000-0000-4000-8000-0000000000ba";
const BRAND_B = "48880000-0000-4000-8000-0000000000bb";
const EV_A1 = "48880000-0000-4000-8000-00000000a001";
const EV_A2 = "48880000-0000-4000-8000-00000000a002";
const EV_B1 = "48880000-0000-4000-8000-00000000b001";
const EV_OTHER = "48880000-0000-4000-8000-00000000ffff";

type FeedEvent = { eventId: string; brandId: string };
let feedEvents: FeedEvent[] = [];
const detailRuns = new Map<string, number>();
let listRuns = 0;
let loadCalls = 0;

jest.mock("../../services/supabase", () => ({
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  supabase: require("./issue4888Harness").fakeSupabase,
}));
jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "48880000-0000-4000-8000-0000000000a3" } }),
}));
jest.mock("../../services/brandsService", () => ({
  BrandsAuthSessionNotAttachedError: class BrandsAuthSessionNotAttachedError extends Error {},
  getBrands: async () => {
    listRuns += 1;
    return [{ id: "48880000-0000-4000-8000-0000000000ba" }, { id: "48880000-0000-4000-8000-0000000000bb" }];
  },
  getBrand: async (id: string) => {
    detailRuns.set(id, (detailRuns.get(id) ?? 0) + 1);
    return { id };
  },
  getOrdersFeedEvents: async () => {
    loadCalls += 1;
    return feedEvents;
  },
}));
jest.mock("../../diagnostics/sentry", () => ({ captureException: () => undefined }));

import { emitOrderChange, liveTableChannels, realtime, resetRealtime } from "./issue4888Harness";
import { brandKeys, useBrand, useBrands } from "../../hooks/useBrands";
import { queryClient as appQueryClient } from "../../config/queryClient";
import { __resetOrdersFeedsForTests, ORDERS_FEED_FLUSH_MS } from "../ordersFeed";

function Home(): null {
  useBrands(ACC);
  useBrands(ACC);
  useBrand(BRAND_A);
  useBrand(BRAND_B);
  return null;
}

const tick = async (ms: number): Promise<void> => {
  await TestRenderer.act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};

const mountHome = async (): Promise<{ client: InstanceType<typeof QueryClient>; unmount: () => Promise<void> }> => {
  const client = new QueryClient({ defaultOptions: appQueryClient.getDefaultOptions() });
  let tree!: { unmount: () => void };
  await TestRenderer.act(async () => {
    tree = TestRenderer.create(
      React.createElement(QueryClientProvider, { client }, React.createElement(Home)),
    );
  });
  await tick(1_000);
  return {
    client,
    unmount: async () => {
      await TestRenderer.act(async () => tree.unmount());
      client.clear();
    },
  };
};

/** Make the brand list load again (what a flush or a pull-to-refresh does). */
const reloadList = async (client: InstanceType<typeof QueryClient>): Promise<void> => {
  await TestRenderer.act(async () => {
    await client.invalidateQueries({ queryKey: brandKeys.list(ACC) });
  });
  await tick(1_000);
};

const ordersFilter = (): string | null => {
  const ch = liveTableChannels("orders")[0];
  const binding = ch?.bindings.find((b) => b.filter.table === "orders");
  return (binding?.filter.filter as string | undefined) ?? null;
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  resetRealtime();
  __resetOrdersFeedsForTests();
  feedEvents = [
    { eventId: EV_A1, brandId: BRAND_A },
    { eventId: EV_B1, brandId: BRAND_B },
  ];
  detailRuns.clear();
  listRuns = 0;
  loadCalls = 0;
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("#4888 B2 the feed is filtered to the brands' live events", () => {
  test("one channel, filtered to exactly the scheduled / live events", async () => {
    const home = await mountHome();
    expect(realtime.channelCalls).toEqual([`feed:orders-feed:${ACC}`]);
    expect(ordersFilter()).toBe(`event_id=in.(${[EV_A1, EV_B1].sort().join(",")})`);
    // The event lookup is shared by the whole Home, not run once per hook:
    // at most once for the hooks mounting together and once when the brand
    // list arrives.
    expect(loadCalls).toBeGreaterThanOrEqual(1);
    expect(loadCalls).toBeLessThanOrEqual(2);
    // A change on an event outside the set never reaches the device.
    expect(emitOrderChange(EV_OTHER)).toBe(0);
    expect(emitOrderChange(EV_A1)).toBe(1);
    await home.unmount();
  });

  test("no scheduled or live events: no channel; one appears: the channel opens", async () => {
    feedEvents = [];
    const home = await mountHome();
    expect(realtime.channelCalls).toEqual([]);
    expect(liveTableChannels("orders")).toHaveLength(0);

    feedEvents = [{ eventId: EV_A1, brandId: BRAND_A }];
    await reloadList(home.client);
    expect(liveTableChannels("orders")).toHaveLength(1);
    expect(ordersFilter()).toBe(`event_id=in.(${EV_A1})`);
    await home.unmount();
  });

  test("the event set changes: re-subscribe under the same name, still 1 channel", async () => {
    const home = await mountHome();
    const firstFilter = ordersFilter();

    // Same set on a reload: no re-subscribe.
    await reloadList(home.client);
    expect(realtime.removeCalls).toBe(0);
    expect(realtime.channelCalls).toHaveLength(1);

    feedEvents = [...feedEvents, { eventId: EV_A2, brandId: BRAND_A }];
    await reloadList(home.client);
    expect(realtime.removeCalls).toBe(1);
    expect(liveTableChannels("orders")).toHaveLength(1);
    expect(new Set(realtime.channelCalls)).toEqual(new Set([`feed:orders-feed:${ACC}`]));
    expect(ordersFilter()).not.toBe(firstFilter);
    expect(ordersFilter()).toBe(`event_id=in.(${[EV_A1, EV_A2, EV_B1].sort().join(",")})`);
    // The new event's orders are heard.
    expect(emitOrderChange(EV_A2)).toBe(1);
    await home.unmount();
  });

  test("a change refreshes only the touched brand's detail", async () => {
    const home = await mountHome();
    const before = { a: detailRuns.get(BRAND_A) ?? 0, b: detailRuns.get(BRAND_B) ?? 0, list: listRuns };
    emitOrderChange(EV_A1);
    await tick(ORDERS_FEED_FLUSH_MS + 1_000);
    expect((detailRuns.get(BRAND_A) ?? 0) - before.a).toBe(1);
    expect((detailRuns.get(BRAND_B) ?? 0) - before.b).toBe(0);
    expect(listRuns - before.list).toBe(1);
    await home.unmount();
  });
});
