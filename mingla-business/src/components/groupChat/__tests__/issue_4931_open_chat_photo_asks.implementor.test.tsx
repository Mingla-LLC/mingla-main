/**
 * #4931 fault 8 — in Open chat the first text asked "Send to n guests?" but a
 * photo went straight out. A photo now follows the text's rule in both modes:
 * asked once each time the chat is opened, and nothing is sent until the host
 * says so. Mounts the real panel.
 *
 * FAILS ON REVERT: ask only in Broadcast again.
 */
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Found { type: unknown; props: Record<string, any> }
let mockBroadcast = false;
const mockSendMedia = jest.fn(async (_input: unknown) => "m1");
const mockAlert = jest.fn();
jest.mock("../../../hooks/useEventGroupChat", () => ({
  useEventGroupChat: () => ({
    conversation: { id: "conv-1", event_name: "Rooftop set", is_broadcast_only: mockBroadcast },
    messages: [], loading: false, error: null, refresh: async () => {}, postMessage: async () => ({ messageId: "x", error: null }),
  }),
}));
jest.mock("../../../services/groupChatMediaService", () => ({
  ...(jest.requireActual("../../../services/groupChatMediaService") as object),
  sendGuestChatMedia: (input: unknown) => mockSendMedia(input),
}));
// The two reads this panel makes beside the chat itself are not under test.
jest.mock("../../../hooks/useGuestChatMute", () => ({ useGuestChatMute: () => ({ muted: false, error: null, setMuted: async () => {} }) }));
jest.mock("../../ui/showAlert", () => ({ showAlert: (...args: unknown[]) => mockAlert(...args) }));
jest.mock("../../messages/brandGroupFilePicker", () => ({
  ...(jest.requireActual("../../messages/brandGroupFilePicker") as object),
  pickBrandGroupFiles: async () => [{ uri: "file:///a.gif", name: "a.gif", mimeType: "image/gif", size: 10 }],
}));
jest.mock("../../ui/useSheetHandoff", () => ({
  useSheetHandoff: () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const [visible, setVisible] = require("react").useState(false);
    return { open: () => setVisible(true), close: () => setVisible(false), closeThen: (next: () => void) => { setVisible(false); next(); }, sheetProps: { visible } };
  },
}));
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
jest.mock("../../ui/Pill", () => ({ Segmented: () => null }));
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
    require("react").createElement("SafeScreenStub", null, props.children),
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
// The composer's keyboard surface is #1890's measured territory and is NOT
// touched by #2649 (SPEC §4.2(e), §10). Stub it at the boundary so this suite
// can neither depend on it nor disturb it.
jest.mock("../../../wrappers/SmartKeyboardAvoidingView", () => ({
  KeyboardAvoidingView: (props: { children?: React.ReactNode }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("KeyboardAvoidingViewStub", null, props.children),
}));
jest.mock("../../../wrappers/SmartScrollView", () => ({
  DONE_BAR_OCCUPIED: 53,
  // Deliberately NOT exporting `ScrollView`. If GroupChatPanel ever imports it
  // from this wrapper again, the thread silently becomes a
  // KeyboardAwareScrollView and this suite fails at module load — which is the
  // regression #2649 F-4 measured, caught at the import boundary.
}));
jest.mock("../../../wrappers/keyboardClearance", () => ({
  liftedBottomSpacer: (lifted: boolean, resting: number) => (lifted ? 12 : resting),
}));
jest.mock("../../../wrappers/useKeyboardHeight", () => ({ useKeyboardHeight: () => 0 }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// The repository intentionally omits @types/react-test-renderer.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (work: () => void | Promise<void>) => Promise<void>;
  create: (node: React.ReactElement) => { root: { findAll: (match: (node: Found) => boolean) => Found[] }; unmount: () => void };
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GroupChatPanel } = require("../GroupChatPanel") as {
  GroupChatPanel: React.ComponentType<{ eventId: string }>;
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

describe.each([["Open chat", false], ["Broadcast", true]])("#4931 a photo in %s", (_name, broadcast) => {
  let screen: ReturnType<typeof create>;
  const byId = (id: string): Found | undefined => screen.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === "function")[0];
  const photo = async (): Promise<void> => {
    await act(async () => { byId("brand-guests-attach")!.props.onPress(); });
    await act(async () => { byId("brand-guests-attach-photos")!.props.onPress(); });
    await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
  };
  beforeEach(async () => {
    mockBroadcast = broadcast;
    mockAlert.mockClear();
    mockSendMedia.mockClear();
    await act(async () => { screen = create(<GroupChatPanel eventId="ev-1" />); });
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  });
  afterEach(async () => act(async () => screen.unmount()));

  it("asks first, sends on yes, and does not ask again while the chat stays open", async () => {
    await photo();
    expect(mockAlert).toHaveBeenCalledTimes(1);
    expect(mockAlert.mock.calls[0][0]).toBe(broadcast ? "Broadcast to your guests?" : "Send to your guests?");
    expect(mockSendMedia).not.toHaveBeenCalled();
    const buttons = mockAlert.mock.calls[0][2] as { style?: string; onPress?: () => void }[];
    await act(async () => { buttons.find((b) => b.style !== "cancel")!.onPress!(); });
    expect(mockSendMedia).toHaveBeenCalledTimes(1);
    await photo();
    expect(mockAlert).toHaveBeenCalledTimes(1);
    expect(mockSendMedia).toHaveBeenCalledTimes(2);
  });

  it("sends nothing when the host backs out", async () => {
    await photo();
    const [cancel] = (mockAlert.mock.calls[0][2] as { style?: string; onPress?: () => void }[]).filter((b) => b.style === "cancel");
    await act(async () => { cancel.onPress?.(); });
    expect(mockSendMedia).not.toHaveBeenCalled();
  });
});
