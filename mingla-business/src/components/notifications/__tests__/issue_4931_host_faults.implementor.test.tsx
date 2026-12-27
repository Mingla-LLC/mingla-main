/* eslint-disable import/first */
/**
 * #4931 — three faults found on a phone, on the real route, list and hook over an
 * in-memory table: an old announcement opened folded when the app had been closed
 * (H5), a read row lost its place and button before it was dealt with (H2), a row
 * opened under a long open one landed with its heading off screen (H3), an
 * invitation from another brand never showed (H6), an ask passed for dealt with
 * when the first check of it failed (H7), and the other rows sent to someone who
 * is not on the brand they name never showed either (H8).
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
  create: (element: React.ReactElement, options?: { createNodeMock: (element: React.ReactElement) => unknown }) => ReactTestRenderer;
  act: (run: () => Promise<void>) => Promise<void>;
};
const { act } = TestRenderer;

const mockInbox = createFakeHostInbox();
let mockUser: { id: string } | null = { id: "me" };
let mockBrand: { id: string; displayName: string } | null = null;
let mockParams: Record<string, string> = {};
let mockNetwork = "online";
let mockItem: { found: boolean; brandId: string | null } | null = null;
let mockMember: boolean | null = true;
const mockPushed: string[] = [];
const mockScrolls: unknown[] = [];
const mockJumps: unknown[] = [];
let mockReady = true;
let mockReduced = false;
let mockFocus: (() => void) | null = null;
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
    R.useImperativeHandle(ref, () => ({
      scrollToLocation: (to: unknown) => mockJumps.push(to),
      getScrollResponder: () => ({ scrollTo: (to: unknown) => mockScrolls.push(to) }),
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
  return { ...actual, __esModule: true, useReducedMotion: () => mockReduced };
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
  useFocusEffect: (run: () => void) => {
    mockFocus = run;
    jest.requireActual<typeof import("react")>("react").useEffect(run, [run]);
  },
}));
jest.mock("../../../services/supabase", () => ({ supabase: mockInbox.supabase }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: mockReady, user: mockUser }) }));
jest.mock("../../../hooks/useCurrentBrand", () => ({ useCurrentBrand: () => mockBrand }));
jest.mock("../../../services/oneSignalService", () => ({ clearNotificationBadge: jest.fn() }));
jest.mock("../../ui/useTurnoutNetworkState", () => ({ useTurnoutNetworkState: () => mockNetwork }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../../hooks/useShimmer", () => ({ useShimmer: () => ({ value: 0.5 }) }));
jest.mock("../../../utils/hapticFeedback", () => ({ HapticFeedback: { success: jest.fn(), buttonPress: jest.fn() } }));
jest.mock("../LazyPushOffBanner", () => ({ LazyPushOffBanner: "PushOff" }));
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
  mockReady = true;
  mockReduced = false;
  for (const list of [mockScrolls, mockJumps, mockPushed, mockNotices, mockBrandSwitches, mockInbox.rpcCalls, mockInbox.directWrites]) list.length = 0;
  for (const key of Object.keys(mockInbox.rpcOverrides)) delete mockInbox.rpcOverrides[key];
  mockInbox.failReads(null);
  mockInbox.seed([]);
  mockInbox.waiting.open.clear();
  mockInbox.waiting.done.clear();
});
afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  client?.clear();
  jest.useRealTimers();
});

describe("H5: an old announcement, opened with the app closed", () => {
  const LANTERN = { id: BRAND, displayName: "Lantern Room" };
  const update = (over: Partial<FakeRow> = {}): FakeRow =>
    news("welcome", 300, { type: "business.community_announcement", title: "A new welcome",
      body: "The whole welcome message.", data: { announcement_id: ANNOUNCEMENT }, ...over });

  test("the message stays open when the brand arrives after it", async () => {
    mockBrand = null;
    mockParams = { update: ANNOUNCEMENT };
    mockInbox.seed([sale("a", 1), news("n1", 2), update()]);
    await open();
    expect(screen()).toContain("The whole welcome message.");
    mockJumps.length = 0;
    mockBrand = LANTERN;
    await redraw();
    expect(shown()).toContain("a");
    expect(screen()).toContain("The whole welcome message.");
    // The brand's own rows came in above it, so the list goes back to it.
    expect(mockJumps).toHaveLength(1);
  });

  test("so does From Mingla, for a link with no announcement in it", async () => {
    mockBrand = null;
    mockParams = { open: "news" };
    mockInbox.seed([sale("a", 1), news("n1", 2, { body: "The first news in full." }), news("n2", 3)]);
    await open();
    mockBrand = LANTERN;
    await redraw();
    expect(screen()).toContain("The first news in full.");
  });

  test("a link waits for the person to be signed in", async () => {
    mockReady = false;
    mockUser = null;
    mockBrand = null;
    mockParams = { open: "news" };
    mockInbox.seed([news("n1", 2, { body: "The first news in full." }), news("n2", 3)]);
    await open();
    mockReady = true;
    mockUser = { id: "me" };
    await redraw();
    expect(screen()).toContain("The first news in full.");
  });

  test("changing from one brand to another still folds, also by way of no brand", async () => {
    mockInbox.seed([news("n1", 2, { body: "The first news in full." })]);
    await open();
    await tap("news");
    expect(byId("notification-opened-news")).toBeDefined();
    mockBrand = null;
    await redraw();
    mockBrand = LANTERN;
    await redraw();
    expect(byId("notification-opened-news")).toBeDefined();
    mockBrand = { id: OTHER_BRAND, displayName: "Harmattan Club" };
    await redraw();
    expect(byId("notification-opened-news")).toBeUndefined();
  });
});

describe("H3: opening a row under a long open one", () => {
  /** Where the list and the row are on screen when they are measured. */
  const place = async (row: { y: number; height: number }, reduced = false): Promise<void> => {
    mockReduced = reduced;
    mockInbox.seed([news("n1", 1), news("n2", 2), ...["a", "b", "c", "d"].map((id, i) => sale(id, 10 + i))]);
    client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    await act(async () => {
      tree = TestRenderer.create(draw(), {
        createNodeMock: (element) => {
          const { style } = element.props as { style?: unknown };
          // The list's frame fills what is left; a row never does.
          const isRow = !([style].flat(9) as { flex?: number }[]).some((part) => part && part.flex === 1);
          return { measureInWindow: (say: (x: number, y: number, w: number, h: number) => void) =>
            isRow ? say(0, row.y, 375, row.height) : say(0, 100, 375, 600) };
        },
      });
    });
    await settle();
    await tap("news");
    await settle(500);
    await act(async () => {
      const list = tree.root.findAll((n) => (n.type as unknown) === "SectionList")[0];
      (list.props.onScroll as (e: object) => void)({ nativeEvent: { contentOffset: { y: 2000 } } });
    });
    mockScrolls.length = 0;
    await tap(shown().find((id) => id !== "news") as string);
    await settle(500);
  };

  test("the row's heading comes into view when the fold left it above the list", async () => {
    await place({ y: -400, height: 1500 });
    // 500 above the list's top, and a little air.
    expect(mockScrolls).toEqual([{ y: 2000 - 500 - 12, animated: true }]);
  });

  test("at once, with Reduce Motion", async () => {
    await place({ y: -400, height: 1500 }, true);
    expect(mockScrolls).toEqual([{ y: 2000 - 500 - 12, animated: false }]);
  });

  test("a tall row that starts in view keeps its heading, and one already in view stays put", async () => {
    await place({ y: 300, height: 1500 });
    expect(mockScrolls).toEqual([{ y: 2200, animated: true }]);
    await act(async () => { tree.unmount(); });
    await place({ y: 300, height: 100 });
    expect(mockScrolls).toEqual([]);
  });
});

