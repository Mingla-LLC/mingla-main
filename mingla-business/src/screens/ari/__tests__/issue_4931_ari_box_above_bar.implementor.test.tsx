/**
 * #4931 R4-1 — Ari in Help & Support at the largest text: when the setup card
 * and the message box do not both fit, the card scrolls and the box stays
 * whole, above Android's button bar and above the keyboard, and a conversation
 * keeps some room. The real AriChatScreen, laid out with the phone's own layout
 * engine. Fails on revert of ComposerColumn or the composer's flexShrink.
 *
 * Run: npx jest --config jest.issue1890.render.cjs --runInBand issue_4931_ari
 */
import React from "react";

import { phoneLayout, type Layout } from "../../../test/phoneLayout";

let mockFontScale = 1;
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => ({ width: 360, height: 780, scale: 3, fontScale: mockFontScale }),
}));
const mock4931 = {
  brand: { id: "b", displayName: "Lantern Room" } as { id: string; displayName: string } | null,
  sendMessage: jest.fn(),
  setConversationId: jest.fn(),
  conversations: [] as unknown[],
  online: true,
  messages: [] as unknown[],
  keyboard: 0,
  /** Android's three buttons. */
  bar: 48,
};

jest.mock("../../../wrappers/useKeyboardHeight", () => ({
  useKeyboardHeight: () => mock4931.keyboard,
}));
jest.mock("react-native-keyboard-controller", () => ({
  // As the library does: it pads by the part of the keyboard over the room kept below.
  KeyboardAvoidingView: ({ children, style }: { children?: React.ReactNode; style?: object }) =>
    jest.requireActual("react").createElement("View", { style: [style, { paddingBottom: Math.max(0, mock4931.keyboard - (mock4931.bar - 8)) }] }, children),
  KeyboardAwareScrollView: "KeyboardAwareScrollView@library",
  KeyboardToolbar: "KeyboardToolbar@library",
  KeyboardProvider: ({ children }: { children?: React.ReactNode }) => children,
  // #4420 — mock-surface widening only: SmartScrollView reads the focused
  // field's height from the library's focused-input value; nothing is focused.
  useReanimatedFocusedInput: () => ({ input: null }),
}));
jest.mock("react-native-reanimated", () => {
  const { View: V } = jest.requireActual("react-native");
  const passthrough = (c: unknown): unknown => c;
  const identity = (t: number): number => t;
  const shape = (fn?: unknown): unknown => fn ?? identity;
  return {
    __esModule: true,
    default: { View: V, createAnimatedComponent: passthrough },
    View: V,
    createAnimatedComponent: passthrough,
    useSharedValue: (v: unknown) => ({ value: v }),
    useAnimatedStyle: () => ({}),
    withTiming: (v: unknown) => v,
    withSpring: (v: unknown) => v,
    withRepeat: (v: unknown) => v,
    withSequence: (v: unknown) => v,
    cancelAnimation: () => undefined,
    useReducedMotion: () => true,
    Easing: {
      bezier: () => identity,
      in: shape,
      out: shape,
      inOut: shape,
      ease: identity,
      linear: identity,
      quad: identity,
      cubic: identity,
    },
  };
});
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 47, bottom: mock4931.bar, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children?: React.ReactNode }) => children,
}));
jest.mock("react-native-svg", () => {
  const { View: V } = jest.requireActual("react-native");
  return { __esModule: true, default: V, Svg: V, Circle: V, Path: V, Defs: V, RadialGradient: V, Stop: V, G: V, Ellipse: V };
});
jest.mock("react-native-gesture-handler", () => {
  const { View: V } = jest.requireActual("react-native");
  return {
    __esModule: true,
    GestureDetector: ({ children }: { children?: React.ReactNode }) => children,
    Gesture: { Pan: () => ({ onUpdate: () => ({ onEnd: () => ({}) }), onEnd: () => ({}) }) },
    GestureHandlerRootView: V,
    PanGestureHandler: V,
    State: {},
  };
});
jest.mock("expo-blur", () => {
  const { View: V } = jest.requireActual("react-native");
  return { BlurView: V };
});
jest.mock("expo-haptics", () => ({
  impactAsync: jest.fn(),
  selectionAsync: jest.fn(),
  notificationAsync: jest.fn(),
  ImpactFeedbackStyle: { Light: "light", Medium: "medium" },
  NotificationFeedbackType: { Success: "success" },
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }),
  usePathname: () => "/ari",
  useLocalSearchParams: () => ({}),
  Redirect: () => null,
}));
jest.mock("lucide-react-native", () => {
  const { View: V } = jest.requireActual("react-native");
  return new Proxy({}, { get: () => V });
});
jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn(), setQueryData: jest.fn(), getQueryData: jest.fn() }),
  useQuery: () => ({ data: undefined, isLoading: false, isError: false, refetch: jest.fn() }),
  useMutation: () => ({ mutate: jest.fn(), mutateAsync: jest.fn(), isPending: false }),
}));
jest.mock("../../../services/supabase", () => ({
  supabase: { from: () => ({ select: () => ({ eq: () => ({ order: () => ({ data: [], error: null }) }) }) }), auth: { getSession: async () => ({ data: { session: null } }) } },
}));
jest.mock("../../../components/ui/Sheet", () => ({ Sheet: () => null, SheetMobile: () => null }));
jest.mock("../../../components/ui/Toast", () => ({ Toast: () => null }));
jest.mock("../../../components/ui/useShareNetworkState", () => ({
  // #4764: a test can take Ari offline (`online: false`) to prove the manual chip.
  useShareNetworkState: () =>
    mock4931.online !== false,
}));
// The real TopBar mounts the notifications graph; the bar's CONTENTS are not
// under test here, only that Ari shows it and what it is handed.
jest.mock("../../../components/ui/TopBar", () => {
  const RN = jest.requireActual("react-native");
  const R = jest.requireActual("react") as typeof React;
  return {
    TopBar: (props: { extraRightSlot?: React.ReactNode; leftKind: string }) =>
      R.createElement(
        RN.View,
        { testID: `topbar-stub-${props.leftKind}` },
        props.extraRightSlot ?? null,
      ),
    // #4389 AB — Messages + bell on Ari's first-run bar.
    TopBarMessagesAndBell: () =>
      R.createElement(RN.View, { testID: "topbar-stub-messages-bell" }),
  };
});
jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => ({ user: { id: "me" }, isAuthReady: true, loading: false, session: { access_token: "t" } }),
}));
jest.mock("../../../hooks/useBrands", () => ({
  useBrands: () => {
    const s = mock4931;
    return { data: s.brand ? [s.brand] : [], isLoading: false, isError: false, refetch: jest.fn() };
  },
}));
jest.mock("../../../hooks/useAriPreferences", () => ({
  useAriPreferences: () => ({
    profile: { ai_disclosure_acknowledged_at: "2026-01-01T00:00:00Z" },
    isLoading: false,
    update: jest.fn(),
    acknowledge: jest.fn(async () => undefined),
    deleteAll: jest.fn(),
  }),
}));
jest.mock("../../../hooks/useConversationList", () => ({
  useConversationList: () => ({
    conversations: mock4931.conversations ?? [],
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  }),
}));
jest.mock("../../../hooks/useConfirmPendingAction", () => ({
  useConfirmPendingAction: () => ({
    confirm: jest.fn(async () => ({ kind: "executed", result: null })),
    cancel: jest.fn(async () => ({ kind: "cancelled" })),
    isExecuting: false,
  }),
}));
jest.mock("../../../hooks/useAgentChat", () => ({
  agentQueryKeys: { conversations: () => [], messages: () => [], profile: () => [] },
  useAgentChat: () => {
    const s = mock4931;
    return {
      messages: mock4931.messages,
      isLoadingMessages: false,
      sendMessage: s.sendMessage,
      isSending: false,
      pendingAction: null,
      clearPendingAction: jest.fn(),
      conversationId: null,
      setConversationId: s.setConversationId,
      brandId: null,
      errorMessage: null,
      clearErrorMessage: jest.fn(),
      setSurface: jest.fn(),
      setWorkflowContext: jest.fn(),
      activeTurn: null,
      stopTurn: jest.fn(),
      retryTurn: jest.fn(),
      editTurn: jest.fn(),
      discardTurn: jest.fn(),
      sendChoice: jest.fn(async () => ({})),
      beginConfirmedActivity: jest.fn(),
      finishConfirmedActivity: jest.fn(),
      retryTenantRecovery: jest.fn(),
      resumeFlow: jest.fn(async () => undefined),
      applyFlowState: jest.fn(),
      flowState: null,
      errorCode: null,
    };
  },
}));
jest.mock("../../../hooks/useCurrentBrand", () => ({
  useCurrentBrand: () => mock4931.brand,
}));
jest.mock("../../../components/brand/BrandSwitcherSheet", () => {
  const RN = jest.requireActual("react-native");
  const R = jest.requireActual("react") as typeof React;
  return { BrandSwitcherSheet: () => R.createElement(RN.View, { testID: "ari-brand-switcher-stub" }) };
});
jest.mock("../../../components/ari/InputBar", () => ({
  InputBar: () => jest.requireActual("react").createElement("View", { testID: "ari-input-bar", style: { height: 75 } }),
}));
jest.mock("../../../components/ari/MessageList", () => ({
  MessageList: () => jest.requireActual("react").createElement("View", { testID: "ari-thread", style: { flex: 1 } }),
}));
jest.mock("../../../hooks/useBrandSetupChecklist", () => ({
  useBrandSetupChecklist: () => ({ data: { doneCount: 1, facts: { complete: false, freeOnlyAt: null, waitingFor: null } }, isError: false, refetch: jest.fn() }),
  useMarkBrandSetupFreeOnly: () => ({ mutate: jest.fn() }),
}));

