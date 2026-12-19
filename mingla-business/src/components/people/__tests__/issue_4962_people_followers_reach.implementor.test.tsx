// #4962 — the People page Followers block reads one owner
// (biz_brand_followers_reach_v1): "{followers} · {reachable} get your Blasts",
// and "{in_book} more are already in your Book." under the rows. Replaces the
// #3682 test of the old "you can reach" header (the reach count it pinned was
// the snapshot without Book followers; the send reaches both).
import React from "react";
import { describe, expect, jest, test, beforeEach } from "@jest/globals";
import { Text } from "react-native";

type Reach = { data?: { followers: number; reachable: number | null; inBook: number | null }; isError?: boolean; refetch: () => Promise<unknown> };
const mockRefetch = jest.fn(async () => undefined);
let mockReach: Reach = { data: { followers: 5, reachable: 3, inBook: 1 }, refetch: mockRefetch };
const mockUseBrandFollowersReach = jest.fn((brandId: string | null) => {
  void brandId;
  return mockReach;
});

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../../hooks/marketing/useBrandFollowersReach", () => ({
  useBrandFollowersReach: (brandId: string | null) => mockUseBrandFollowersReach(brandId),
}));
jest.mock("../../../hooks/useReducedMotionNative", () => ({
  useReducedMotionNative: () => true,
}));
jest.mock("../../../features/people/peopleAnalytics", () => ({
  capturePeople: jest.fn(),
}));
jest.mock("../../ui/Avatar", () => ({ Avatar: () => null }));
jest.mock("../../ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress?: () => void }) => {
    const { Text: MockText } = jest.requireActual<typeof import("react-native")>("react-native");
    return <MockText accessibilityRole="button" onPress={onPress}>{label}</MockText>;
  },
}));
jest.mock("../../ui/Skeleton", () => ({ Skeleton: () => null }));
jest.mock("../PeoplePrimitives", () => ({
  PeopleBlock: ({ children, count }: { children: React.ReactNode; count?: string }) => (
    <>
      <Text>{count}</Text>
      {children}
    </>
  ),
}));

// Jest requires the dependency mocks above the module under test.
// eslint-disable-next-line import/first
import { CircleReachBlock, followerInBookFooter, followerReachHeader } from "../CircleReachBlock";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  act: (callback: () => void) => void;
  create: (node: React.ReactElement) => { toJSON: () => unknown; unmount: () => void; root: { findAll: (p: (n: { props: Record<string, unknown> }) => boolean) => Array<{ props: Record<string, unknown> }> } };
};

const query = (followers: number) => ({
  kind: "ready",
  rows: [],
  counts: { followers, extended: 2, total: followers + 2 },
  safeAvailability: {
    followers: { state: "ready", reason: null },
    extended: { state: "ready", reason: null },
  },
  currentPage: { state: "ready" },
  hasCurrentTruth: true,
  refetch: jest.fn(async () => undefined),
});

function render(ring: "follower" | "extended", followers = 2) {
  let tree!: ReturnType<typeof TestRenderer.create>;
  TestRenderer.act(() => {
    tree = TestRenderer.create(
      <CircleReachBlock ring={ring} brandId="brand-4962" query={query(followers) as never} width={390} onSeeAll={jest.fn()} />,
    );
  });
  return tree;
}

describe("#4962 People Followers block", () => {
  beforeEach(() => {
    mockUseBrandFollowersReach.mockClear();
    mockRefetch.mockClear();
    mockReach = { data: { followers: 5, reachable: 3, inBook: 1 }, refetch: mockRefetch };
  });

  test("header: everyone who follows, then how many get your Blasts (the send's count)", () => {
    expect(followerReachHeader(1_234, 3)).toBe("1,234 followers · 3 get your Blasts");
    const tree = render("follower");
    expect(mockUseBrandFollowersReach).toHaveBeenCalledWith("brand-4962");
    expect(JSON.stringify(tree.toJSON())).toContain("5 followers · 3 get your Blasts");
    TestRenderer.act(() => tree.unmount());
  });

  test("footer: the in-Book followers the list leaves out", () => {
    expect(followerInBookFooter(0)).toBeNull();
    expect(followerInBookFooter(1)).toBe("1 more is already in your Book.");
    expect(followerInBookFooter(2)).toBe("2 more are already in your Book.");
    const tree = render("follower");
    expect(JSON.stringify(tree.toJSON())).toContain("1 more is already in your Book.");
    TestRenderer.act(() => tree.unmount());
  });

  test("no footer when no follower is in the Book; the empty list still says so when all are", () => {
    mockReach = { data: { followers: 4, reachable: 2, inBook: 0 }, refetch: mockRefetch };
    let tree = render("follower");
    expect(JSON.stringify(tree.toJSON())).not.toContain("already in your Book");
    TestRenderer.act(() => tree.unmount());
    mockReach = { data: { followers: 2, reachable: 2, inBook: 2 }, refetch: mockRefetch };
    tree = render("follower", 0);
    const out = JSON.stringify(tree.toJSON());
    expect(out).toContain("No followers to show yet.");
    expect(out).toContain("2 more are already in your Book.");
    TestRenderer.act(() => tree.unmount());
  });

  test("while the numbers are refreshing the header shows no number the send would not match", () => {
    mockReach = { data: { followers: 5, reachable: null, inBook: null }, refetch: mockRefetch };
    const tree = render("follower");
    const out = JSON.stringify(tree.toJSON());
    expect(out).not.toContain("get your Blasts");
    expect(out).not.toContain("already in your Book");
    TestRenderer.act(() => tree.unmount());
  });

  test("a failed read says so and Try again refetches (no silent failure, no dead tap)", () => {
    mockReach = { isError: true, refetch: mockRefetch };
    const tree = render("follower");
    expect(JSON.stringify(tree.toJSON())).toContain("Couldn’t count who gets your Blasts.");
    const retry = tree.root.findAll((n) => n.props.accessibilityRole === "button" && n.props.children === "Try again")[0];
    TestRenderer.act(() => {
      (retry.props.onPress as () => void)();
    });
    expect(mockRefetch).toHaveBeenCalledTimes(1);
    TestRenderer.act(() => tree.unmount());
  });

  test("the extended circle does not read the follower numbers", () => {
    const tree = render("extended");
    expect(mockUseBrandFollowersReach).not.toHaveBeenCalled();
    expect(JSON.stringify(tree.toJSON())).toContain("2 people");
    TestRenderer.act(() => tree.unmount());
  });
});
