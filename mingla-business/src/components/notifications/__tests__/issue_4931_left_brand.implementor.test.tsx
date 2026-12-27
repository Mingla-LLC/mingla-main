/* eslint-disable import/first */
/**
 * #4931 — taken off a brand while Host is open. The open brand follows the
 * person's own brand list, so the list is read again when the removal alert
 * arrives, on a pull and on the way back to the app. Real: the list screen and
 * its hooks, the brand list query, the recovery that leaves a brand, the store.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { createFakeHostInbox, hostRow, type FakeRow } from "../../../test/fakeHostInbox";

interface ReactTestInstance {
  type: unknown;
  props: Record<string, unknown>;
  children: (ReactTestInstance | string)[];
  findAll: (test: (node: ReactTestInstance) => boolean) => ReactTestInstance[];
}
interface ReactTestRenderer {
  root: ReactTestInstance;
  update: (element: React.ReactElement) => void;
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement, options?: { createNodeMock: (element: React.ReactElement) => unknown }) => ReactTestRenderer;
  act: (run: () => Promise<void>) => Promise<void>;
};
const { act } = TestRenderer;

const mockInbox = createFakeHostInbox();
const mockUser = { id: "me" };
type FakeBrand = { id: string; displayName: string };
let mockBrands: FakeBrand[] = [];
let mockBrandsFail = false;
let mockBrandReads = 0;

jest.mock("react-native", () => {
  const actual = jest.requireActual<Record<string, unknown>>("react-native");
  const R = jest.requireActual<typeof import("react")>("react");
  type Section = { key: string; data: unknown[] };
  type ListProps = {
    sections: Section[];
    renderItem: (a: { item: unknown; index: number; section: Section }) => React.ReactNode;
    renderSectionHeader: (a: { section: Section }) => React.ReactNode;
    keyExtractor: (item: unknown) => string;
    ListEmptyComponent?: React.ReactNode;
    ListHeaderComponent?: React.ReactNode;
  };
  const SectionList = R.forwardRef((props: ListProps, ref: React.Ref<unknown>) => {
    R.useImperativeHandle(ref, () => ({
      scrollToLocation: () => undefined,
      getScrollResponder: () => ({ scrollTo: () => undefined }),
    }));
    return R.createElement("SectionList", props as object,
      props.ListHeaderComponent,
      props.sections.length === 0 ? props.ListEmptyComponent : props.sections.map((section) =>
        R.createElement(R.Fragment, { key: section.key },
          props.renderSectionHeader({ section }),
          section.data.map((item, index) =>
            R.createElement(R.Fragment, { key: props.keyExtractor(item) }, props.renderItem({ item, index, section }))))));
  });
  return {
    ...actual,
    Platform: { ...(actual.Platform as object), OS: "ios" },
    SectionList,
    RefreshControl: "RefreshControl",
    useWindowDimensions: () => ({ width: 375, height: 812, scale: 2, fontScale: 1 }),
  };
});
jest.mock("react-native-reanimated", () => {
  const actual = jest.requireActual<Record<string, unknown>>("react-native-reanimated");
  return { ...actual, __esModule: true, useReducedMotion: () => false };
});
jest.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  __esModule: true,
  default: (props: { children: React.ReactNode }) =>
    jest.requireActual<typeof import("react")>("react").createElement("Swipeable", props, props.children),
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    back: jest.fn(),
    canGoBack: () => true,
  }),
  useLocalSearchParams: () => ({}),
  useFocusEffect: (run: () => void) => {
    jest.requireActual<typeof import("react")>("react").useEffect(run, [run]);
  },
}));
jest.mock("../../../services/supabase", () => ({ supabase: mockInbox.supabase }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true, authStatus: "signed_in", user: mockUser }) }));
// A brand's own page is public: reading it never says the person was taken off.
jest.mock("../../../services/brandsService", () => ({
  ...jest.requireActual<Record<string, unknown>>("../../../services/brandsService"),
  getBrands: async () => {
    mockBrandReads += 1;
    if (mockBrandsFail) throw new Error("offline");
    return mockBrands.map((brand) => ({ ...brand }));
  },
  getBrand: async (id: string) => ({ id, displayName: "A public page" }),
}));
jest.mock("../../../services/creatorAccount", () => ({ setCreatorDefaultBrand: jest.fn(async () => undefined) }));
jest.mock("../../../hooks/useCreatorAccount", () => ({
  useCreatorAccount: () => ({ data: { default_brand_id: null }, isFetched: true, isError: false }),
}));
jest.mock("../../../realtime/ordersFeed", () => ({
  subscribeOrdersFeed: () => () => undefined,
  setOrdersFeedBrands: () => undefined,
}));
jest.mock("../../../services/oneSignalService", () => ({ clearNotificationBadge: jest.fn() }));
jest.mock("../../ui/useTurnoutNetworkState", () => ({ useTurnoutNetworkState: () => "online" }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../../hooks/useShimmer", () => ({ useShimmer: () => ({ value: 0.5 }) }));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: { success: jest.fn(), buttonPress: jest.fn() } }));
jest.mock("../LazyPushOffBanner", () => ({ LazyPushOffBanner: () => null }));
jest.mock("../../ui/Icon", () => ({ Icon: "Icon" }));
jest.mock("../../ui/ConfirmDialog", () => ({ ConfirmDialog: "ConfirmDialog" }));
jest.mock("../../ui/IconChrome", () => ({
  IconChrome: (props: object) =>
    jest.requireActual<typeof import("react")>("react").createElement("Pressable", { accessibilityRole: "button", ...props }),
}));
jest.mock("../../ui/Button", () => ({
  Button: (props: { label: string }) =>
    jest.requireActual<typeof import("react")>("react").createElement("Pressable", { accessibilityRole: "button", accessibilityLabel: props.label, ...props }),
}));

import NotificationsRoute from "../../../../app/notifications";
import { businessNotificationKeys } from "../../../hooks/useBusinessNotifications";
import { brandRoleKeys } from "../../../hooks/useCurrentBrandRole";
import { useCurrentBrandRecovery } from "../../../hooks/useCurrentBrandRecovery";
import { useCurrentBrandStore } from "../../../store/currentBrandStore";
import { brandScopedUnreadCount } from "../../../utils/brandEnquiryWaiting";

const LOST: FakeBrand = { id: "11111111-1111-4111-8111-111111111111", displayName: "Lantern Room" };
const OTHER: FakeBrand = { id: "22222222-2222-4222-8222-222222222222", displayName: "Harmattan Club" };

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer;
let client: QueryClient;
let serial = 0;
const NOW = new Date(2026, 11, 24, 12, 0, 0);
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const settle = async (ms = 0): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 12; i += 1) await jest.advanceTimersByTimeAsync(i === 0 ? ms : 0);
  });
};
/** What app/_layout does for every screen. */
function Root(): React.ReactElement {
  useCurrentBrandRecovery({ authoritative: true });
  return <NotificationsRoute />;
}
const open = async (): Promise<void> => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, refetchOnWindowFocus: false } } });
  await act(async () => { tree = TestRenderer.create(<QueryClientProvider client={client}><Root /></QueryClientProvider>); });
  await settle();
};
const shown = (): string[] =>
  tree.root
    .findAll((n) => typeof n.type === "string" && String(n.props.testID ?? "").startsWith("notification-main-"))
    .map((n) => String(n.props.testID).slice(18));
