// MINGLA-INVARIANT: I-4943-EXPLORER-NO-FORCED-REQUEST-INTERVAL | issue #4943 | Explorer friend and pair requests refresh from their notification, never from a repeating timer.
// #4943 B11: friend and pair requests refresh from their notification, not a timer.
// FAILS-ON-REVERT: empty the hook's subscriber and every "refreshes" test fails;
// compare ids only and "settled" fails.

import React from "react";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

jest.mock("../useNotifications", () => ({
  notificationKeys: { all: (userId: string) => ["notifications", userId] },
}));
jest.mock("../useFriendsQuery", () => ({
  friendsKeys: { requests: (userId: string) => ["friends", "requests", userId] },
}));
jest.mock("../usePairings", () => ({
  pairingKeys: { prefix: ["pairings"], incomingHidden: (userId: string) => ["pairings", "incoming-hidden", userId] },
}));

const { QueryClient, QueryClientProvider } = require("@tanstack/react-query") as typeof import("@tanstack/react-query");
const { useRequestNotificationRefresh } =
  require("../useRequestNotificationRefresh") as typeof import("../useRequestNotificationRefresh");

function Harness(): null {
  useRequestNotificationRefresh("me");
  return null;
}

describe("#4943 request refresh", () => {
  let client: InstanceType<typeof QueryClient>;
  let renderer: ReturnType<typeof TestRenderer.create>;
  let refreshed: string[];
  const put = (rows: Array<{ id: string; type: string }>, owner = "me") =>
    client.setQueryData(["notifications", owner], rows);

  beforeEach(async () => {
    client = new QueryClient();
    refreshed = [];
    put([{ id: "old", type: "friend_request_received" }]);
    jest.spyOn(client, "invalidateQueries").mockImplementation(((filters: { queryKey: string[] }) => {
      refreshed.push(filters.queryKey.join("/"));
      return Promise.resolve();
    }) as never);
    await TestRenderer.act(async () => {
      renderer = TestRenderer.create(
        <QueryClientProvider client={client}><Harness /></QueryClientProvider>,
      );
    });
  });
  afterEach(() => {
    TestRenderer.act(() => renderer.unmount());
    client.clear();
    jest.restoreAllMocks();
  });

  it("a new friend request refreshes requests, and any hidden pair request with it", () => {
    put([{ id: "n1", type: "friend_request_received" }, { id: "old", type: "friend_request_received" }]);
    expect(refreshed).toEqual(["friends/requests/me", "pairings/incoming-hidden/me"]);
  });

  it("a pair request refreshes pairings", () => {
    put([{ id: "n1", type: "pair_request_received" }, { id: "old", type: "friend_request_received" }]);
    expect(refreshed).toEqual(["pairings"]);
  });

  it("a request that settles keeps its row but still refreshes", () => {
    put([{ id: "old", type: "friend_request_settled" }]);
    expect(refreshed).toContain("friends/requests/me");
  });

  it("other news, repeats, trimmed rows and someone else's list refresh nothing", () => {
    put([{ id: "m1", type: "new_message" }, { id: "old", type: "friend_request_received" }]);
    put([{ id: "m1", type: "new_message" }]);
    put([{ id: "m1", type: "new_message" }, { id: "old", type: "friend_request_received" }]);
    put([{ id: "x", type: "friend_request_received" }], "someone-else");
    client.setQueryData(["notifications", "unread", "me"], 3);
    expect(refreshed).toEqual([]);
  });
});
