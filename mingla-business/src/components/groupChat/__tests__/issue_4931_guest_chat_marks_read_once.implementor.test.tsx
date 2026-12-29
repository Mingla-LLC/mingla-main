/**
 * #4931 — the Guests side marked itself read 9 to 17 times a second: the thread hands the panel a
 * new `onRead` on every render, the mark ran again for each one, and calling it renders the thread.
 * Mounts the real panel under a parent that behaves like the thread.
 * FAILS ON REVERT: put `onRead` back in the mark's dependencies, or mark before the chat has loaded.
 */
import React from "react";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface MockChat { conversation: Record<string, unknown> | null; messages: Record<string, unknown>[]; loading: boolean }
const CONVERSATION = { id: "conv-1", event_name: "Rooftop set", is_broadcast_only: false };
const message = (id: string, second: number): Record<string, unknown> => ({
  id, sender_id: "ada", content: id, created_at: new Date(1_700_000_000_000 + second * 1000).toISOString(),
  marketing_campaign_id: null, message_type: "text", file_url: null, file_name: null,
});
let mockChat: MockChat;
const mockMarkRead = jest.fn(async (_id: string): Promise<{ error: string | null }> => ({ error: null }));
jest.mock("../../../hooks/useEventGroupChat", () => ({
  useEventGroupChat: () => ({ ...mockChat, error: null, refresh: async () => {}, postMessage: async () => ({ messageId: "x", error: null }) }),
}));
jest.mock("../../../services/groupChatService", () => ({
  ...(jest.requireActual("../../../services/groupChatService") as object),
  // A loop stops after 20 marks, so it fails the test instead of hanging it.
  markBrandGuestChatRead: (id: string) => (mockMarkRead.mock.calls.length >= 20 ? new Promise(() => undefined) : mockMarkRead(id)),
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
  create: (node: React.ReactElement) => { unmount: () => void };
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

const badgeReads = jest.fn();
let rerender: () => void = () => undefined;
/** Like app/messages/[conversationId].tsx: a new onRead each render, and a read re-renders it. */
const Thread = (): React.ReactElement => {
  const [, bump] = React.useState(0);
  rerender = () => bump((n) => n + 1);
  const thread = {
    draft: "", onDraftChange: () => {}, onSent: () => {}, sendConfirmed: false, onSendConfirmed: () => {},
    onRead: () => { badgeReads(); rerender(); },
  };
  return React.createElement(GroupChatPanel as unknown as React.ComponentType<Record<string, unknown>>, { brandId: "b1", embedded: true, thread });
};
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 1)); });
};
const show = async (next: Partial<MockChat>): Promise<void> => {
  mockChat = { ...mockChat, ...next };
  await act(async () => rerender());
  await settle();
};
const counts = (): number[] => [mockMarkRead.mock.calls.length, badgeReads.mock.calls.length];

let screen: ReturnType<typeof create>;
beforeEach(async () => {
  mockMarkRead.mockReset().mockResolvedValue({ error: null });
  badgeReads.mockReset();
  // The chat arrives before its messages, as it does from the server.
  mockChat = { conversation: CONVERSATION, messages: [], loading: true };
  await act(async () => { screen = create(React.createElement(Thread)); });
  await settle();
});
afterEach(async () => { await act(async () => screen.unmount()); });

test("opening marks the chat read once, and each new newest message once", async () => {
  expect(counts()).toEqual([0, 0]);
  await show({ messages: [message("m1", 1)], loading: false });
  expect(counts()).toEqual([1, 1]);
  await show({});
  await show({ messages: [message("m1", 1)] });
  expect(counts()).toEqual([1, 1]);
  await show({ messages: [message("m1", 1), message("m2", 2)] });
  expect(counts()).toEqual([2, 2]);
});

test("a chat with no messages yet is marked once too", async () => {
  await show({ loading: false });
  await show({});
  expect(counts()).toEqual([1, 1]);
});

test("a mark that fails is not tried again until there is a new message, and leaves the badges alone", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  mockMarkRead.mockResolvedValue({ error: "offline" });
  await show({ messages: [message("m1", 1)], loading: false });
  await show({});
  expect(counts()).toEqual([1, 0]);
  expect(warn).toHaveBeenCalledTimes(1);
  mockMarkRead.mockResolvedValue({ error: null });
  await show({ messages: [message("m1", 1), message("m2", 2)] });
  expect(counts()).toEqual([2, 1]);
  warn.mockRestore();
});
