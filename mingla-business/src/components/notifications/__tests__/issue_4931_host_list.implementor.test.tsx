/* eslint-disable import/first */
/**
 * #4931 — the Host notifications list, used the way a host uses it: the real
 * route, list, hook, link rules and push opener over an in-memory table.
 */
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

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
  create: (element: React.ReactElement) => ReactTestRenderer;
  act: (run: () => Promise<void>) => Promise<void>;
};
const { act } = TestRenderer;

const mockInbox = createFakeHostInbox();
let mockUser: { id: string } | null = { id: "me" };
let mockBrand: { id: string; displayName: string } | null = null;
let mockParams: Record<string, string> = {};
let mockNetwork = "online";
let mockOS = "ios";
/** Who is asked when Back is pressed, the newest last. */
const mockBack: (() => boolean)[] = [];
let mockItem: { found: boolean; brandId: string | null } | null = null;
let mockMember: boolean | null = true;
const mockPushed: string[] = [];
const mockNotices: string[] = [];
const mockBrandSwitches: string[] = [];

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
    R.useImperativeHandle(ref, () => ({ scrollToLocation: () => undefined, getScrollResponder: () => null }));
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
    Platform: { ...(actual.Platform as object), get OS() { return mockOS; } },
    BackHandler: {
      addEventListener: (_name: string, run: () => boolean) => {
        mockBack.push(run);
        return { remove: () => { mockBack.splice(mockBack.indexOf(run), 1); } };
      },
    },
    SectionList,
    RefreshControl: "RefreshControl",
    useWindowDimensions: () => ({ width: 375, height: 812, scale: 2, fontScale: 1 }),
  };
});
jest.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  __esModule: true,
  default: (props: { children: React.ReactNode }) =>
    jest.requireActual<typeof import("react")>("react").createElement("Swipeable", props, props.children),
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({
    push: (to: string) => mockPushed.push(to),
    replace: (to: string) => mockPushed.push(to),
    back: () => mockPushed.push("back"),
    canGoBack: () => true,
  }),
  useLocalSearchParams: () => mockParams,
  useFocusEffect: () => undefined,
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 48, left: 0, right: 0 }) }));
jest.mock("../../../services/supabase", () => ({ supabase: mockInbox.supabase }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true, user: mockUser }) }));
jest.mock("../../../hooks/useCurrentBrand", () => ({ useCurrentBrand: () => mockBrand }));
jest.mock("../../../services/oneSignalService", () => ({ clearNotificationBadge: jest.fn() }));
jest.mock("../../ui/useTurnoutNetworkState", () => ({ useTurnoutNetworkState: () => mockNetwork }));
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
jest.mock("../../../services/pushOpenDeps", () => ({
  pushOpenDeps: (router: { push: (to: string) => void }) => ({
    brandStoreReady: async () => undefined,
    currentBrandId: () => mockBrand?.id ?? null,
    currentUserId: async () => "me",
    recipient: async () => "mine",
    readItem: async () => mockItem,
    isOnBrand: async () => mockMember,
    switchBrand: (id: string) => mockBrandSwitches.push(id),
    closeOnTop: () => undefined,
    push: router.push,
    notice: (title: string) => mockNotices.push(title),
  }),
}));

import NotificationsRoute from "../../../../app/notifications";
import { phoneLayout } from "../../../test/phoneLayout";
import { brandScopedUnreadCount } from "../../../utils/brandEnquiryWaiting";
import { businessNotificationKeys } from "../../../hooks/useBusinessNotifications";

const BRAND = "11111111-1111-4111-8111-111111111111";
const OTHER_BRAND = "22222222-2222-4222-8222-222222222222";
const EVENT = "33333333-3333-4333-8333-333333333333";
const ORDER = "44444444-4444-4444-8444-444444444444";
const ANNOUNCEMENT = "a3720000-0000-4000-8000-000000000001";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer;
let client: QueryClient;
const NOW = new Date(2026, 11, 24, 12, 0, 0);
/** A time today, `minutes` before now. */
const ago = (minutes: number): string => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const settle = async (ms = 0): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 12; i += 1) await jest.advanceTimersByTimeAsync(i === 0 ? ms : 0);
  });
};
const draw = (): React.ReactElement => (
  <QueryClientProvider client={client}><NotificationsRoute /></QueryClientProvider>
);
const open = async (): Promise<void> => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await act(async () => { tree = TestRenderer.create(draw()); });
  await settle();
};
const redraw = async (): Promise<void> => {
  await act(async () => { tree.update(draw()); });
  await settle();
};