describe("H2: read is not done", () => {
  const approval = (over: Partial<FakeRow> = {}): FakeRow =>
    hostRow({ id: "ask", type: "business.rsvp_approval_requested", title: "Cat wants to come to Supper", short_line: "Waiting for your approval",
      brand_id: BRAND, data: { eventId: EVENT }, deep_link: `mingla-business://event/${EVENT}/rsvps`, created_at: ago(50), ...over });
  const inNeeds = (): string[] => {
    const list = tree.root.findAll((n) => (n.type as unknown) === "SectionList")[0];
    return (list.props.sections as { key: string; data: { id: string }[] }[]).filter((s) => s.key === "needs").flatMap((s) => s.data.map((i) => i.id));
  };
  const reopen = async (): Promise<void> => {
    await act(async () => { tree.unmount(); });
    await open();
  };
  const back = async (): Promise<void> => {
    await act(async () => { mockFocus?.(); });
    await settle();
  };
  const clearRead = async (): Promise<void> => {
    await press(byId("notifications-more"));
    await press(byId("notifications-clear-read"));
  };

  test("a request that was read keeps its place and its button, next time too, and its dot and count go", async () => {
    mockInbox.waiting.open.add("ask");
    mockInbox.seed([sale("new", 1), approval()]);
    await open();
    await tap("ask");
    await press(byId("notification-fold-ask"));
    await reopen();
    expect(inNeeds()).toEqual(["ask"]);
    expect(buttons("Review guests")).toHaveLength(1);
    expect(unreadOnBell()).toBe(1);
  });

  test("Mark all as read leaves it too", async () => {
    mockInbox.waiting.open.add("ask");
    mockInbox.seed([approval()]);
    await open();
    await press(buttons("Mark all notifications as read")[0]);
    await reopen();
    expect(inNeeds()).toEqual(["ask"]);
    expect(buttons("Review guests")).toHaveLength(1);
    expect(unreadOnBell()).toBe(0);
  });

  test("it leaves when it is dealt with: at once on coming back, and also when a teammate did it before it was read", async () => {
    mockInbox.waiting.open.add("ask");
    mockInbox.seed([approval()]);
    await open();
    await press(buttons("Review guests")[0]);
    expect(inNeeds()).toEqual(["ask"]);
    mockInbox.waiting.open.clear();
    mockInbox.waiting.done.add("ask");
    await back();
    expect(inNeeds()).toEqual([]);
    expect(shown()).toEqual(["ask"]);
    mockInbox.seed([approval()]);
    await reopen();
    expect(mockInbox.row("ask")?.read_at).toBeNull();
    expect(inNeeds()).toEqual([]);
  });

  test("Clear read leaves it, and removing it by hand does not", async () => {
    mockInbox.waiting.open.add("ask");
    mockInbox.seed([approval({ read_at: ago(5) }), sale("old", 60, { read_at: ago(5) })]);
    await open();
    await clearRead();
    expect(shown()).toEqual(["ask"]);
    expect(screen()).toContain("1 cleared");
    await clearRead();
    expect(screen()).toContain("Nothing read to clear");
    await swipe("ask");
    expect(shown()).toEqual([]);
    await press(byId("notifications-undo"));
    expect(inNeeds()).toEqual(["ask"]);
  });

  test("Clear read does not take it away even for a moment", async () => {
    mockInbox.waiting.open.add("ask");
    mockInbox.seed([approval({ read_at: ago(5) }), sale("old", 60, { read_at: ago(5) })]);
    await open();
    mockInbox.rpcOverrides.inbox_remove_v1 = () => new Promise(() => undefined);
    await clearRead();
    expect(shown()).toEqual(["ask"]);
  });

  test("one that began to wait again since the last answer comes back after Clear read", async () => {
    mockInbox.seed([approval({ read_at: ago(5) }), sale("old", 60, { read_at: ago(5) })]);
    await open();
    expect(inNeeds()).toEqual([]);
    mockInbox.waiting.open.add("ask");
    await clearRead();
    await settle();
    expect(inNeeds()).toEqual(["ask"]);
    expect(shown()).toEqual(["ask"]);
  });

  test("a read one older than the first page still shows, also after a refresh", async () => {
    mockInbox.waiting.open.add("ask");
    mockInbox.seed([
      ...Array.from({ length: 150 }, (_, i) => hostRow({ id: `r${String(i).padStart(3, "0")}`, brand_id: BRAND, created_at: ago(i + 1) })),
      approval({ read_at: ago(5), created_at: ago(5000) }),
    ]);
    await open();
    await settle();
    expect(inNeeds()).toEqual(["ask"]);
    await act(async () => { await client.invalidateQueries(); });
    await settle();
    expect(inNeeds()).toEqual(["ask"]);
  });

  test("nothing is drawn until the first answer, so no row moves", async () => {
    let say: () => void = () => undefined;
    const asked = new Promise<void>((done) => { say = done; });
    mockInbox.rpcOverrides.inbox_open_v1 = async () => { await asked; return { data: { open: ["read"], done: [] }, error: null }; };
    mockInbox.seed([sale("new", 1), approval({ id: "read", read_at: ago(5) })]);
    await open();
    expect(byId("notifications-loading")).toBeDefined();
    expect(shown()).toEqual([]);
    say();
    await settle();
    expect(shown()).toEqual(["read", "new"]);
  });
});

