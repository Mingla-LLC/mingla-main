// #4962 rework (P3c) — with no brand yet, the follower-reach query is disabled
// under a brand-scoped key, never the shared marketing root key.
const captured: { queryKey: readonly unknown[]; enabled: boolean }[] = [];
jest.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: readonly unknown[]; enabled: boolean }) => {
    captured.push(options);
    return {};
  },
}));
jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "user-1" } }),
}));

import { useBrandFollowersReach } from "../useBrandFollowersReach";
import { marketingKeys } from "../marketingKeys";

describe("#4962 useBrandFollowersReach key", () => {
  beforeEach(() => {
    captured.length = 0;
  });
  test("no brand: disabled, and the key is still a follower-reach key", () => {
    useBrandFollowersReach(null);
    expect(captured[0]?.enabled).toBe(false);
    expect(captured[0]?.queryKey).not.toEqual(marketingKeys.all);
    expect(captured[0]?.queryKey).toEqual(marketingKeys.people.followersReach(""));
  });
  test("a brand: enabled, under that brand's People keys (a Book change refreshes it)", () => {
    useBrandFollowersReach("brand-1");
    expect(captured[0]?.enabled).toBe(true);
    expect(captured[0]?.queryKey).toEqual(["marketing", "people", "brand-1", "followers-reach"]);
  });
});