const words = (node: ReactTestInstance | string): string =>
  typeof node === "string" ? node : node.children.map(words).join("");
const texts = (root: ReactTestInstance = tree.root): string[] =>
  root.findAll((n) => (n.type as unknown) === "Text").map(words);
const screen = (): string => texts().join("\n");
const host = (test: (props: Record<string, unknown>) => boolean): ReactTestInstance[] =>
  tree.root.findAll((n) => typeof n.type === "string" && test(n.props as Record<string, unknown>));
const buttons = (label: string): ReactTestInstance[] =>
  host((p) => p.accessibilityLabel === label && p.accessibilityRole === "button" && typeof p.onPress === "function");
const byId = (testID: string): ReactTestInstance | undefined => host((p) => p.testID === testID)[0];
const press = async (node: ReactTestInstance | undefined): Promise<void> => {
  if (!node) throw new Error(`Nothing to press. On screen:\n${screen()}`);
  await act(async () => { (node.props.onPress as () => void)(); });
  await settle();
};
const tap = (id: string): Promise<void> => press(byId(`notification-main-${id}`));
const shown = (): string[] =>
  host((p) => String(p.testID ?? "").startsWith("notification-main-")).map((n) => String(n.props.testID).slice(18));
const swipe = async (id: string): Promise<void> => {
  const row = tree.root.findAll((n) => (n.type as unknown) === "Swipeable")
    .find((n) => n.findAll((inside) => inside.props.testID === `notification-main-${id}`).length > 0);
  if (!row) throw new Error(`No row ${id}`);
  await act(async () => { (row.props.onSwipeableWillOpen as () => void)(); });
  await settle();
};
const unreadOnBell = (): number =>
  (client.getQueryData<{ read_at: string | null }[]>(businessNotificationKeys.all("me")) ?? []).filter((r) => !r.read_at).length;

const dispute = (over: Partial<FakeRow> = {}): FakeRow =>
  hostRow({ id: "dispute", type: "business.dispute_action_needed", title: "Reply to a dispute", short_line: "Due by 28 December",
    brand_id: BRAND, data: { brandId: BRAND, disputeId: "dp_1" }, deep_link: `mingla-business://brand/${BRAND}/payments`, created_at: ago(600), ...over });
const sale = (id: string, minutes: number, over: Partial<FakeRow> = {}): FakeRow =>
  hostRow({ id, type: "business.order_paid", title: `Ada bought ticket ${id}`, brand_id: BRAND, created_at: ago(minutes),
    deep_link: `mingla-business://event/${EVENT}/orders/${ORDER}`,
    data: { eventId: EVENT, orderId: ORDER, eventTitle: "Night Market", eventKind: "event" }, ...over });
const news = (id: string, minutes: number, over: Partial<FakeRow> = {}): FakeRow =>
  hostRow({ id, type: "business.mingla_update", stack: "mingla_news", title: `News ${id}`, created_at: ago(minutes), ...over });

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  mockUser = { id: "me" };
  mockBrand = { id: BRAND, displayName: "Lantern Room" };
  mockParams = {};
  mockNetwork = "online";
  mockItem = { found: true, brandId: BRAND };
  mockMember = true;
  for (const list of [mockPushed, mockNotices, mockBrandSwitches, mockInbox.rpcCalls, mockInbox.directWrites]) list.length = 0;
  for (const key of Object.keys(mockInbox.rpcOverrides)) delete mockInbox.rpcOverrides[key];
  mockInbox.failReads(null);
  mockInbox.seed([]);
});
afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  client?.clear();
  jest.useRealTimers();
});

