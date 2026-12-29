/**
 * #4931 — at the largest iPhone text sizes the guest chat's hint wraps to three lines, which pushed
 * the message box, + and send off a small phone's screen. Mounts the real panel and lays it out with
 * Yoga on an iPhone SE (375 x 667), keyboard down and up.
 * FAILS ON REVERT: take the switch and hint out of their scroller, or stop that area shrinking.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import React from "react";
import { StyleSheet } from "react-native";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockKeyboard = 0;
jest.mock("../../../hooks/useEventGroupChat", () => ({
  useEventGroupChat: () => ({ conversation: { id: "conv-1", event_name: "Rooftop set", is_broadcast_only: false }, messages: [], loading: false, error: null, refresh: async () => {}, postMessage: async () => ({ messageId: "x", error: null }) }),
}));
jest.mock("../../../services/groupChatService", () => ({
  ...(jest.requireActual("../../../services/groupChatService") as object),
  markBrandGuestChatRead: async () => ({ error: null }),
  listGuestChatReactions: async () => new Map(),
}));
jest.mock("../../../hooks/useGuestChatMute", () => ({ useGuestChatMute: () => ({ muted: false, error: null, setMuted: async () => {} }) }));
jest.mock("../../../hooks/useEventGroupChatModeration", () => ({
  useEventGroupChatModeration: () => ({
    participants: [],
    loading: false,
    setBroadcastOnly: async () => ({ error: null }),
    removeParticipant: async () => ({ error: null }),
    deleteMessage: async () => ({ error: null }),
  }),
}));
// #4931 wave 2: the panel listens for guests typing (a realtime channel) and wraps
// each bubble in the Team chat gestures; neither is under test here.
jest.mock("../../../hooks/useGuestChatTyping", () => ({ useGuestChatTyping: () => [], guestTypingLine: () => null }));
jest.mock("../../messages/BrandGroupBubbleGestures", () => ({
  BrandGroupBubbleGestures: ({ children }: { children: unknown }) => children,
}));
jest.mock("../../../services/supabase", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: "me" } } } }) } },
}));
jest.mock("expo-router", () => ({ useRouter: () => ({ back: () => {}, push: () => {} }) }));
// #4931: the panel now imports the shared Segmented (Pill) and the message-options Sheet.
jest.mock("../../ui/Pill", () => ({
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  Segmented: (props: Record<string, unknown>) => require("react").createElement("SegmentedStub", props),
}));
jest.mock("../../ui/Sheet", () => ({ Sheet: (props: { visible?: boolean; children?: React.ReactNode }) => (props.visible ? props.children : null) }));
jest.mock("../../ui/Button", () => ({
  Button: (props: { label?: string }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ButtonStub", { label: props.label }),
}));
jest.mock("../../ui/Icon", () => ({
  Icon: (props: { name?: string }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("IconStub", { name: props.name }),
}));
jest.mock("../../ui/SafeScreen", () => ({
  SafeScreen: (props: { children?: React.ReactNode }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("View", { style: { flex: 1, paddingTop: 20 } }, props.children),
}));
jest.mock("../GroupChatModerationSheet", () => ({
  GroupChatModerationSheet: () =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ModerationSheetStub", null),
}));
jest.mock("../../../utils/platformImagePicker", () => ({
  launchImageLibraryAsync: async () => ({ canceled: true, assets: [] }),
  requestMediaLibraryPermissionsAsync: async () => ({ status: "granted", granted: true }),
}));
jest.mock("../../../wrappers/SmartKeyboardAvoidingView", () => ({
  KeyboardAvoidingView: (props: { children?: React.ReactNode }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("View", { style: { paddingBottom: mockKeyboard } }, props.children),
}));
jest.mock("../../../wrappers/SmartScrollView", () => ({
  DONE_BAR_OCCUPIED: 53,
}));
jest.mock("../../../wrappers/keyboardClearance", () => ({
  liftedBottomSpacer: (lifted: boolean, resting: number) => (lifted ? 12 : resting),
}));
jest.mock("../../../wrappers/useKeyboardHeight", () => ({ useKeyboardHeight: () => mockKeyboard }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

interface Found { type: unknown; props: Record<string, any>; children: (Found | string)[] }
// The repository intentionally omits @types/react-test-renderer.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => void | Promise<void>) => Promise<void>;
  create: (node: React.ReactElement) => { root: Found; unmount: () => void };
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GroupChatPanel } = require("../GroupChatPanel") as {
  GroupChatPanel: React.ComponentType<Record<string, unknown>>;
};
// #4734: LazyGroupChatPanel's loader hands the panel the Host chat kit before it mounts.
// eslint-disable-next-line @typescript-eslint/no-require-imports
(require("../GroupChatPanel") as { installGroupChatKit: (kit: unknown) => void }).installGroupChatKit(require("../../hostChat/kit"));

// ...and the Messages helpers and words, in the same step.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const support = require("../../../i18n/brandMessagesEnglish") as { addMessagesEnglish: () => void };
support.addMessagesEnglish();
// eslint-disable-next-line @typescript-eslint/no-require-imports
(require("../GroupChatPanel") as { setMessagesSupport: (s: unknown) => void }).setMessagesSupport(support);

interface Spec { id?: string; style?: Record<string, unknown>; children?: Spec[]; text?: string; fontSize?: number; lineHeight?: number; width?: number; height?: number }
interface Box { top: number; height: number }

const SCREEN = 667;
const KEYBOARD = 313; // an iPhone SE's keyboard with its suggestion row, plus Host's Done bar
const SCROLLER = { flexGrow: 1, flexShrink: 1, overflow: "scroll" }; // what React Native gives every scroller
const wordsOf = (node: Found | string): string => (typeof node === "string" ? node : node.children.map(wordsOf).join(""));
/** The host tree below `node`, with words, the message box and the shared switch as measured leaves. */
const specOf = (node: Found, scale: number): Spec[] => {
  const below = (): Spec[] => node.children.flatMap((child) => (typeof child === "string" ? [] : specOf(child, scale)));
  if (typeof node.type !== "string") return below();
  const style = (StyleSheet.flatten(node.props.style) ?? {}) as Record<string, any>;
  const id = node.props.testID as string | undefined;
  switch (node.type) {
    case "Text": {
      // A line limit is laid out as that one line.
      const text = node.props.numberOfLines === 1 ? "x" : wordsOf(node);
      return [{ id, style, text, fontSize: style.fontSize * scale, lineHeight: (style.lineHeight ?? style.fontSize * 1.2) * scale }];
    }
    case "TextInput": return [{ id, style, text: node.props.placeholder, fontSize: style.fontSize * scale }];
    case "SegmentedStub": return [{ style: { ...style, borderWidth: 0.5 }, children: [{ width: 1, height: Math.max(36, 20 * scale) }] }];
    case "IconStub": return [{ width: 20, height: 20 }];
    case "FlatList": return [{ id: "messages", style: { ...SCROLLER, ...style }, children: [{ width: 100, height: 2000 }] }];
    case "ScrollView": return [{ id, style: { ...SCROLLER, ...style }, children: below() }];
    case "ModerationSheetStub": return [];
    default: return [{ id, style, children: below() }];
  }
};