const openBrand = (): string | null => useCurrentBrandStore.getState().currentBrandId;
const bell = (): number =>
  brandScopedUnreadCount(client.getQueryData<Parameters<typeof brandScopedUnreadCount>[0]>(businessNotificationKeys.all("me")) ?? [], openBrand());
const arrive = async (row: FakeRow): Promise<void> => {
  mockInbox.add(row);
  await act(async () => { mockInbox.live("INSERT", row); });
  await settle(1_000);
};
const pull = async (): Promise<void> => {
  const list = tree.root.findAll((n) => (n.type as unknown) === "SectionList")[0];
  const control = list.props.refreshControl as { props: { onRefresh: () => void } };
  await act(async () => { control.props.onRefresh(); });
  await settle(1_000);
};
const leaveAndReturn = async (ms: number): Promise<void> => {
  await act(async () => { focusManager.setFocused(false); });
  await settle(ms);
  await act(async () => { focusManager.setFocused(true); });
  await settle(1_000);
};

const sale = (id: string, brand: FakeBrand, minutes = 5): FakeRow =>
  hostRow({ id, type: "business.order_paid", brand_id: brand.id, created_at: ago(minutes) });
const about = (kind: "role_removed" | "role_changed", id: string): FakeRow =>
  hostRow({ id, type: `business.${kind}`, brand_id: LOST.id, created_at: ago(0) });