describe("needs you", () => {
  test("Message Mingla is a real button on the closed dispute row and opens its conversation", async () => {
    mockInbox.seed([sale("new", 1), dispute()]);
    await open();
    expect(texts().filter((t) => t !== "Notifications")[0]).toBe("NEEDS YOU");
    expect(shown()).toEqual(["dispute", "new"]);
    await press(buttons("Message Mingla")[0]);
    expect(mockPushed).toEqual(["/support/dispute/dp_1"]);
    expect(mockInbox.row("dispute")?.read_at).not.toBeNull();
  });

  test("where nothing can tell, a row that was opened keeps its place until the list is opened again", async () => {
    mockInbox.seed([sale("new", 1), dispute()]);
    await open();
    await tap("dispute");
    expect(shown()[0]).toBe("dispute");
    await act(async () => { tree.unmount(); });
    await open();
    expect(shown()).toEqual(["new", "dispute"]);
    expect(screen()).not.toContain("NEEDS YOU");
  });

  test("one older than the first page still shows", async () => {
    mockInbox.seed([
      ...Array.from({ length: 80 }, (_, i) => hostRow({ id: `r${i}`, brand_id: BRAND, created_at: ago(i + 1) })),
      dispute({ created_at: ago(5000) }),
    ]);
    await open();
    await settle();
    expect(shown()[0]).toBe("dispute");
  });
});

describe("opening", () => {
  test("the first tap opens in place and marks read, the second goes, the chevron folds", async () => {
    mockInbox.seed([sale("a", 1, { body: "Ada bought two tickets for 20,000 naira." })]);
    await open();
    expect(screen()).toContain("Short a");
    expect(screen()).not.toContain("20,000 naira");
    await tap("a");
    expect(screen()).toContain("Ada bought two tickets for 20,000 naira.");
    expect(mockInbox.row("a")?.read_at).not.toBeNull();
    expect(mockPushed).toEqual([]);
    expect(buttons("View order")).toHaveLength(1);
    await press(byId("notification-fold-a"));
    expect(screen()).not.toContain("20,000 naira");
    await tap("a");
    await tap("a");
    expect(mockPushed).toEqual([`/event/${EVENT}/orders/${ORDER}`]);
  });

  test("an item that is gone is said, and the list stays", async () => {
    mockInbox.seed([sale("a", 1)]);
    await open();
    await tap("a");
    mockItem = { found: false, brandId: null };
    await press(buttons("View order")[0]);
    expect(mockNotices).toEqual(["We can't open that"]);
    expect(mockPushed).toEqual([]);
  });

  test("a row for another brand changes to that brand first; for one they left, it says so and stays", async () => {
    mockBrand = null;
    const row = hostRow({ id: "a", type: "business.payout_paid", brand_id: null, created_at: ago(1),
      data: { brandId: OTHER_BRAND }, deep_link: `mingla-business://brand/${OTHER_BRAND}/payments` });
    mockInbox.seed([row]);
    await open();
    await tap("a");
    await press(buttons("Open payments")[0]);
    expect(mockBrandSwitches).toEqual([OTHER_BRAND]);
    expect(mockPushed).toEqual([`/brand/${OTHER_BRAND}/payments`]);
    mockMember = false;
    await press(buttons("Open payments")[0]);
    expect(mockNotices).toEqual(["You're not on that brand"]);
    expect(mockPushed).toHaveLength(1);
  });

  test("a row whose only screen is Home has no button, and a second tap folds it", async () => {
    mockInbox.seed([hostRow({ id: "a", type: "business.morning_after", brand_id: BRAND, created_at: ago(1), deep_link: "mingla-business://(tabs)/home" })]);
    await open();
    await tap("a");
    expect(byId("notification-go-a")).toBeUndefined();
    await tap("a");
    expect(byId("notification-opened-a")).toBeUndefined();
    expect(mockPushed).toEqual([]);
  });

  test("a new row arriving does not close the open one", async () => {
    mockInbox.seed([sale("a", 5)]);
    await open();
    await tap("a");
    const fresh = sale("b", 0);
    mockInbox.add(fresh);
    await act(async () => { mockInbox.live("INSERT", fresh); });
    await settle();
    expect(shown()).toEqual(["b", "a"]);
    expect(byId("notification-opened-a")).toBeDefined();
  });
});

