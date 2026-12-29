/* eslint-disable import/first */
// issue #3281 (tester P3-2, P3-3) — the live roster at a busy door.
//
//   B-1  a refresh with two pages loaded whose page 2 hits a stale cursor
//        (a change event landed between page 1 and page 2) reruns from page 1
//        and recovers: no render ever shows "may be out of date", both pages
//        are kept, the rows are fresh.
//   B-3  a refresh that stays stale after its reruns still shows the banner.
//   B-2  a refresh that lands during "Load more guests" does not cancel it.
//
// FAILS ON REVERT: drop the stale-cursor rerun from refetchEvent -> B-1 ends
// in isRefetchError; hide every refetch error -> B-3 fails; drop cancelRefetch:false -> B-2's page 2 is
// cancelled and fetched twice.

import React from "react";

import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => { unmount: () => void };
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

jest.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
}));
jest.mock("expo-router", () => ({ useFocusEffect: () => undefined }));
jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "user-1" } }),
}));
jest.mock("../../lib/netinfoSafe", () => ({ useNetInfoSafe: () => null }));
jest.mock("../../services/supabase", () => {
  const channel = { on: () => channel, subscribe: () => channel };
  return { supabase: { channel: () => channel, removeChannel: () => Promise.resolve() } };
});

class MockRosterError extends Error {
  public readonly code: string;
  public constructor(code: string) {
    super(code);
    this.code = code;
  }
}
type Call = { cursor: Record<string, unknown> | null };
const mockCalls: Call[] = [];
let mockImpl: (call: Call) => Promise<unknown> = () => Promise.resolve(null);
jest.mock("../../services/guestRosterService", () => ({
  GuestRosterError: MockRosterError,
  fetchGuestRoster: (input: { cursor?: Record<string, unknown> | null }) => {
    const call = { cursor: input.cursor ?? null };
    mockCalls.push(call);
    return mockImpl(call);
  },
  fetchGuestRosterAccess: () => Promise.resolve({ enabled: true, phase: "ga" }),
}));

import { brandFormKeys } from "../brandFormKeys";
import { useGuestRoster } from "../useGuestRosterList";

type Hook = ReturnType<typeof useGuestRoster>;
let latest: Hook | null = null;
const banners: boolean[] = [];
const Probe: React.FC = () => {
  latest = useGuestRoster({ eventId: "event-1", enabled: true, filter: "all", search: "", sort: "name_asc" });
  banners.push(latest.isRefetchError);
  return null;
};

const page = (rows: string[], next: string | null) => ({
  rows: rows.map((rosterKey) => ({ rosterKey })),
  summary: { all: 4 },
  nextCursor: next === null ? null : { at: next },
  staleAfter: "2026-12-10T20:00:30Z",
  canBulkActions: false,
  canExport: false,
});

const settle = async (ms: number): Promise<void> => {
  await act(async () => { await new Promise<void>((resolve) => setTimeout(resolve, ms)); });
};

let mounted: { unmount: () => void } | null = null;
let client: QueryClient;
const mount = async (): Promise<void> => {
  client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  await act(async () => {
    mounted = TestRenderer.create(<QueryClientProvider client={client}><Probe /></QueryClientProvider>);
  });
};

beforeEach(() => {
  mockCalls.length = 0;
  banners.length = 0;
  latest = null;
});
afterEach(() => {
  mounted?.unmount();
  mounted = null;
});

