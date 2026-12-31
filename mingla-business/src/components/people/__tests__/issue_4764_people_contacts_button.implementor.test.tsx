/**
 * #4764 — "Add from my contacts" on People can be read and tapped.
 * It sat in half a row under the list: the label was cut to "Add from my…" and
 * the floating Blast action covered it.
 * FAILS ON REVERT: put it back in the two-column actions, or show it beside the
 * empty-Book tile that has the same button.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import { Text, View } from "react-native";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockRouter = { push: jest.fn(), replace: jest.fn() };
let mockBrand: { id: string } | null = { id: "brand-a" };
let mockRole = {
  isLoading: false,
  isError: false,
  accepted: true,
  rank: 50,
  refetch: jest.fn(async () => undefined),
};
let mockLayout = { isWideDesktop: false, width: 390 };
let mockOnline = true;
let mockContactImport = true;
let mockBook = { rows: 1, total: 3 };
let mockTileHidden = false;
const mockCapturePeople = jest.fn();
const mockRefetch = jest.fn(async () => undefined);
const mockFetchNextPage = jest.fn(async () => undefined);

// [TEST-MOD #4962] People also reads the email-list counts and per-person labels; none here.
jest.mock("../../../hooks/marketing/useEmailDeliverability", () => ({
  useBrandEmailListHealth: () => ({ data: undefined, hasResolved: true }),
  useBrandPeopleEmailStatus: () => ({ data: undefined }),
}));
jest.mock("../../../features/phone-contacts/canUsePhoneContacts", () => ({ useCanUsePhoneContacts: () => true }));
jest.mock("../../../store/homeSetupPromptStore", () => ({
  useHomeSetupPromptStore: (pick: (s: unknown) => unknown) =>
    pick({ hasHydrated: true, contactsTileHidden: { "user-1": mockTileHidden }, hideContactsTile: () => undefined }),
}));
jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ isAuthReady: true, user: { id: "user-1" } }),
}));
jest.mock("../../../hooks/useCurrentBrand", () => ({ useCurrentBrand: () => mockBrand }));
jest.mock("../../../hooks/useCurrentBrandRole", () => ({ useCurrentBrandRole: () => mockRole }));
jest.mock("../../../hooks/useFeatureFlag", () => ({
  useFeatureFlag: (name: string) => name === "contact_import_v1"
    ? { isPending: false, isFetching: false, isError: false, data: mockContactImport }
    : { isPending: false, isFetching: false, isError: false, data: false },
}));
jest.mock("../../../hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => mockLayout,
}));
jest.mock("../../../hooks/useStickyFooterOffset", () => ({ useStickyFooterOffset: () => 120 }));
jest.mock("../../../hooks/marketing/useBrandPeople", () => ({
  useBrandPeople: () => ({
    kind: "success",
    rows: [{
      personId: "person-1",
      displayName: "Ada",
      avatarUrl: null,
      updatedAt: "now",
      contacts: [{ id: "contact-1", channel: "email", value: "ada@example.test", isPrimary: true }],
      suppressions: [],
    }].slice(0, mockBook.rows),
    bookTotal: mockBook.total,
    filteredTotal: 1,
    hasResolved: true,
    isError: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    hasNextPage: false,
    refetch: mockRefetch,
    fetchNextPage: mockFetchNextPage,
  }),
}));
jest.mock("../../../hooks/marketing/useBrandCircleReach", () => ({
  useBrandCircleReach: () => ({
    kind: "featureOff",
    rows: [],
    counts: undefined,
    currentPage: undefined,
    hasCurrentTruth: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    refetch: mockRefetch,
    fetchNextPage: mockFetchNextPage,
  }),
}));
jest.mock("../../../hooks/marketing/useAudienceList", () => ({
  useAudienceList: () => ({ hasResolved: true, isError: false, entries: [], reach: new Map(), refetch: mockRefetch }),
}));
jest.mock("../../../hooks/marketing/useBrandPersonConflicts", () => ({
  useBrandPersonConflicts: () => ({ kind: "success", openCount: 0, rows: [], refetch: mockRefetch }),
  useResolveBrandPersonConflict: () => ({ mutateAsync: jest.fn() }),
}));
jest.mock("../../ui/useShareNetworkState", () => ({ useShareNetworkState: () => mockOnline }), { virtual: true });
jest.mock("../MarketingBrandSwitcherContext", () => ({ useMarketingBrandSwitcher: () => jest.fn() }));
jest.mock("../../../features/people/peopleAnalytics", () => ({ capturePeople: mockCapturePeople }));
jest.mock("../../../services/marketing/marketingCampaignService", () => ({
  ensureBrandBuyersAudience: jest.fn(),
  ensureEventBuyersAudience: jest.fn(),
}));
jest.mock("../../ui/Button", () => ({
  Button: React.forwardRef(function MockButton(props: any, ref) {
    return React.createElement("MockButton", { ...props, ref });
  }),
}));
jest.mock("../../ui/EmptyState", () => ({ EmptyState: ({ title }: any) => <Text>{title}</Text> }));
jest.mock("../../ui/Skeleton", () => ({ Skeleton: () => null }));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/Toast", () => ({ Toast: () => null }));
jest.mock("../../ui/RetryableLazyBoundary", () => ({
  createRetryableLazyErrorBoundary: () => () => null,
  RetryableLazyErrorBoundary: (props: any) => React.createElement(
    "MockLazyBoundary",
    props,
    props.componentProps?.visible ? <Text>EXPORT SHEET OPEN</Text> : null,
  ),
}));
jest.mock("../../marketing/AudienceCard", () => ({ AudienceCard: () => null, ManualGroupCard: () => null }));
jest.mock("../ManualGroupsLoader", () => ({ ManualGroupsLoader: () => null }));
jest.mock("../ConflictReviewSheet", () => ({ ConflictReviewSheet: () => null, ConflictReviewStrip: () => null }));
jest.mock("../PeoplePrimitives", () => ({
  PeopleBlock: ({ title, children, testID }: any) => <View testID={testID}><Text>{title}</Text>{children}</View>,
  DependencyStatus: ({ status }: any) => <Text>{status}</Text>,
  PeopleRow: ({ person }: any) => <Text>{person.displayName}</Text>,
  BookSheet: () => null,
  GroupsSheet: () => null,
}));

// Jest requires dependency mocks before loading the rendered screen.
// eslint-disable-next-line import/first
import { PeoplePage } from "../PeoplePage";

const TR = require("react-test-renderer") as {
  create: (node: React.ReactElement) => any;
  act: (callback: () => void | Promise<void>) => void | Promise<void>;
};

let tree: any;
const render = (): void => {
  TR.act(() => { tree = TR.create(<PeoplePage />); });
};
const buttons = (): any[] => tree.root.findAllByType("MockButton");
beforeEach(() => {
  mockBrand = { id: "brand-a" };
  mockRole = {
    isLoading: false,
    isError: false,
    accepted: true,
    rank: 50,
    refetch: jest.fn(async () => undefined),
  };
  mockLayout = { isWideDesktop: false, width: 390 };
  mockOnline = true;
  mockContactImport = true;
  mockBook = { rows: 1, total: 3 };
  mockTileHidden = false;
  mockCapturePeople.mockClear();
  mockRouter.push.mockClear();
  mockRouter.replace.mockClear();
});

afterEach(() => {
  if (tree !== undefined) TR.act(() => tree.unmount());
  tree = undefined;
});

const LABEL = "Add from my contacts";
const isAction = (node: any): boolean => {
  for (let at = node.parent; at !== null; at = at.parent) {
    if (at.props?.style?.flexBasis !== undefined) return true;
  }
  return false;
};

describe("#4764 People: Add from my contacts", () => {
  test("is the first button, across the full width, never in a shared row", () => {
    render();
    const labels = buttons().map((node: any) => node.props.label);
    expect(labels).toEqual([LABEL, "Add", "Import", "Export", "See all"]);
    const mine = buttons()[0];
    expect(mine.props).toMatchObject({ fullWidth: true, disabled: false, testID: "people-add-from-contacts" });
    expect(isAction(mine)).toBe(false);
    expect(isAction(buttons()[1])).toBe(true);
  });

  test("an empty Book shows it once: on the tile, then on the page once the tile is closed", () => {
    mockBook = { rows: 0, total: 0 };
    render();
    const mine = (): any[] => buttons().filter((node: any) => node.props.label === LABEL);
    expect(mine().map((node: any) => node.props.testID)).toEqual(["empty-book-tile-action"]);
    mockTileHidden = true;
    TR.act(() => tree.update(<PeoplePage />));
    expect(mine().map((node: any) => node.props.testID)).toEqual(["people-add-from-contacts"]);
  });
});