describe("repeats", () => {
  test("three sales for one event on one day are one row that opens to all of them", async () => {
    mockInbox.seed([sale("a", 1), sale("b", 2), sale("c", 3), sale("other", 4, { data: { eventId: OTHER_BRAND, orderId: ORDER } })]);
    await open();
    expect(shown()).toHaveLength(2);
    expect(screen()).toContain("3 new sales");
    expect(screen()).toContain("Night Market, Lantern Room");
    const [stack] = shown();
    await tap(stack);
    for (const id of ["a", "b", "c"]) {
      expect(screen()).toContain(`Ada bought ticket ${id}`);
      expect(mockInbox.row(id)?.read_at).not.toBeNull();
    }
    expect(mockInbox.row("other")?.read_at).toBeNull();
    await press(byId(`notification-go-${stack}`));
    expect(mockPushed).toEqual([`/event/${EVENT}/orders`]);
  });

  test("two stay apart; a row for four guests counts as four", async () => {
    const free = (id: string, count?: number): FakeRow =>
      hostRow({ id, type: "business.free_ticket_claimed", brand_id: BRAND, created_at: ago(3), data: { event_id: EVENT, event_title: "Night Market", count } });
    mockInbox.seed([free("a"), free("b")]);
    await open();
    expect(shown()).toHaveLength(2);
    await act(async () => { tree.unmount(); });
    mockInbox.seed([free("a", 4), free("b"), free("c")]);
    await open();
    expect(shown()).toHaveLength(1);
    expect(screen()).toContain("6 free tickets claimed");
  });

  test("removing the stack removes every row in it, and Undo brings them all back", async () => {
    mockInbox.seed([sale("a", 1), sale("b", 2), sale("c", 3)]);
    await open();
    await swipe(shown()[0]);
    expect(shown()).toEqual([]);
    await press(byId("notifications-undo"));
    expect(screen()).toContain("3 new sales");
  });
});

describe("messages from Mingla", () => {
  test("News is one row that does not count and opens to every message in full", async () => {
    const long = `First line.\nSecond line. ${"word ".repeat(190)}end.`;
    mockInbox.seed([
      news("one", 2, { body: long, data: { todo: "Update the app.", button: "See plans" }, deep_link: `mingla-business://brand/${BRAND}/payments` }),
      news("two", 60),
      news("old", 90, { type: "business.community_announcement", data: { announcement_id: ANNOUNCEMENT, body_md: "**Bold** news\n\nWith a second line" } }),
    ]);
    await open();
    expect(shown()).toEqual(["news"]);
    expect(screen()).toContain("From Mingla");
    expect(screen()).toContain("News one, and 2 more");
    expect(unreadOnBell()).toBe(0);
    expect(host((p) => String(p.testID ?? "").startsWith("notification-unread-"))).toHaveLength(0);
    expect(buttons("Mark all notifications as read")).toHaveLength(0);
    await tap("news");
    expect(texts()).toContain(long);
    expect(texts()).toContain("What you need to do");
    expect(texts()).toContain("Update the app.");
    expect(texts()).toContain("Bold news\n\nWith a second line");
    await press(buttons("See plans")[0]);
    expect(mockPushed).toEqual([`/brand/${BRAND}/payments`]);
    await press(buttons("What Mingla sends you")[0]);
    expect(mockPushed[1]).toBe("/account/notifications");
  });

  test("an Important update stands alone, counts, and opens in full with its button, even to Home", async () => {
    mockInbox.seed([news("big", 2, { stack: null, body: "The whole message.", data: { importance: "important", todo: "Add your bank.", button: "Go now" }, deep_link: "mingla-business://(tabs)/home" })]);
    await open();
    expect(shown()).toEqual(["big"]);
    expect(unreadOnBell()).toBe(1);
    await tap("big");
    expect(texts()).toEqual(expect.arrayContaining(["The whole message.", "What you need to do", "Add your bank."]));
    await press(buttons("Go now")[0]);
    expect(mockPushed).toEqual(["/(tabs)/home"]);
  });

  test("an alert the team built is an ordinary row that counts", async () => {
    mockInbox.seed([hostRow({ id: "alert", type: "business.custom_alert", brand_id: BRAND, created_at: ago(1), deep_link: "mingla-business://event/create", data: { button: "Make one" } })]);
    await open();
    expect(unreadOnBell()).toBe(1);
    await tap("alert");
    await press(buttons("Make one")[0]);
    expect(mockPushed).toEqual(["/event/create"]);
  });

  test("an old link opens its message; one that is not theirs says it is no longer here", async () => {
    mockParams = { update: ANNOUNCEMENT };
    mockInbox.seed([
      ...Array.from({ length: 30 }, (_, i) => news(`n${i}`, i + 1)),
      news("old", 9000, { type: "business.community_announcement", title: "The old one", data: { announcement_id: ANNOUNCEMENT, body_md: "Its words" } }),
    ]);
    await open();
    expect(byId("notification-opened-news")).toBeDefined();
    expect(screen()).toContain("The old one");
    expect(mockInbox.row("old")?.read_at).not.toBeNull();
    await act(async () => { tree.unmount(); });
    mockInbox.seed([news("one", 1)]);
    await open();
    expect(screen()).toContain("This update is no longer here");
    expect(byId("notification-opened-news")).toBeUndefined();
  });
});