/** The seen alerts are remembered for as long as the app runs, so each test names its own. */
const fresh = (): string => `alert-${(serial += 1)}`;

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  mockBrands = [LOST, OTHER];
  mockBrandsFail = false;
  mockBrandReads = 0;
  mockInbox.failReads(null);
  mockInbox.seed([sale("lost-sale", LOST), sale("other-sale", OTHER)]);
  useCurrentBrandStore.setState({ currentBrandId: LOST.id, hasHydrated: true });
});
afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  client?.clear();
  focusManager.setFocused(undefined);
  jest.useRealTimers();
});

describe("P1: taken off the open brand", () => {
  test("the removal alert arriving moves the app to another brand of theirs", async () => {
    await open();
    expect(shown()).toEqual(["lost-sale"]);
    client.setQueryData(brandRoleKeys.byBrand(LOST.id, "me"), { role: "brand_admin" });
    const id = fresh();
    mockBrands = [OTHER];
    await arrive(about("role_removed", id));
    expect(openBrand()).toBe(OTHER.id);
    expect(shown().sort()).toEqual([id, "other-sale"].sort());
    expect(bell()).toBe(2);
    // A screen of that brand that is still open does not keep the role it had.
    expect(client.getQueryData(brandRoleKeys.byBrand(LOST.id, "me"))).toBeUndefined();
    // Nor does anything new for it show or count.
    await arrive(sale("late", LOST, 0));
    expect(shown()).not.toContain("late");
    expect(bell()).toBe(2);
  });

  test("with no other brand, none is open and only the alert is left", async () => {
    mockBrands = [LOST];
    await open();
    const id = fresh();
    mockBrands = [];
    await arrive(about("role_removed", id));
    expect(openBrand()).toBeNull();
    expect(shown()).toEqual([id]);
    expect(bell()).toBe(1);
  });

  test("a pull finds out, with no alert", async () => {
    await open();
    mockBrands = [OTHER];
    await pull();
    expect(openBrand()).toBe(OTHER.id);
    expect(shown()).toEqual(["other-sale"]);
  });

  test("so does coming back to the app", async () => {
    await open();
    mockBrands = [OTHER];
    await leaveAndReturn(60_000);
    expect(openBrand()).toBe(OTHER.id);
    expect(shown()).toEqual(["other-sale"]);
  });

  test("a changed role keeps the brand", async () => {
    await open();
    const id = fresh();
    await arrive(about("role_changed", id));
    await pull();
    expect(openBrand()).toBe(LOST.id);
    expect(shown().sort()).toEqual([id, "lost-sale"].sort());
  });

  test("a read that fails keeps a member in, and is no error while their brands are known", async () => {
    const said: unknown[] = [];
    function Watch(): null {
      const { isError, errorMessage } = useCurrentBrandRecovery();
      said.push(isError, errorMessage);
      return null;
    }
    await open();
    await act(async () => { tree.update(<QueryClientProvider client={client}><Root /><Watch /></QueryClientProvider>); });
    await settle();
    mockBrandsFail = true;
    const reads = mockBrandReads;
    await pull();
    await leaveAndReturn(60_000);
    await settle(20_000);
    expect(mockBrandReads).toBeGreaterThan(reads);
    expect(openBrand()).toBe(LOST.id);
    expect(shown()).toEqual(["lost-sale"]);
    expect(said.filter(Boolean)).toEqual([]);
  });

  test("a removal whose read failed is asked about again", async () => {
    await open();
    mockBrands = [OTHER];
    mockBrandsFail = true;
    await arrive(about("role_removed", fresh()));
    await settle(20_000);
    expect(openBrand()).toBe(LOST.id);
    mockBrandsFail = false;
    await arrive(sale("next", OTHER, 0));
    expect(openBrand()).toBe(OTHER.id);
  });

  test("someone added back keeps the brand, and the old alert asks once", async () => {
    await open();
    await arrive(about("role_removed", fresh()));
    const reads = mockBrandReads;
    await arrive(sale("one", LOST, 0));
    await arrive(sale("two", LOST, 0));
    expect(mockBrandReads).toBe(reads);
    expect(openBrand()).toBe(LOST.id);
    expect(shown()).toContain("two");
  });
});
