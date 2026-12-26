// #5040: the server ends the pairing with the friendship, so the app must drop
// its copy of both, and the remove message must say so when you are paired.
// FAILS-ON-REVERT: remove refreshEndedPairing, or the isPaired message.

import React from "react";
import { Alert } from "react-native";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const mockRpc = jest.fn();
const mockBlock = jest.fn();
jest.mock("../../services/supabase", () => ({ supabase: { rpc: (...a: unknown[]) => mockRpc(...a) }, trackedInvoke: jest.fn() }));
jest.mock("../../services/sessionUser", () => ({ getSessionUser: jest.fn() }));
jest.mock("../../services/blockService", () => ({ blockService: { blockUser: (...a: unknown[]) => mockBlock(...a) } }));
jest.mock("../../services/muteService", () => ({ muteService: {} }));
jest.mock("../../services/reportService", () => ({ reportService: {} }));
jest.mock("../../services/profileAccessService", () => ({ resolvePerson: jest.fn() }));
jest.mock("../../services/appsFlyerService", () => ({ logAppsFlyerEvent: jest.fn() }));
jest.mock("../../services/mixpanelService", () => ({ mixpanelService: {} }));
jest.mock("../../store/appStore", () => ({ useAppStore: (pick: (s: unknown) => unknown) => pick({ user: { id: "me" } }) }));
jest.mock("../../utils/sharedSessionCleanup", () => ({ cleanupSharedSessions: jest.fn() }));
jest.mock("../useNotifications", () => ({ dismissNotificationByEntity: jest.fn() }));
jest.mock("../usePairings", () => ({ useSendPairRequest: () => ({}), useUnpair: () => ({}) }));
jest.mock("../useCustomHolidays", () => ({ customHolidayKeys: { all: ["custom-holidays"] } }));
jest.mock("../useFriendsQuery", () => ({
  friendsKeys: { all: ["friends"], blocked: () => ["friends", "blocked"], requests: () => ["friends", "requests"] },
  useFriendsList: () => ({}), useFriendRequests: () => ({}), useBlockedUsers: () => ({}), useMutedUserIds: () => ({}),
}));

const { QueryClient, QueryClientProvider } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const { useFriends } = require("../useFriends") as typeof import("../useFriends");
const { useFriendActions } = require("../useFriendActions") as typeof import("../useFriendActions");

async function mount<T>(useHook: () => T) {
  const client = new QueryClient();
  const refreshed: string[] = [];
  jest.spyOn(client, "invalidateQueries").mockImplementation(((f: { queryKey: string[] }) => {
    refreshed.push(f.queryKey.join("/"));
    return Promise.resolve();
  }) as never);
  let value!: T;
  const Harness = () => { value = useHook(); return null; };
  await TestRenderer.act(async () => {
    TestRenderer.create(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);
  });
  return { value, refreshed };
}

describe("#5040 ending a friendship", () => {
  it.each(["remove", "block"])("%s refreshes pairings and saved dates", async (how) => {
    mockRpc.mockResolvedValue({ data: { success: true }, error: null });
    mockBlock.mockResolvedValue({ success: true });
    const { value, refreshed } = await mount(useFriends);
    await (how === "remove" ? value.removeFriend("them") : value.blockFriend("them"));
    expect(refreshed).toEqual(expect.arrayContaining(["friends", "pairings", "custom-holidays"]));
  });

  it.each([[true, true], [false, false]])("paired %s: the remove message mentions the pairing %s", async (isPaired, says) => {
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    const { value } = await mount(() => useFriendActions({ friendUserId: "them", friendName: "Ada", isPaired, isPending: false }));
    value.removeFriend();
    expect(/unpaired.*dates you saved/.test(String(alert.mock.calls[0][1]))).toBe(says);
    alert.mockRestore();
  });
});
