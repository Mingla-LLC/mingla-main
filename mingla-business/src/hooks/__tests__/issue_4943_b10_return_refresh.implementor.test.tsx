/**
 * #4943 B10: screens that caught up when a host came back to the tab or the app
 * still do. The app-wide default is `refetchOnWindowFocus: false`, so each of these
 * must ask for it; the freshness window is what keeps the number of reads down.
 */
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockSummary = jest.fn();
const mockLinks = jest.fn();

jest.mock("../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" }, isAuthReady: true }) }));
jest.mock("../../services/supabase", () => {
  const rows = Promise.resolve({ data: [], error: null });
  const chain: object = new Proxy({}, {
    get: (_target, name) => (name === "then" ? rows.then.bind(rows) : () => chain),
  });
  return { supabase: { from: () => chain } };
});
jest.mock("../../services/businessPlaceAuthoringService", () => ({ getBrandDiscoveryCurrencyState: async () => ({}) }));
jest.mock("../../services/marketing/brandFollowersReachService", () => ({ getBrandFollowersReach: async () => ({}) }));
jest.mock("../../services/venueOrganicInsightsService", () => ({ fetchVenueOrganicInsights: async () => ({}) }));
jest.mock("../../services/unfinishedMessageService", () => ({ sendUnfinishedMessage: jest.fn() }));
jest.mock("../../services/partnerBrandLinksService", () => ({
  LINK_SELECT: "*",
  deriveLinkStatus: () => "active",
  listPartnerBrandLinks: () => mockLinks(),
  partnerBrandLinksKeys: { list: (all: boolean) => ["links", all], brand: (id: string) => ["links", "brand", id] },
}));
jest.mock("../unfinishedCheckoutKeys", () => ({
  ...jest.requireActual("../unfinishedCheckoutKeys"),
  canReadUnfinished: () => true,
  fetchUnfinishedSummary: () => mockSummary(),
  fetchUnfinishedMessageQuote: async () => ({}),
  loadUnfinishedHostService: async () => ({ listUnfinished: async () => ({ people: [], nextCursor: null }) }),
}));

/* eslint-disable import/first */
import { useBrandFollowersReach } from "../marketing/useBrandFollowersReach";
import { useBrandDiscoveryCurrency } from "../useBrandDiscoveryCurrency";
import { useBrandPartnerLinks } from "../useBrandPartnerLinks";
import { usePartnerBrandLinks } from "../usePartnerBrandLinks";
import { useBrandReconciliationPriceRanges, usePlaceDiscoveryPriceRange } from "../usePlaceDiscoveryPriceRange";
import * as checkouts from "../useUnfinishedCheckouts";
import { useUnfinishedMessageQuote } from "../useUnfinishedMessage";
import { useUnfinishedTileCount } from "../useUnfinishedTileCount";
import { useVenueOrganicInsights } from "../useVenueOrganicInsights";
/* eslint-enable import/first */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => Promise<void> | void) => Promise<void>;
  create: (node: React.ReactElement) => { unmount: () => void };
};

const role = { isLoading: false, isError: false, role: "owner", rank: 100 };
// Each entry is called from Probe below, a real component.
/* eslint-disable react-hooks/rules-of-hooks */
const HOOKS: Record<string, () => unknown> = {
  "unfinished checkout summary": () => checkouts.useUnfinishedSummary("e1", true),
  "unfinished checkout list": () => checkouts.useUnfinishedList("e1", "", true),
  "unfinished checkout message count": () => checkouts.useUnfinishedMessageQuote("e1", null, true),
  "unfinished message count": () => useUnfinishedMessageQuote("e1", null, true),
  "unfinished checkout tile": () => useUnfinishedTileCount({ eventId: "e1", isTicketedEvent: true, role }),
  "partner links": () => usePartnerBrandLinks(),
  "brand partner links": () => useBrandPartnerLinks("b1"),
  "venue insights": () => useVenueOrganicInsights("b1", "v1", true),
  "follower reach": () => useBrandFollowersReach("b1"),
  "currency": () => useBrandDiscoveryCurrency("b1"),
  "place price range": () => usePlaceDiscoveryPriceRange("p1"),
  "brand price ranges": () => useBrandReconciliationPriceRanges("b1"),
};
/* eslint-enable react-hooks/rules-of-hooks */

let client: QueryClient;
let tree: { unmount: () => void };
const mount = async (hook: () => unknown): Promise<void> => {
  const Probe = (): null => { hook(); return null; };
  await act(async () => { tree = create(<QueryClientProvider client={client}><Probe /></QueryClientProvider>); });
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
};
const awayFor = async (ms: number): Promise<void> => {
  await act(async () => { focusManager.setFocused(false); });
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  await act(async () => { focusManager.setFocused(true); await jest.advanceTimersByTimeAsync(0); });
};

beforeEach(() => {
  jest.useFakeTimers();
  mockSummary.mockReset().mockResolvedValue({ flagOn: true, waiting: 1 });
  mockLinks.mockReset().mockResolvedValue([]);
  // The app's own default (src/config/queryClient.ts).
  client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
});
afterEach(async () => {
  await act(async () => { tree.unmount(); });
  client.clear();
  focusManager.setFocused(undefined);
  jest.useRealTimers();
});

test.each(Object.entries(HOOKS))("%s reads again when the host comes back later", async (_name, hook) => {
  await mount(hook);
  const reads = (): number => client.getQueryCache().getAll()[0].state.dataUpdateCount;
  expect(client.getQueryCache().getAll()).toHaveLength(1);
  expect(reads()).toBe(1);
  await awayFor(61_000);
  expect(reads()).toBe(2);
});

test("coming back within the freshness window reads nothing", async () => {
  await mount(HOOKS["unfinished checkout summary"]);
  await awayFor(20_000);
  expect(mockSummary).toHaveBeenCalledTimes(1);
  await act(async () => { tree.unmount(); });
  client.clear();
  await mount(HOOKS["partner links"]);
  await awayFor(20_000);
  expect(mockLinks).toHaveBeenCalledTimes(1);
});