/* eslint-disable @typescript-eslint/no-require-imports */
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void | Promise<void>) => Promise<void>;
  create: (element: React.ReactElement) => { root: unknown; unmount: () => void };
};
const { AriChatScreen } = require("../AriChatScreen") as { AriChatScreen: React.ComponentType<{ embedded: boolean; withoutTabBar: boolean }> };
/* eslint-enable @typescript-eslint/no-require-imports */

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// The first mount loads the whole Ari screen.
jest.setTimeout(60_000);

let tree: ReturnType<typeof create>;
async function chat(room: number, fontScale: number, now: { keyboard?: number; messages?: unknown[] } = {}): Promise<Layout> {
  mockFontScale = fontScale;
  Object.assign(mock4931, { keyboard: 0, messages: [], ...now });
  await act(async () => { tree = create(<AriChatScreen embedded withoutTabBar />); });
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  return phoneLayout(tree, act, { width: 360, height: room, fontScale });
}
afterEach(() => act(() => tree?.unmount()));

const HELLO = [{ id: "m", role: "assistant", content: { text: "Hello" }, created_at: "2026-12-26T10:00:00Z" }];
/** The room the chat has under the part above it, and with that part away while the host types. */
const REST = 420;
const TYPING = 740;

describe.each([1, 1.3, 2, 3.57])("text × %d", (size) => {
  it.each([["nothing said yet", []], ["a conversation", HELLO]])("%s: the box is whole above the button bar", async (_when, messages) => {
    const page = await chat(REST, size, { messages });
    const box = page.box("ari-input-bar");
    expect(box.height).toBe(75);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(REST - mock4931.bar);
    // The card above it has room to be read and scrolled.
    expect(page.box("ari-composer-above").height).toBeGreaterThan(100);
    if (messages.length > 0 && size >= 2) expect(page.box("ari-thread").height).toBeGreaterThan(REST / 3);
  });

  it("while the host types it is whole above the keyboard", async () => {
    const page = await chat(TYPING, size, { keyboard: 300, messages: HELLO });
    const box = page.box("ari-input-bar");
    expect(box.height).toBe(75);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(TYPING - 300);
  });
});
