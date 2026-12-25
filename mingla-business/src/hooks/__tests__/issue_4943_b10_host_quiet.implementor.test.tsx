// MINGLA-INVARIANT: I-4943-HOST-QUIET-WHEN-IDLE | issue #4943 | a host who is not Mingla staff never polls team_badge; coming back to the Host app after under 30 s refreshes nothing, and after longer it refreshes the current brand only, never the brand list; screens that only show setup status do not re-read a finished setup on every focus.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// React Query runs no timers when it thinks it is on a server (no `window`);
// without this the "never polled" test would pass even if the poll came back.
jest.mock("@tanstack/query-core", () => {
  (globalThis as { window?: unknown }).window ??= globalThis;
  return jest.requireActual("@tanstack/query-core");
});

const mockRpc = jest.fn();
const mockAppState: { listener: ((state: string) => void) | null } = { listener: null };

jest.mock("react-native", () => ({
  AppState: {
    addEventListener: (_event: string, listener: (state: string) => void) => {
      mockAppState.listener = listener;
      return { remove: () => { mockAppState.listener = null; } };
    },
  },
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
  Platform: { OS: "ios", select: (o: Record<string, unknown>) => o.ios ?? o.default },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
}));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("../../i18n", () => ({ useBusinessMediaTranslation: () => ({ t: (key: string) => key }) }));
jest.mock("../../services/supabase", () => ({ supabase: { rpc: (...args: unknown[]) => mockRpc(...args) } }));
jest.mock("../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, isAuthReady: true }) }));
jest.mock("../useSupportStaff", () => ({ useSupportStaff: () => ({ isStaff: false }) }));
jest.mock("../useBusinessNotifications", () => ({
  teamChatKey: (userId: string, part: string) => ["team-chat", userId, part],
}));
jest.mock("../useBrands", () => ({
  brandKeys: (jest.requireActual("../brandKeys") as typeof import("../brandKeys")).brandKeys,
}));
jest.mock("../useVenueListings", () => ({
  venueListingKeys: { byBrand: (id: string) => ["venueListings", "brand", id] },
}));
jest.mock("../../store/currentBrandStore", () => ({
  useCurrentBrandStore: (select: (s: { currentBrandId: string }) => unknown) => select({ currentBrandId: "b1" }),
}));

/* eslint-disable import/first */
import MinglaTeamSlot from "../../components/minglaTeam/teamBadge";
import { passiveChecklistFreshness } from "../useBrandSetupChecklist";
import { brandKeys } from "../brandKeys";
import { useVenueClaimRefresh } from "../useVenueClaimRefresh";
/* eslint-enable import/first */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => Promise<void> | void) => Promise<void>;
  create: (node: React.ReactElement) => { unmount: () => void };
};

beforeEach(() => {
  jest.useFakeTimers();
  mockRpc.mockReset();
});
afterEach(() => { jest.useRealTimers(); });

const client = (): QueryClient => new QueryClient({ defaultOptions: { queries: { retry: false } } });

const badgeReadsIn5Minutes = async (staff: boolean): Promise<number> => {
  mockRpc.mockImplementation(async () => ({ data: { staff }, error: null }));
  const queryClient = client();
  let tree!: { unmount: () => void };
  await act(async () => {
    tree = create(<QueryClientProvider client={queryClient}><MinglaTeamSlot userId="u1" /></QueryClientProvider>);
  });
  await act(async () => { await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000); });
  // Another screen opens its own top bar.
  let second!: { unmount: () => void };
  await act(async () => {
    second = create(<QueryClientProvider client={queryClient}><MinglaTeamSlot userId="u1" /></QueryClientProvider>);
  });
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  const reads = mockRpc.mock.calls.filter(([name]) => name === "team_badge").length;
  await act(async () => { tree.unmount(); second.unmount(); });
  queryClient.clear();
  return reads;
};

describe("the Mingla team badge", () => {
  test("a host who is not staff is asked about once, then never polled", async () => {
    expect(await badgeReadsIn5Minutes(false)).toBe(1);
  });
  test("staff still get new counts every minute", async () => {
    expect(await badgeReadsIn5Minutes(true)).toBeGreaterThanOrEqual(6);
  });
});

describe("coming back to the Host app", () => {
  const resumeAfter = async (awayMs: number, via = "background"): Promise<unknown[]> => {
    const queryClient = client();
    const refreshed: unknown[] = [];
    jest.spyOn(queryClient, "invalidateQueries").mockImplementation(async (filters) => {
      refreshed.push(filters?.queryKey);
    });
    const Probe = (): null => { useVenueClaimRefresh(); return null; };
    let tree!: { unmount: () => void };
    await act(async () => {
      tree = create(<QueryClientProvider client={queryClient}><Probe /></QueryClientProvider>);
    });
    mockAppState.listener?.("inactive");
    mockAppState.listener?.(via);
    await jest.advanceTimersByTimeAsync(awayMs);
    mockAppState.listener?.("active");
    await act(async () => { tree.unmount(); });
    return refreshed;
  };

  test("under 30 s away refreshes nothing", async () => {
    expect(await resumeAfter(29_000)).toEqual([]);
  });
  test("a permission sheet (inactive only) refreshes nothing however long it is up", async () => {
    expect(await resumeAfter(120_000, "inactive")).toEqual([]);
  });
  test("30 s away refreshes the current brand and never the brand list", async () => {
    const refreshed = await resumeAfter(30_000);
    expect(refreshed).toEqual([
      brandKeys.detail("b1"),
      brandKeys.feedback("b1"),
      ["venueListings", "brand", "b1"],
    ]);
    expect(refreshed).not.toContainEqual(brandKeys.list("u1"));
  });
});

describe("setup status on screens that only show it", () => {
  const query = (complete: boolean | null): never =>
    ({ state: { data: complete === null ? undefined : { facts: { complete } } } }) as never;
  test("a finished setup is not re-read on focus; an unfinished one is, after 30 s", () => {
    expect(passiveChecklistFreshness.refetchOnWindowFocus(query(true))).toBe(false);
    expect(passiveChecklistFreshness.staleTime(query(true))).toBe(300_000);
    expect(passiveChecklistFreshness.refetchOnWindowFocus(query(false))).toBe(true);
    expect(passiveChecklistFreshness.staleTime(query(false))).toBe(30_000);
    expect(passiveChecklistFreshness.staleTime(query(null))).toBe(30_000);
  });
});