const refuse = (): { data: null; error: { message: string } } => ({ data: null, error: { message: "no" } });
const groupOfRow = (id: string): string | undefined => {
  const list = tree.root.findAll((n) => (n.type as unknown) === "SectionList")[0];
  return (list.props.sections as { key: string; data: { id: string }[] }[]).find((s) => s.data.some((i) => i.id === id))?.key;
};

describe("H6: an invitation to a team", () => {
  const invite = (over: Partial<FakeRow> = {}): FakeRow =>
    hostRow({ id: "invite", type: "business.brand_invite_pending", title: "You're invited to Harmattan Club", short_line: "Join this team",
      brand_id: OTHER_BRAND, data: { invitationId: ORDER }, deep_link: "mingla-business://home", created_at: ago(9), ...over });
  const theirs = sale("theirs", 2, { brand_id: OTHER_BRAND });

  test.each([["with another brand open", true], ["with no brand at all", false]])(
    "%s it is in Needs you, counts, and opens the place to accept", async (_when, hasBrand) => {
      if (!hasBrand) mockBrand = null;
      mockInbox.waiting.open.add("invite");
      mockInbox.seed([theirs, invite(), invite({ id: "someone", user_id: "someone" })]);
      await open();
      expect(shown()).toEqual(["invite"]);
      expect(groupOfRow("invite")).toBe("needs");
      const bell = client.getQueryData<{ brand_id: string | null; read_at: string | null; type: string }[]>(businessNotificationKeys.all("me")) ?? [];
      expect(brandScopedUnreadCount(bell, mockBrand?.id ?? null)).toBe(1);
      mockMember = false;
      await press(buttons("See invitation")[0]);
      expect(mockNotices).toEqual([]);
      expect(mockBrandSwitches).toEqual([]);
      expect(mockPushed).toEqual([`/pending-brand-invite?invitationId=${ORDER}`]);
      // Accepted, declined, withdrawn or expired: the server no longer names it.
      mockInbox.waiting.open.clear();
      await act(async () => { mockFocus?.(); });
      await settle();
      expect(groupOfRow("invite")).toBe("today");
      expect(buttons("See invitation")).toEqual([]);
    });

  test("Mark all as read reads it, and not the other brand's rows", async () => {
    mockInbox.waiting.open.add("invite");
    mockInbox.seed([theirs, invite()]);
    await open();
    await press(buttons("Mark all notifications as read")[0]);
    expect(mockInbox.row("invite")?.read_at).not.toBeNull();
    expect(mockInbox.row("theirs")?.read_at).toBeNull();
    expect(groupOfRow("invite")).toBe("needs");
  });

  test.each([["with a brand open", true], ["with none", false]])("Clear read, %s, takes a settled one and leaves one that waits", async (_when, hasBrand) => {
    if (!hasBrand) mockBrand = null;
    const read = { read_at: ago(5) };
    mockInbox.seed([invite(read), invite({ id: "settled", ...read }), { ...theirs, ...read }]);
    // It began to wait after the list last asked.
    await open();
    mockInbox.waiting.open.add("invite");
    await press(byId("notifications-more"));
    await press(byId("notifications-clear-read"));
    await settle();
    expect(mockInbox.row("settled")?.deleted_at).not.toBeNull();
    expect(mockInbox.row("invite")?.deleted_at).toBeNull();
    expect(mockInbox.row("theirs")?.deleted_at).toBeNull();
    expect(shown()).toEqual(["invite"]);
    expect(groupOfRow("invite")).toBe("needs");
  });
});