describe("Mingla team", () => {
  const team = (id: string, minutes: number, over: Partial<FakeRow> = {}): FakeRow =>
    hostRow({ id, type: "business.team_message", stack: "mingla_team", title: `Team ${id}`, created_at: ago(minutes),
      in_app_suppressed_at: ago(minutes), data: { messageId: `m-${id}` }, ...over });
  const seed = (): void => mockInbox.seed(
    [team("a", 1), team("unsent", 2), team("work", 3, { type: "admin.card_message", data: {} })],
    { team_messages: [{ id: "m-a", type: "", created_at: "", deleted_at: null }, { id: "m-unsent", type: "", created_at: "", deleted_at: "x" }] },
  );

  test("staff see one uncounted row, without unsent messages, that opens the team screen", async () => {
    mockInbox.rpcOverrides.team_badge = () => ({ data: { staff: true }, error: null });
    seed();
    await open();
    await settle();
    expect(shown()).toEqual(["team"]);
    expect(unreadOnBell()).toBe(0);
    await tap("team");
    expect(screen()).toContain("Team work");
    expect(screen()).not.toContain("Team unsent");
    await press(buttons("Open in Mingla team")[0]);
    expect(mockPushed).toEqual(["/team"]);
  });

  test("someone who left the team sees none of it", async () => {
    mockInbox.rpcOverrides.team_badge = () => ({ data: { staff: false }, error: null });
    seed();
    await open();
    await settle();
    expect(shown()).toEqual([]);
    expect(screen()).toContain("You're all caught up");
  });
});

describe("brands", () => {
  test("Mark all read reaches every row of this brand, loaded or not, and no other brand's", async () => {
    mockInbox.seed([
      ...Array.from({ length: 120 }, (_, i) => hostRow({ id: `mine${i}`, brand_id: BRAND, created_at: ago(i + 1) })),
      hostRow({ id: "wide", created_at: ago(2) }),
      hostRow({ id: "theirs", brand_id: OTHER_BRAND, created_at: ago(1) }),
    ]);
    await open();
    expect(shown()).not.toContain("theirs");
    await press(buttons("Mark all notifications as read")[0]);
    expect(mockInbox.row("mine119")?.read_at).not.toBeNull();
    expect(mockInbox.row("wide")?.read_at).not.toBeNull();
    expect(mockInbox.row("theirs")?.read_at).toBeNull();
  });

  test("changing brand changes the list, and Clear read keeps the other brand's rows", async () => {
    mockInbox.seed([
      hostRow({ id: "mine", brand_id: BRAND, read_at: ago(1), created_at: ago(5) }),
      hostRow({ id: "theirs", brand_id: OTHER_BRAND, read_at: ago(1), created_at: ago(6) }),
    ]);
    await open();
    expect(shown()).toEqual(["mine"]);
    mockBrand = { id: OTHER_BRAND, displayName: "Harmattan Club" };
    await redraw();
    expect(shown()).toEqual(["theirs"]);
    await press(byId("notifications-more"));
    await press(byId("notifications-clear-read"));
    expect(screen()).toContain("1 cleared");
    expect(mockInbox.row("theirs")?.deleted_at).not.toBeNull();
    expect(mockInbox.row("mine")?.deleted_at).toBeNull();
  });

  test("with no brand picked, only rows about no brand are marked", async () => {
    mockBrand = null;
    mockInbox.seed([hostRow({ id: "wide", created_at: ago(1) }), hostRow({ id: "mine", brand_id: BRAND, created_at: ago(2) })]);
    await open();
    await press(buttons("Mark all notifications as read")[0]);
    expect(mockInbox.row("wide")?.read_at).not.toBeNull();
    expect(mockInbox.row("mine")?.read_at).toBeNull();
  });
});