/** The thread screen's own header and Team / Guests switch, status bar included (matches the phone to 1 pt). */
const threadTop = (scale: number): number =>
  25 + Math.max(40, 1 + 34.8 * scale) + 13 + Math.max(36, (scale > 2.5 ? 2 : 1) * 16.8 * scale + 2);

const layOut = async (where: "thread" | "event", keyboardUp: boolean, scale: number): Promise<Record<string, Box>> => {
  jest.spyOn(require("react-native"), "useWindowDimensions").mockReturnValue({ width: 375, height: SCREEN, scale: 2, fontScale: scale });
  mockKeyboard = keyboardUp ? KEYBOARD : 0;
  const thread = { draft: "", onDraftChange: () => {}, onSent: () => {}, sendConfirmed: false, onSendConfirmed: () => {}, onRead: () => {} };
  let screen!: ReturnType<typeof create>;
  await act(async () => {
    screen = create(React.createElement(GroupChatPanel, where === "thread" ? { brandId: "b1", embedded: true, thread } : { eventId: "e1" }));
  });
  await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
  const node = where === "event" ? { style: { flex: 1 }, children: specOf(screen.root, scale) } : {
    style: { paddingBottom: mockKeyboard },
    children: [{ width: 375, height: threadTop(scale) }, { style: { flex: 1 }, children: specOf(screen.root, scale) }],
  };
  const out = execFileSync(process.execPath, [join(__dirname, "../../rsvp/__tests__/yogaRowLayout.mjs")], {
    input: JSON.stringify({ width: 375, height: SCREEN, node }),
  });
  await act(async () => screen.unmount());
  return JSON.parse(out.toString()) as Record<string, Box>;
};
const bottom = (box: Box): number => box.top + box.height;
const CONTROLS = ["brand-guests-input", "brand-guests-attach", "brand-guests-send"];

/** Every iOS text size from the default up. */
const SIZES = [1, 1.118, 1.235, 1.353, 1.786, 2.143, 2.643, 3.143, 3.571];

describe("#4931: the guest chat's message box, + and send on an iPhone SE", () => {
  test.each(SIZES)("keyboard down, text size x%f: on screen, with room left for messages", async (scale) => {
    for (const where of ["thread", "event"] as const) {
      const at = await layOut(where, false, scale);
      for (const id of CONTROLS) expect(bottom(at[id])).toBeLessThanOrEqual(SCREEN);
      expect(at.messages.height).toBeGreaterThan(80);
    }
  });

  test.each(SIZES)("event guest chat, keyboard up, text size x%f: above the keyboard", async (scale) => {
    const at = await layOut("event", true, scale);
    for (const id of CONTROLS) expect(bottom(at[id])).toBeLessThanOrEqual(SCREEN - KEYBOARD);
  });

  // At the two largest sizes the thread's own header and Team / Guests switch leave no room for the box above the keyboard.
  test.each(SIZES.filter((scale) => scale < 3))("Messages > Guests, keyboard up, text size x%f: above the keyboard", async (scale) => {
    const at = await layOut("thread", true, scale);
    for (const id of CONTROLS) expect(bottom(at[id])).toBeLessThanOrEqual(SCREEN - KEYBOARD);
  });

  test("at the default size the switch and hint keep their full height, keyboard up or down", async () => {
    for (const where of ["thread", "event"] as const) {
      for (const up of [false, true]) {
        const at = await layOut(where, up, 1);
        expect(at["brand-guests-top"].height).toBe(at["brand-guests-modebar"].height);
      }
    }
  });
});