describe("H7: the first check of what waits fails", () => {
  const FAILED = "Couldn't load your notifications";
  const payout = (over: Partial<FakeRow> = {}): FakeRow =>
    hostRow({ id: "payout", type: "business.payout_failed", title: "Payout couldn't be sent", brand_id: BRAND, data: { brandId: BRAND },
      deep_link: `mingla-business://brand/${BRAND}/payments`, created_at: ago(20), read_at: ago(5), ...over });
  const failing = (): void => { mockInbox.rpcOverrides.inbox_open_v1 = refuse; };
  const working = (): void => { delete mockInbox.rpcOverrides.inbox_open_v1; };

  test("it is said, with Try again; what loaded stays; an ask keeps its button, read or not", async () => {
    failing();
    mockInbox.seed([sale("new", 1), payout(), payout({ id: "fresh", read_at: null })]);
    await open();
    expect(screen()).toContain(FAILED);
    expect(shown()).toEqual(["new", "payout", "fresh"]);
    expect(buttons("Open payments")).toHaveLength(2);
    expect(groupOfRow("fresh")).toBe(groupOfRow("payout"));
    mockInbox.waiting.open.add("payout");
    mockInbox.waiting.done.add("fresh");
    working();
    await press(byId("notifications-try-again"));
    expect(screen()).not.toContain(FAILED);
    expect(groupOfRow("payout")).toBe("needs");
    expect(groupOfRow("fresh")).toBe("today");
    expect(buttons("Open payments")).toHaveLength(1);
  });

  test("an empty list is not all caught up", async () => {
    failing();
    await open();
    expect(screen()).toContain(FAILED);
    expect(screen()).not.toContain("all caught up");
  });

  test("an answer with no lists in it is no answer", async () => {
    mockInbox.rpcOverrides.inbox_open_v1 = () => ({ data: null, error: null });
    mockInbox.seed([payout()]);
    await open();
    expect(screen()).toContain(FAILED);
  });

  test("it recovers by itself when the list is next read", async () => {
    failing();
    mockInbox.waiting.open.add("payout");
    mockInbox.seed([payout()]);
    await open();
    working();
    await settle(1_000);
    await act(async () => { await client.refetchQueries({ queryKey: businessNotificationKeys.all("me"), exact: true }); });
    await settle();
    expect(screen()).not.toContain(FAILED);
    expect(groupOfRow("payout")).toBe("needs");
    // And while it goes on failing, one read of the list is one question.
    const asked = mockInbox.rpcCalls.filter((c) => c.name === "inbox_open_v1").length;
    await settle(120_000);
    expect(mockInbox.rpcCalls.filter((c) => c.name === "inbox_open_v1")).toHaveLength(asked);
  });

  test("a failed pull keeps the last answer, for another brand too, and never for another person", async () => {
    mockInbox.waiting.open.add("payout");
    mockInbox.seed([payout(), payout({ id: "other", brand_id: OTHER_BRAND }), payout({ id: "hers", user_id: "her" })]);
    await open();
    failing();
    const list = tree.root.findAll((n) => (n.type as unknown) === "SectionList")[0];
    await act(async () => { ((list.props.refreshControl as { props: { onRefresh: () => void } }).props.onRefresh)(); });
    await settle();
    expect(screen()).not.toContain(FAILED);
    expect(groupOfRow("payout")).toBe("needs");
    mockBrand = { id: OTHER_BRAND, displayName: "Harmattan Club" };
    await redraw();
    // That answer said nothing of this brand's row waiting.
    expect(shown()).toEqual(["other"]);
    expect(groupOfRow("other")).toBe("today");
    mockBrand = { id: BRAND, displayName: "Lantern Room" };
    mockUser = { id: "her" };
    await redraw();
    expect(shown()).toEqual(["hers"]);
    expect(screen()).toContain(FAILED);
  });

  test("Clear read leaves an ask nothing is known of until the server has decided", async () => {
    failing();
    mockInbox.waiting.open.add("payout");
    mockInbox.seed([payout(), payout({ id: "paid" }), sale("old", 30, { read_at: ago(5) })]);
    await open();
    await press(byId("notifications-more"));
    await press(byId("notifications-clear-read"));
    expect(shown()).toEqual(["payout"]);
    expect(screen()).toContain("2 cleared");
  });

  test("and it does not leave even for a moment", async () => {
    failing();
    mockInbox.seed([payout(), sale("old", 30, { read_at: ago(5) })]);
    await open();
    mockInbox.rpcOverrides.inbox_remove_v1 = () => new Promise(() => undefined);
    await press(byId("notifications-more"));
    await press(byId("notifications-clear-read"));
    expect(shown()).toEqual(["payout"]);
  });
});

