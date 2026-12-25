import React from "react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockListMessages = jest.fn();
const mockScrollTo = jest.fn();
const mockRefreshGroups = jest.fn(async () => undefined);
const mockSetMuted = jest.fn(async () => undefined);
let mockFileMeta: Record<string, unknown>[] = [];
const mockGroups = [{ conversation_id: "conversation-a", brand_name: "Launch team", member_count: 3, access_kind: "brand", muted: false }];

// #4734: the thread is the Host chat kit's FlatList; this one renders its rows.
jest.mock("react-native", () => ({
  ...(jest.requireActual("react-native") as Record<string, unknown>),
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  FlatList: require("../../hostChat/__tests__/hostChatListProbe").RenderingFlatList,
}));
// #4398: the Team screen now imports the shared Sheet (expo-blur, untransformed ESM here).
jest.mock("../../ui/Sheet", () => ({ Sheet: () => null }));
let mockParams: Record<string, string> = { conversationId: "conversation-a" };
const mockRouterPush = jest.fn();
let mockKeyboardHeight = 0;
jest.mock("../../../wrappers/useKeyboardHeight", () => ({ useKeyboardHeight: () => mockKeyboardHeight }));
jest.mock("expo-router", () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: jest.fn(), push: mockRouterPush, setParams: jest.fn(), replace: jest.fn() }),
}));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }));
jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: mockFileMeta }),
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock("../../../i18n", () => ({ useBusinessMediaTranslation: () => ({ t: (key: string) => key, language: "en" }) }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true, user: { id: "user-a" } }) }));
jest.mock("../../../hooks/useBrandGroups", () => ({
  useBrandGroups: () => ({
    groups: mockGroups,
    refresh: mockRefreshGroups,
  }),
}));
jest.mock("../../../hooks/useBrandGroupMute", () => ({ useBrandGroupMute: () => mockSetMuted }));
jest.mock("../../../services/brandGroupFileMetaService", () => ({ fileMeta: async () => mockFileMeta }));
// #4304 — the details rail shows from 1200px; below that the gallery is full-screen.
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: true, width: 1440 }) }));
jest.mock("../../../services/brandGroupLiveService", () => ({
  listBrandGroupReactions: jest.fn(async () => []),
  listBrandGroupReadState: jest.fn(async () => []),
  addBrandGroupReaction: jest.fn(),
  removeBrandGroupReaction: jest.fn(),
}));
jest.mock("../../../services/brandGroupRosterService", () => ({
  listBrandGroupMembers: jest.fn(async () => ({ members: [], error: null })),
  listBrandGroupMentionCandidates: jest.fn(async () => ({ candidates: [], error: null })),
}));
jest.mock("../../../hooks/useSupportStaff", () => ({ useSupportStaff: () => ({ isStaff: false }) }));
jest.mock("../../../services/brandGroupsService", () => ({
  listBrandGroupMessages: (...args: unknown[]) => mockListMessages(...args),
  markBrandGroupRead: jest.fn(async () => undefined),
  sendBrandGroupMessage: jest.fn(),
}));
const mockChannelCallbacks: ((payload: { new?: { message_type?: unknown } }) => void)[] = [];
jest.mock("../../../services/supabase", () => ({
  supabase: {
    channel: () => ({
      on(_event: string, _filter: unknown, callback: (payload: { new?: { message_type?: unknown } }) => void) {
        mockChannelCallbacks.push(callback);
        return this;
      },
      subscribe() { return this; },
    }),
    removeChannel: jest.fn(async () => undefined),
  },
}));
jest.mock("../../../wrappers/SmartScrollView", () => ({
  ScrollView: (() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const R = require("react");
    return R.forwardRef((props: Record<string, unknown>, ref: React.ForwardedRef<unknown>) => {
      R.useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }));
      return R.createElement("ScrollViewProbe", props, props.children as React.ReactNode);
    });
  })(),
}));
jest.mock("../BrandGroupSignalModal", () => ({ BrandGroupSignalModal: () => null }));
jest.mock("../BrandGroupFilePreviewModal", () => ({
  BrandGroupFilePreviewModal: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("PreviewProbe", props),
}));
jest.mock("../BrandGroupFileUploadSheet", () => ({ BrandGroupFileUploadSheet: () => null }));
jest.mock("../BrandGroupMediaPanel", () => ({
  BrandGroupMediaPanel: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("PanelProbe", props),
}));
jest.mock("../BrandGroupMediaBubble", () => ({
  BrandGroupMediaBubble: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("BubbleProbe", props),
}));
jest.mock("../../media/MediaThumb", () => ({
  MediaThumb: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("MediaThumbProbe", props),
}));
jest.mock("../../ui/Button", () => ({
  Button: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("Pressable", { onPress: props.onPress }, props.label as string),
}));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
// #4304 — the route module also carries the /messages inbox screen (one web
// chunk for both Messages routes); its TopBar is not under test here.
jest.mock("../../ui/TopBar", () => ({ TopBar: () => null }));
jest.mock("../../ui/SafeScreen", () => ({
  SafeScreen: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("SafeScreenProbe", props, props.children as React.ReactNode),
}));
jest.mock("../../ui/Toast", () => ({
  Toast: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ToastProbe", props),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (work: () => void | Promise<void>) => Promise<void>;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const BrandGroupThreadRoute = require("../../../../app/messages/[conversationId]").default as React.ComponentType;

interface Node {
  type: unknown;
  props: Record<string, unknown>;
  findAll: (predicate: (node: Node) => boolean) => Node[];
}
interface Renderer { root: Node; unmount: () => void; update: (node: React.ReactElement) => void }

const message = (id: string, createdAt: string, overrides: Record<string, unknown> = {}) => ({
  id,
  conversation_id: "conversation-a",
  sender_id: "other-user",
  sender_display_name: "Mingla teammate",
  sender_role: "brand",
  content: id,
  created_at: createdAt,
  reply_content: null,
  reply_sender_display_name: null,
  file_id: null,
  file_name: null,
  file_mime: null,
  file_size: null,
  ...overrides,
});

async function mountAndOpenPanel(): Promise<Renderer> {
  let renderer!: Renderer;
  await TestRenderer.act(async () => {
    renderer = TestRenderer.create(<BrandGroupThreadRoute />);
    for (let index = 0; index < 3; index += 1) await Promise.resolve();
  });
  const [mediaButton] = renderer.root.findAll((node) => node.props.accessibilityLabel === "chat.media_a11y");
  await TestRenderer.act(async () => (mediaButton.props.onPress as () => void)());
  return renderer;
}

async function showInChatFromPanel(renderer: Renderer, messageId: string): Promise<void> {
  const [panel] = renderer.root.findAll((node) => node.type === "PanelProbe");
  await TestRenderer.act(async () => {
    (panel.props.onOpenItems as (items: unknown[], fileId: string) => void)([], "selected-file");
  });
  const [preview] = renderer.root.findAll((node) => node.type === "PreviewProbe");
  await TestRenderer.act(async () => {
    (preview.props.onShowInChat as (id: string) => Promise<void>)(messageId);
  });
}

// #4734: message text is the kit's HostChatText (children are its tokens).
const textOf = (node: Node): string => ([] as unknown[]).concat(node.props.children).filter((part) => typeof part === "string").join("");

describe("#3988 rendered Show in chat page search", () => {
  beforeEach(() => {
    mockParams = { conversationId: "conversation-a" };
    mockListMessages.mockReset();
    mockScrollTo.mockReset();
    mockFileMeta = [];
  });

  it("highlights an already-loaded message without loading another page", async () => {
    mockListMessages.mockResolvedValue({ messages: [message("target", "2026-10-24T12:00:00.000Z")], error: null });
    const renderer = await mountAndOpenPanel();
    await showInChatFromPanel(renderer, "target");
    expect(mockListMessages).toHaveBeenCalledTimes(1);
    expect(renderer.root.findAll((node) => node.type === "PanelProbe")).toHaveLength(0);
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("loads two older keyset pages and then reveals the target", async () => {
    mockListMessages
      .mockResolvedValueOnce({ messages: [message("newest", "2026-10-24T12:00:00.000Z")], error: null })
      .mockResolvedValueOnce({ messages: [message("middle", "2026-10-23T12:00:00.000Z")], error: null })
      .mockResolvedValueOnce({ messages: [message("target", "2026-10-22T12:00:00.000Z")], error: null });
    const renderer = await mountAndOpenPanel();
    await showInChatFromPanel(renderer, "target");
    expect(mockListMessages).toHaveBeenCalledTimes(3);
    expect(renderer.root.findAll((node) => node.type === "Text" && textOf(node) === "target").length).toBeGreaterThanOrEqual(1);
    expect(renderer.root.findAll((node) => node.type === "PanelProbe")).toHaveLength(0);
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("stops after ten older pages and surfaces the missing-message notice", async () => {
    mockListMessages.mockImplementation(async (_conversationId: string, before?: string | null) => {
      if (!before) return { messages: [message("newest", "2026-10-24T12:00:00.000Z")], error: null };
      const page = mockListMessages.mock.calls.length - 1;
      return { messages: [message(`older-${page}`, `2026-10-${String(24 - page).padStart(2, "0")}T12:00:00.000Z`)], error: null };
    });
    const renderer = await mountAndOpenPanel();
    await showInChatFromPanel(renderer, "missing");
    expect(mockListMessages).toHaveBeenCalledTimes(11);
    const [toast] = renderer.root.findAll((node) => node.type === "ToastProbe");
    expect(toast.props).toMatchObject({ visible: true, message: "viewer.show_in_chat_missing" });
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("renders a pending 65-second video bubble and a PDF file card", async () => {
    mockFileMeta = [{ fileId: "video-file", durationMs: 65_000, width: 1920, height: 1080, thumbState: "pending" }];
    mockListMessages.mockResolvedValue({
      messages: [
        message("video-message", "2026-10-24T12:00:00.000Z", {
          file_id: "video-file",
          file_name: "recap.mp4",
          file_mime: "video/mp4",
          file_size: 12_000,
        }),
        message("pdf-message", "2026-10-24T11:00:00.000Z", {
          file_id: "pdf-file",
          file_name: "launch-brief-with-a-very-long-name.pdf",
          file_mime: "application/pdf",
          file_size: 4_000,
        }),
      ],
      error: null,
    });
    const renderer = await mountAndOpenPanel();
    const [bubble] = renderer.root.findAll((node) => node.type === "BubbleProbe");
    expect(bubble.props.item).toMatchObject({ fileId: "video-file", kind: "video", durationMs: 65_000, thumbState: "pending" });
    expect(renderer.root.findAll((node) => node.type === "Pressable" && node.props.accessibilityLabel === "Open launch-brief-with-a-very-long-name.pdf")).toHaveLength(1);
    expect(renderer.root.findAll((node) => node.type === "Text" && node.props.children === "launch-brief-with-a-very-long-name.pdf")).toHaveLength(1);
    await TestRenderer.act(async () => renderer.unmount());
  });
});

/**
 * #4734 wave 3 (SC-16) — the Brand group thread is the Host chat kit's
 * inverted list. `focus` / Show in chat must still land on its message, and a
 * selection must survive a new message arriving.
 * FAILS ON REVERT: drop the thread's focusMessageId / focusKey (or the kit's
 * focus effect) and the first two tests fail; reset the selection on refresh
 * and the third fails.
 */
describe("#4734 Brand group thread on the Host chat kit", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const probe = require("../../hostChat/__tests__/hostChatListProbe") as typeof import("../../hostChat/__tests__/hostChatListProbe");
  const pages = (): void => {
    mockListMessages
      .mockResolvedValueOnce({ messages: [message("newest", "2026-10-24T12:00:00.000Z")], error: null })
      .mockResolvedValueOnce({ messages: [message("middle", "2026-10-23T12:00:00.000Z")], error: null })
      .mockResolvedValueOnce({ messages: [message("target", "2026-10-22T12:00:00.000Z")], error: null });
  };
  const list = (renderer: Renderer): Node => renderer.root.findAll((node) => node.type === "FlatListProbe")[0];
  const focusCalls = (): unknown[] => probe.listProbeCalls.filter((call) => call.method === "scrollToIndex").map((call) => call.arg);

  beforeEach(() => {
    mockListMessages.mockReset();
    probe.listProbeCalls.length = 0;
    mockFileMeta = [];
    mockParams = { conversationId: "conversation-a" };
  });

  it("adversarial: Show in chat on a message two pages back lands on ITS row of the inverted (newest-first) list", async () => {
    pages();
    const renderer = await mountAndOpenPanel();
    await showInChatFromPanel(renderer, "target");
    expect(list(renderer).props.inverted).toBe(true);
    // Newest first: newest, its day, middle, its day, target, its day.
    expect(focusCalls()).toEqual([{ index: 4, viewPosition: 0.5, animated: true }]);
    expect(probe.listProbeCalls.filter((call) => call.method === "scrollToEnd")).toEqual([]);
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("a ?focusMessageId= link opens the thread on that message, not on the newest", async () => {
    mockParams = { conversationId: "conversation-a", focusMessageId: "target" };
    pages();
    let renderer!: Renderer;
    await TestRenderer.act(async () => {
      renderer = TestRenderer.create(<BrandGroupThreadRoute />);
      for (let index = 0; index < 12; index += 1) await Promise.resolve();
    });
    expect(mockListMessages).toHaveBeenCalledTimes(3);
    expect(focusCalls()).toEqual([{ index: 4, viewPosition: 0.5, animated: true }]);
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("adversarial: a selection survives a new message arriving", async () => {
    mockListMessages.mockResolvedValue({ messages: [message("first", "2026-10-24T12:00:00.000Z")], error: null });
    const renderer = await mountAndOpenPanel();
    // Select "first" through its message menu.
    const [bubble] = renderer.root.findAll((node) => node.props.testID === "brand-group-bubble-first" && typeof node.props.onLongPress === "function");
    await TestRenderer.act(async () => (bubble.props.onLongPress as () => void)());
    const [menu] = renderer.root.findAll((node) => typeof node.props.onAction === "function" || typeof node.props.onSelect === "function");
    expect(menu).toBeDefined();
    const run = (menu.props.onAction ?? menu.props.onSelect) as (key: string) => void;
    await TestRenderer.act(async () => run("select"));
    expect(renderer.root.findAll((node) => node.props.testID === "brand-group-bubble-first" && typeof node.type === "string")[0].props.style).toEqual(
      expect.arrayContaining([expect.objectContaining({ borderWidth: 2 })]),
    );
    // A new message arrives (the realtime refresh).
    mockListMessages.mockResolvedValue({
      messages: [message("first", "2026-10-24T12:00:00.000Z"), message("second", "2026-10-24T12:05:00.000Z")],
      error: null,
    });
    await TestRenderer.act(async () => {
      // The thread refreshes on every realtime row; drive it through the
      // supabase channel callback the route registered.
      for (const callback of mockChannelCallbacks) callback({ new: { message_type: "text" } });
      for (let index = 0; index < 6; index += 1) await Promise.resolve();
    });
    expect(renderer.root.findAll((node) => node.type === "Text" && textOf(node) === "second").length).toBeGreaterThanOrEqual(1);
    const selected = renderer.root.findAll((node) => node.props.testID === "brand-group-bubble-first" && typeof node.type === "string")[0];
    expect(selected.props.style).toEqual(expect.arrayContaining([expect.objectContaining({ borderWidth: 2 })]));
    // The composer still says one message is selected.
    expect(renderer.root.findAll((node) => node.type === "Text" && /related message selected/.test(textOf(node))).length).toBeGreaterThanOrEqual(1);
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("SC-1: the newest message sits on the composer, which drops its resting padding while the keyboard is up", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { liftedBottomSpacer } = require("../../../wrappers/keyboardClearance") as typeof import("../../../wrappers/keyboardClearance");
    mockKeyboardHeight = 0;
    mockListMessages.mockResolvedValue({ messages: [message("older", "2026-10-24T11:00:00.000Z"), message("latest", "2026-10-24T12:00:00.000Z")], error: null });
    const renderer = await mountAndOpenPanel();
    const bar = (): Node => renderer.root.findAll((node) => node.props.testID === "brand-group-composer-bar" && typeof node.type === "string")[0];
    const padding = (): unknown => ([] as unknown[]).concat(bar().props.style).flat()
      .reduce<unknown>((value, part) => (part && typeof part === "object" && "paddingBottom" in (part as object) ? (part as { paddingBottom: unknown }).paddingBottom : value), undefined);
    expect(list(renderer).props.inverted).toBe(true);
    const texts = renderer.root.findAll((node) => node.type === "Text").map(textOf);
    expect(texts.indexOf("older")).toBeLessThan(texts.indexOf("latest"));
    expect(padding()).toBe(liftedBottomSpacer(false, 34));
    mockKeyboardHeight = 300;
    await TestRenderer.act(async () => renderer.update(<BrandGroupThreadRoute />));
    expect(padding()).toBe(liftedBottomSpacer(true, 34));
    expect(probe.listProbeCalls.filter((call) => call.method === "scrollToEnd")).toEqual([]);
    mockKeyboardHeight = 0;
    await TestRenderer.act(async () => renderer.unmount());
  });

  it("SC-5/6: a Mingla Host link in a Team message is a real link that opens in the app", async () => {
    mockRouterPush.mockReset();
    mockListMessages.mockResolvedValue({ messages: [message("m", "2026-10-24T12:00:00.000Z", { content: "Brief: host.usemingla.com/events/abc" })], error: null });
    const renderer = await mountAndOpenPanel();
    const links = renderer.root.findAll((node) => node.type === "Text" && node.props.accessibilityRole === "link");
    expect(links.map(textOf)).toEqual(["host.usemingla.com/events/abc"]);
    await TestRenderer.act(async () => {
      (links[0].props.onPress as () => void)();
      await Promise.resolve();
    });
    expect(mockRouterPush).toHaveBeenCalledWith("/events/abc");
    await TestRenderer.act(async () => renderer.unmount());
  });
});