describe("whose rows these are (#4677, #1142)", () => {
  const guestApp = (id: string, over: Partial<FakeRow> = {}): FakeRow =>
    hostRow({ id, type: "friend_request_received", created_at: ago(1), read_at: ago(1), ...over });

  test("the bell's number is this brand's unread rows plus those about no brand", async () => {
    mockInbox.seed([
      hostRow({ id: "mine", brand_id: BRAND, created_at: ago(1) }),
      hostRow({ id: "wide", created_at: ago(2) }),
      hostRow({ id: "read", brand_id: BRAND, read_at: ago(1), created_at: ago(3) }),
      hostRow({ id: "theirs", brand_id: OTHER_BRAND, created_at: ago(4) }),
      news("n", 5),
    ]);
    await open();
    const bell = client.getQueryData<{ brand_id: string | null; read_at: string | null }[]>(businessNotificationKeys.all("me")) ?? [];
    expect(brandScopedUnreadCount(bell, BRAND)).toBe(2);
    expect(host((p) => String(p.testID ?? "").startsWith("notification-unread-"))).toHaveLength(2);
  });

  test("Clear read leaves unread rows and the guest app's rows; when it fails every row is back in place", async () => {
    mockInbox.seed([
      hostRow({ id: "read", brand_id: BRAND, read_at: ago(1), created_at: ago(1) }),
      hostRow({ id: "unread", brand_id: BRAND, created_at: ago(2) }),
      guestApp("guest"),
    ]);
    await open();
    expect(shown()).toEqual(["read", "unread"]);
    mockInbox.rpcOverrides.inbox_remove_v1 = () => ({ data: null, error: { message: "boom" } });
    await press(byId("notifications-more"));
    await press(byId("notifications-clear-read"));
    expect(shown()).toEqual(["read", "unread"]);
    delete mockInbox.rpcOverrides.inbox_remove_v1;
    await press(byId("notifications-more"));
    await press(byId("notifications-clear-read"));
    expect(shown()).toEqual(["unread"]);
    expect(mockInbox.row("guest")?.deleted_at).toBeNull();
  });

  test("a row removed on another device leaves this list; the guest app's live rows never enter it", async () => {
    mockInbox.seed([sale("a", 1), hostRow({ id: "b", brand_id: BRAND, created_at: ago(2) })]);
    await open();
    mockInbox.add(guestApp("guest"));
    await act(async () => {
      mockInbox.live("UPDATE", { ...sale("a", 1), deleted_at: ago(0) });
      mockInbox.live("INSERT", guestApp("guest"));
    });
    await settle();
    expect(shown()).toEqual(["b"]);
  });
});

describe("more than fifty", () => {
  test("the end of the list brings the next fifty, down to the last, whatever shares a time", async () => {
    mockInbox.seed(Array.from({ length: 170 }, (_, i) =>
      hostRow({ id: `r${String(i).padStart(4, "0")}`, brand_id: BRAND, created_at: ago(Math.floor(i / 3) + 1) })));
    await open();
    expect(shown()).toHaveLength(50);
    for (let page = 0; page < 4; page += 1) {
      const list = tree.root.findAll((n) => (n.type as unknown) === "SectionList")[0];
      await act(async () => { (list.props.onEndReached as () => void)(); });
      await settle();
    }
    const ids = shown();
    expect(ids).toHaveLength(170);
    expect(new Set(ids).size).toBe(170);
  });

  test("a brand with few rows among many of another brand's still fills its list", async () => {
    mockInbox.seed([
      ...Array.from({ length: 150 }, (_, i) => hostRow({ id: `t${i}`, brand_id: OTHER_BRAND, created_at: ago(i + 1) })),
      hostRow({ id: "mine", brand_id: BRAND, created_at: ago(300) }),
    ]);
    await open();
    await settle();
    expect(shown()).toEqual(["mine"]);
  });
});