describe("H8: sent to someone who is not on that brand", () => {
  const theirs = (id: string, type: string, over: Partial<FakeRow> = {}): FakeRow =>
    hostRow({ id, type, title: `Title ${id}`, brand_id: OTHER_BRAND, created_at: ago(9), ...over });
  const removed = theirs("removed", "business.role_removed", { deep_link: "mingla-business://(tabs)/account" });
  const door = theirs("door", "business.door_duty", { deep_link: `mingla-business://event/${EVENT}`, data: { eventId: EVENT, eventKind: "event" } });
  const rsvpDoor = theirs("rsvp-door", "business.door_duty", { deep_link: `mingla-business://rsvp/${EVENT}`, data: { eventId: EVENT, eventKind: "rsvp" } });
  const split = theirs("split", "business.partner_first_split", { deep_link: "mingla-business://partner/earnings" });
  const paid = theirs("paid", "business.partner_transfer_completed", { deep_link: "mingla-business://partner/earnings" });
  const asked = theirs("asked", "business.support_new_ticket", { deep_link: `mingla-business://support/${ORDER}`, data: { ticketId: ORDER } });
  /** What someone taken off that team must not see again. */
  const old = [
    sale("sale", 2, { brand_id: OTHER_BRAND }),
    theirs("guest", "business.rsvp_new", { data: { eventId: EVENT } }),
    theirs("message", "business.brand_guest_message", { data: { conversationId: ORDER } }),
    theirs("money", "business.payout_failed", { data: { brandId: OTHER_BRAND } }),
    theirs("team-request", "business.support_new_ticket", { data: { ticketId: ORDER, audience: "brand" } }),
  ];
  const events = (...ids: string[]): Record<string, FakeRow[]> => ({ events: ids.map((id) => ({ id, type: "event", created_at: "", deleted_at: null })) });
  const each: [string, FakeRow, string, string][] = [
    ["taken off a team", removed, "Open account", "/(tabs)/account"],
    ["on the door", door, "Scan tickets", `/event/${EVENT}/scanner`],
    ["on the door of an RSVP event", rsvpDoor, "Scan guests", `/rsvp/${EVENT}/scanner`],
    ["a partner's first earnings", split, "See earnings", "/partner/earnings"],
    ["a partner is paid", paid, "See earnings", "/partner/earnings"],
    ["a new request, to Mingla support", asked, "Open request", `/support/${ORDER}?mode=staff`],
  ];
  const onBell = (): number =>
    brandScopedUnreadCount(client.getQueryData<{ brand_id: string | null; read_at: string | null; type: string }[]>(businessNotificationKeys.all("me")) ?? [], mockBrand?.id ?? null);

  test.each(each.flatMap(([what, row, label, target]) => [true, false].map((hasBrand) =>
    [what, hasBrand ? "another brand open" : "no brand", row, label, target] as const)))(
    "%s, %s: it shows once, counts, and opens a screen they can use", async (_what, when, row, label, target) => {
      if (when === "no brand") mockBrand = null;
      mockMember = false;
      mockInbox.seed([...old, row], events(EVENT));
      await open();
      expect(shown()).toEqual([row.id]);
      expect(onBell()).toBe(1);
      await tap(row.id);
      await press(buttons(label)[0]);
      expect(mockNotices).toEqual([]);
      expect(mockBrandSwitches).toEqual([]);
      expect(mockPushed).toEqual([target]);
    });

  test("the door of an event they cannot open: the row opens out, with no button", async () => {
    mockMember = false;
    mockInbox.seed([door], events());
    await open();
    await tap("door");
    await tap("door");
    expect(shown()).toEqual(["door"]);
    expect(buttons("Scan tickets")).toHaveLength(0);
    expect(mockPushed).toEqual([]);
  });

  test("it arrives while the list is open; that brand's own rows do not", async () => {
    await open();
    for (const row of [...old, removed]) {
      mockInbox.add(row);
      await act(async () => { mockInbox.live("INSERT", row); });
    }
    await settle(1_000);
    expect(shown()).toEqual(["removed"]);
    expect(onBell()).toBe(1);
  });

  test.each([["with a brand open", true], ["with none", false]])("Mark all, then Clear read, %s: these, and none of that brand's own", async (_when, hasBrand) => {
    if (!hasBrand) mockBrand = null;
    const rows = [removed, door, split, paid, asked];
    mockInbox.seed([...old, ...rows], events(EVENT));
    await open();
    await press(buttons("Mark all notifications as read")[0]);
    for (const row of rows) expect(mockInbox.row(row.id)?.read_at).not.toBeNull();
    for (const row of old) expect(mockInbox.row(row.id)?.read_at).toBeNull();
    // None of them can wait, so a failed question about what waits does not hold them.
    mockInbox.seed([...old, ...rows].map((row) => ({ ...row, read_at: ago(5) })), events(EVENT));
    await open();
    mockInbox.rpcOverrides.inbox_open_v1 = refuse;
    await press(byId("notifications-more"));
    await press(byId("notifications-clear-read"));
    await settle();
    for (const row of rows) expect(mockInbox.row(row.id)?.deleted_at).not.toBeNull();
    for (const row of old) expect(mockInbox.row(row.id)?.deleted_at).toBeNull();
  });

  test("Mark all reaches one too old to be loaded", async () => {
    const many = Array.from({ length: 200 }, (_, i) => sale(`s${i}`, i + 1));
    mockInbox.seed([...many, { ...removed, created_at: ago(90_000) }]);
    await open();
    expect(shown()).not.toContain("removed");
    await press(buttons("Mark all notifications as read")[0]);
    expect(mockInbox.row("removed")?.read_at).not.toBeNull();
  });
});