describe("issue #3281 — live roster at a busy door", () => {
  test("B-1 a refresh whose page 2 is stale recovers on its retry, with no stale error", async () => {
    let watermark = 1;
    mockImpl = ({ cursor }) => {
      if (cursor === null) return Promise.resolve(page([`a${watermark}`, `b${watermark}`], `w${watermark}`));
      if (cursor.at !== `w${watermark}`) return Promise.reject(new MockRosterError("guest_roster_cursor_stale"));
      return Promise.resolve(page([`c${watermark}`, `d${watermark}`], null));
    };
    await mount();
    await settle(50);
    await act(async () => { await latest?.loadMore(); });
    await settle(50);
    expect(latest?.data?.rows.map((r) => r.rosterKey)).toEqual(["a1", "b1", "c1", "d1"]);

    // A change event lands while the refresh runs: page 1 comes back on the
    // old watermark, then the watermark moves before page 2.
    let first = true;
    mockImpl = ({ cursor }) => {
      if (cursor === null) {
        const result = page([`a${watermark}`, `b${watermark}`], `w${watermark}`);
        if (first) { first = false; watermark = 2; }
        return Promise.resolve(result);
      }
      if (cursor.at !== `w${watermark}`) return Promise.reject(new MockRosterError("guest_roster_cursor_stale"));
      return Promise.resolve(page([`c${watermark}`, `d${watermark}`], null));
    };
    banners.length = 0;
    await act(async () => { latest?.refreshFromFirstPage(); });
    await settle(1_200);
    // Not even for one render did the screen see "may be out of date".
    expect(banners.some(Boolean)).toBe(false);
    expect(latest?.isRefetchError).toBe(false);
    expect(latest?.isError).toBe(false);
    expect(latest?.data?.rows.map((r) => r.rosterKey)).toEqual(["a2", "b2", "c2", "d2"]);
  });

  test("B-3 a refresh that stays stale after its reruns still shows the banner", async () => {
    let calls = 0;
    mockImpl = ({ cursor }) => {
      calls += 1;
      if (cursor === null) return Promise.resolve(page(["a", "b"], `w${calls}`));
      if (calls <= 2) return Promise.resolve(page(["c", "d"], null));
      return Promise.reject(new MockRosterError("guest_roster_cursor_stale"));
    };
    await mount();
    await settle(50);
    await act(async () => { await latest?.loadMore(); });
    await settle(50);
    await act(async () => { latest?.refreshFromFirstPage(); });
    await settle(1_200);
    expect(latest?.isRefetchError).toBe(true);
    expect(latest?.data?.rows.map((r) => r.rosterKey)).toEqual(["a", "b", "c", "d"]);
  });

  test("B-2 a refresh during Load more does not cancel the page being loaded", async () => {
    let releasePage2: () => void = () => undefined;
    mockImpl = ({ cursor }) => {
      if (cursor === null) return Promise.resolve(page(["a", "b"], "p2"));
      return new Promise((resolve) => { releasePage2 = () => resolve(page(["c", "d"], null)); });
    };
    await mount();
    await settle(50);
    let loading: Promise<void> | undefined;
    await act(async () => { loading = latest?.loadMore(); });
    await settle(20);
    const page2Calls = (): number => mockCalls.filter((c) => c.cursor !== null).length;
    expect(page2Calls()).toBe(1);
    await act(async () => { latest?.refreshFromFirstPage(); });
    await settle(20);
    await act(async () => { releasePage2(); await loading; });
    await settle(200);
    // The in-flight page was not cancelled and re-requested by the refresh's
    // cancellation; the refresh then reloads both pages once.
    expect(latest?.data?.rows.map((r) => r.rosterKey)).toEqual(["a", "b", "c", "d"]);
    expect(latest?.isFetchNextPageError).toBe(false);
  });

  // #4931 fault 6: Approve, Deny and Remove end in this refresh, and "a of n answered" kept its old numbers.
  test("a refresh a person asked for also reads the answers count again", async () => {
    mockImpl = () => Promise.resolve(page(["a"], null));
    await mount();
    await settle(50);
    client.setQueryData(brandFormKeys.rosterAnswers("event-1"), { answered: 1 });
    client.setQueryData(brandFormKeys.rosterAnswers("event-2"), { answered: 1 });
    await act(async () => { latest?.refreshFromFirstPage(); });
    expect(client.getQueryState(brandFormKeys.rosterAnswers("event-1"))?.isInvalidated).toBe(true);
    expect(client.getQueryState(brandFormKeys.rosterAnswers("event-2"))?.isInvalidated).toBe(false);
  });
});