describe("removing", () => {
  test("Undo shows for six seconds and brings back exactly that row", async () => {
    mockInbox.seed([sale("a", 1), hostRow({ id: "b", brand_id: BRAND, created_at: ago(2) })]);
    await open();
    await swipe("a");
    expect(shown()).toEqual(["b"]);
    expect(mockInbox.row("a")?.deleted_at).not.toBeNull();
    expect(screen()).toContain("Removed");
    await settle(5_900);
    await press(byId("notifications-undo"));
    expect(shown()).toEqual(["a", "b"]);
    expect(mockInbox.row("a")?.deleted_at).toBeNull();
    await swipe("b");
    await settle(6_100);
    expect(byId("notifications-undo")).toBeUndefined();
    expect(mockInbox.row("b")?.deleted_at).not.toBeNull();
  });

  test("Undo still works when the list was read again in between", async () => {
    mockInbox.seed([sale("a", 1)]);
    await open();
    await swipe("a");
    await act(async () => { await client.refetchQueries({ queryKey: businessNotificationKeys.all("me") }); });
    expect(shown()).toEqual([]);
    await press(byId("notifications-undo"));
    expect(shown()).toEqual(["a"]);
  });

  test("a refresh that started before the removal does not bring the row back", async () => {
    mockInbox.seed([sale("a", 1), hostRow({ id: "b", brand_id: BRAND, created_at: ago(2) })]);
    await open();
    const answer = mockInbox.holdReads();
    void client.refetchQueries({ queryKey: businessNotificationKeys.all("me") });
    await swipe("a");
    answer();
    await settle();
    expect(shown()).toEqual(["b"]);
  });

  test("when it could not be removed the row comes back and says so", async () => {
    mockInbox.seed([sale("a", 1)]);
    mockInbox.rpcOverrides.inbox_remove_v1 = () => ({ data: null, error: { message: "no signal" } });
    await open();
    await swipe("a");
    expect(shown()).toEqual(["a"]);
    expect(screen()).toContain("Couldn't remove that. Try again.");
  });

  test("Clear read counts the rows this phone never loaded, and Undo brings those back too", async () => {
    mockInbox.seed(Array.from({ length: 130 }, (_, i) => hostRow({ id: `r${i}`, brand_id: BRAND, read_at: ago(1), created_at: ago(i + 1) })));
    await open();
    await press(byId("notifications-more"));
    await press(byId("notifications-clear-read"));
    expect(screen()).toContain("130 cleared");
    expect(shown()).toEqual([]);
    await press(byId("notifications-undo"));
    expect(mockInbox.row("r129")?.deleted_at).toBeNull();
    expect(shown().length).toBeGreaterThanOrEqual(50);
  });

  test("a screen reader can remove a row, and go to its screen, without swiping", async () => {
    mockInbox.seed([sale("a", 1)]);
    await open();
    const row = byId("notification-main-a") as ReactTestInstance;
    expect((row.props.accessibilityActions as { label?: string }[]).map((x) => x.label)).toEqual([undefined, "View order", "Remove"]);
    await act(async () => { (row.props.onAccessibilityAction as (e: object) => void)({ nativeEvent: { actionName: "remove" } }); });
    await settle();
    expect(shown()).toEqual([]);
  });
});