describe("C1: the words that say the list did not load", () => {
  // Both places measure their longest word, which is what keeps it whole (FitLine).
  const measured = (part: string): string =>
    (byId(part)?.findAll((n) => (n.type as unknown) === "Text" && n.props.testID === "fit-title-word") ?? []).map(words).join();

  test("are fitted, in the empty list and above the rows", async () => {
    mockInbox.failReads("no");
    await open();
    expect(measured("notifications-error")).toBe("Couldn't\nload\nyour\nnotifications");
    await act(async () => { tree.unmount(); });
    mockInbox.failReads(null);
    mockInbox.rpcOverrides.inbox_open_v1 = refuse;
    mockInbox.seed([hostRow({ id: "payout", type: "business.payout_failed", brand_id: BRAND, read_at: ago(5) }), sale("a", 1)]);
    await open();
    expect(measured("notifications-check-failed")).toBe("Couldn't\nload\nyour\nnotifications");
  });
});

describe("R3-3: the page scrolls with what is above the first row", () => {
  const inList = (is: (n: ReactTestInstance) => boolean): number =>
    tree.root.findAll((n) => (n.type as unknown) === "SectionList")[0].findAll(is).length;

  test("the notifications-off card is in the scrolling list, with rows and with none", async () => {
    mockInbox.seed([sale("a", 1)]);
    await open();
    expect(inList((n) => (n.type as unknown) === "PushOff")).toBe(1);
    await act(async () => { tree.unmount(); });
    mockInbox.seed([]);
    await open();
    expect(inList((n) => (n.type as unknown) === "PushOff")).toBe(1);
  });

  test("so is the line that says you are offline", async () => {
    mockInbox.seed([sale("a", 1)]);
    await open();
    mockNetwork = "offline";
    await redraw();
    expect(inList((n) => (n.type as unknown) === "View" && n.props.testID === "notifications-offline")).toBe(1);
  });
});