describe("Android's own keys", () => {
  afterEach(() => { mockOS = "ios"; });

  test("the list ends above the button bar, so no row shows through it", async () => {
    mockOS = "android";
    mockInbox.seed([sale("a", 1)]);
    await open();
    const page = await phoneLayout(tree as never, act as never, { width: 375, height: 700, fontScale: 1 });
    const list = page.box("notifications-list");
    expect(list.y + list.height).toBe(700 - 48);
  });

  test("Back with the menu open closes the menu and nothing else; the next Back is the screen's", async () => {
    mockOS = "android";
    mockInbox.seed([sale("a", 1)]);
    await open();
    expect(mockBack).toHaveLength(0);
    await act(async () => {
      for (const node of tree.root.findAll((n) => typeof n.type === "string" && typeof n.props.onLayout === "function")) {
        (node.props.onLayout as (event: object) => void)({ nativeEvent: { layout: { x: 0, y: 0, width: 375, height: 60 } } });
      }
    });
    await press(byId("notifications-more"));
    expect(byId("notifications-menu")).toBeDefined();
    let used = false;
    await act(async () => { used = mockBack[mockBack.length - 1](); });
    expect(used).toBe(true);
    expect(byId("notifications-menu")).toBeUndefined();
    expect(shown()).toEqual(["a"]);
    expect(mockPushed).toEqual([]);
    expect(mockBack).toHaveLength(0);
  });
});

describe("states", () => {
  test("empty, failed with Try again, and offline with the rows already here", async () => {
    await open();
    expect(screen()).toContain("You're all caught up");
    await act(async () => { tree.unmount(); });
    mockInbox.failReads("down");
    await open();
    expect(screen()).toContain("Couldn't load your notifications");
    mockInbox.failReads(null);
    mockInbox.seed([sale("a", 1)]);
    await press(buttons("Try again")[0]);
    expect(shown()).toEqual(["a"]);
    mockNetwork = "offline";
    await redraw();
    expect(shown()).toEqual(["a"]);
    expect(screen()).toContain("You're offline");
    expect(tree.root.findAll((n) => (n.type as unknown) === "Swipeable")[0].props.enabled).toBe(false);
    expect((byId("notification-main-a")?.props.accessibilityActions as { name: string }[]).map((x) => x.name)).not.toContain("remove");
  });

  test("signed out, nothing is read or shown", async () => {
    mockUser = null;
    mockInbox.seed([sale("a", 1)]);
    await open();
    expect(shown()).toEqual([]);
  });

  test("no text is limited to a number of lines, the title included", async () => {
    mockInbox.seed([dispute(), sale("a", 1), sale("b", 2), sale("c", 3), news("n", 4)]);
    await open();
    await tap(shown()[1]);
    const limited = tree.root.findAll((n) => (n.type as unknown) === "Text" && n.props.numberOfLines !== undefined);
    expect(limited.map(words)).toEqual([]);
    // The title is not left to the system's shrink-to-fit, which web does not have.
    expect(tree.root.findAll((n) => n.props.adjustsFontSizeToFit !== undefined)).toEqual([]);
  });

  test("a button keeps its own width: the icons go under it when both do not fit", async () => {
    mockInbox.seed([news("n", 4)]);
    await open();
    await tap(shown()[0]);
    const button = buttons("What Mingla sends you")[0];
    const styles: Record<string, unknown>[] = [];
    for (let n = (button as unknown as { parent: { props: { style?: unknown }; parent: unknown } | null }).parent; n && styles.length < 40; n = n.parent as typeof n) {
      styles.push(Object.assign({}, ...[n.props.style].flat(9).filter((x) => x && typeof x === "object")) as Record<string, unknown>);
    }
    const foot = styles.findIndex((style) => style.flexWrap === "wrap");
    expect(foot).toBeGreaterThan(0);
    // Nothing between the button and the row that wraps gives the button a basis of zero.
    expect(styles.slice(0, foot).every((style) => style.flex === undefined && style.flexBasis === undefined)).toBe(true);
  });

  test("every change goes through the three inbox functions", async () => {
    mockInbox.seed([dispute(), sale("a", 1)]);
    await open();
    await tap("a");
    await swipe("a");
    await press(byId("notifications-undo"));
    await press(buttons("Mark all notifications as read")[0]);
    expect(mockInbox.directWrites).toEqual([]);
    const names = mockInbox.rpcCalls.map((c) => c.name).filter((n) => n.startsWith("inbox_") && n !== "inbox_open_v1");
    expect(new Set(names)).toEqual(new Set(["inbox_read_v1", "inbox_remove_v1", "inbox_restore_v1"]));
    expect(mockInbox.rpcCalls.filter((c) => c.name.startsWith("inbox_")).every((c) => c.args.p_app === "host")).toBe(true);
  });
});
