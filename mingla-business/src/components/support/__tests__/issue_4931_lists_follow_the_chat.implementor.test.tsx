/**
 * #4931 R7-1 — Messages and My requests stay mounted under a chat. Whatever
 * changes the request there (a reply, a file, a status, Mingla, the bank), going
 * back shows it, with one read of the list per change. A send that failed never
 * shows as answered. Real screens, real queries, a fake server.
 */
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import React from "react";

type Row = Record<string, unknown>;
let mockRow: Row = {};
let mockThread: Row[] = [];
let mockListReads = 0;
let mockSend: () => Promise<void> = async () => undefined;
let mockThreadFails = false;
let mockHoldList: Promise<void> | null = null;
const mockLive: Record<string, () => void> = {};
const mockUploads: string[] = [];
const mockPicked = [{ uri: "file://a.jpg", name: "a.jpg", mimeType: "image/jpeg", size: 10 }];

jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }) }));
jest.mock("expo-blur", () => ({ BlurView: "BlurView" }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" }, isAuthReady: true }) }));
jest.mock("../../../hooks/useCommunity", () => ({ useSupportIsOnline: () => ({ online: true, isLoading: false }) }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../../hooks/useBrandGroups", () => ({ useBrandGroups: () => ({ groups: [], loading: false, error: null, refresh: jest.fn() }) }));
jest.mock("../../../hooks/useBrandGuestChats", () => ({ useBrandGuestChats: () => ({ chats: [], activity: [], refresh: jest.fn() }) }));
jest.mock("../../../hooks/useSupportStaff", () => ({ useSupportStaff: () => ({ isStaff: false }) }));
jest.mock("../../../wrappers/useKeyboardHeight", () => ({ useKeyboardHeight: () => 0 }));
jest.mock("../../../wrappers/SmartScrollView", () => ({ ScrollView: "View" }));
jest.mock("../../../utils/activeChat", () => ({ useReadingChat: () => undefined }));
jest.mock("../../../services/sessionUser", () => ({ getSessionUser: async () => ({ data: { user: { id: "me" } } }) }));
jest.mock("../../../services/supabase", () => {
  const channel = {
    on: (_kind: string, what: { table: string }, run: () => void) => {
      mockLive[what.table] = run;
      return channel;
    },
    subscribe: () => channel,
  };
  return { supabase: { channel: () => channel, removeChannel: async () => undefined } };
});
jest.mock("../../../services/supportService", () => {
  const listOwnSupportTickets = async () => {
    mockListReads += 1;
    const read = [{ ...mockRow, dispute_messages: mockThread }];
    if (mockHoldList) await mockHoldList;
    return read;
  };
  return {
    listOwnSupportTickets,
    getOwnSupportTicket: async () => {
      if (mockThreadFails) throw new Error("offline");
      return { ...mockRow };
    },
    listSupportThread: async () => [...mockThread],
    signSupportAttachments: async () => ({}),
    getSupportProductStage: async () => null,
    uploadSupportImage: async (_id: string, image: { name: string }) => {
      mockUploads.push(image.name);
      return "file-1";
    },
    sendSupportMessage: async () => {
      await mockSend();
      return { messageId: "sent-1" };
    },
    SupportSendError: class extends Error {},
  };
});
jest.mock("../../../services/supportStaffService", () => ({
  listSupportHostNames: async () => ({}),
  getSupportTicketHolder: async () => "me",
  listSupportHolderNames: async () => ({}),
  setSupportTicketStatus: async (_id: string, status: string) => {
    mockRow = { ...mockRow, status };
    return { ok: true };
  },
}));
jest.mock("../LazySupportScreens", () => ({
  loadSupportScreens: async () => ({
    supportListLabel: jest.requireActual<{ supportListLabel: unknown }>("../supportRequestModel").supportListLabel,
    listOwnSupportTickets: jest.requireMock<{ listOwnSupportTickets: unknown }>("../../../services/supportService").listOwnSupportTickets,
  }),
}));
jest.mock("../supportImagePicker", () => ({ SupportPhotoAccessError: class extends Error {}, pickSupportImages: async () => mockPicked }));
jest.mock("../SupportMedia", () => ({ SupportImageStrip: "Strip", SupportImageViewer: "Viewer" }));
jest.mock("../SupportNewRequestForm", () => ({ SupportNewRequestForm: "Form" }));
jest.mock("../SupportHandOffSheet", () => ({ SupportHandOffSheet: "HandOff" }));
jest.mock("../SupportManageSheet", () => ({ SupportManageSheet: "Manage" }));
jest.mock("../../notifications/LazyPushOffBanner", () => ({ LazyPushOffBanner: () => null }));
jest.mock("../../messages/BrandEnquiryScreens", () => ({ BrandEnquiryListSection: () => null }));
jest.mock("../../messages/BrandGroupInboxList", () => ({
  ...jest.requireActual<object>("../../messages/BrandGroupInboxList"),
  BrandGroupInboxList: ({ header }: { header: React.ReactNode }) => header,
}));
jest.mock("../../ui/SafeScreen", () => ({ SafeScreen: "View" }));
jest.mock("../../ui/TopBar", () => ({ TopBar: "TopBar" }));
jest.mock("../../ui/IconChrome", () => ({ IconChrome: "IconChrome" }));
jest.mock("../../ui/SimpleConfirmDialog", () => ({ SimpleConfirmDialog: "Confirm" }));
jest.mock("../../ui/Button", () => ({ Button: "Button" }));
jest.mock("../../ui/Icon", () => ({ Icon: "Icon" }));
jest.mock("../supportChatKit", () => ({
  supportChatKit: () => ({
    ...jest.requireActual<object>("../../hostChat/HostChatBubble"),
    ...jest.requireActual<object>("../../hostChat/hostChatRows"),
    ...jest.requireActual<object>("../../hostChat/hostChatOutbox"),
    HostChatText: "Text",
    HostChatThread: "Thread",
    HostChatComposer: "Composer",
    HostChatKeyboardFrame: "View",
    hostChatChrome: () => ({ collapseBanner: false }),
    chatTimeLabel: () => "09:03",
  }),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { addMessagesEnglish } from "../../../i18n/brandMessagesEnglish";
import { BrandGroupInboxScreen } from "../../messages/BrandGroupInboxScreen";
import { SupportTabPanel } from "../SupportTabPanel";
import { SupportThreadCore } from "../SupportThreadCore";

type Node = { type: unknown; props: Record<string, any>; children: (Node | string)[]; findAll: (is: (n: Node) => boolean) => Node[] };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void | Promise<void>) => Promise<void>;
  create: (element: React.ReactElement) => { root: Node; update: (element: React.ReactElement) => void; unmount: () => void };
};
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
addMessagesEnglish();

const settle = (): Promise<void> => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((done) => setTimeout(done, 0)); });
const words = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(words).join(" "));

let client: QueryClient;
let tree: ReturnType<typeof create>;
const screens = (List: React.ComponentType, chat: boolean, staffMode = false): React.ReactElement => (
  <QueryClientProvider client={client}>
    <List />
    {chat ? <SupportThreadCore ticketId="t" staffMode={staffMode} /> : null}
  </QueryClientProvider>
);
const Requests = (): React.ReactElement => <SupportTabPanel onToast={() => undefined} />;
const LISTS: [string, React.ComponentType][] = [["Messages", BrandGroupInboxScreen], ["My requests", Requests]];

/** The list, then the chat opened over it. */
async function open(List: React.ComponentType, staffMode = false): Promise<void> {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { tree = create(screens(List, false)); });
  await settle();
  await act(async () => tree.update(screens(List, true, staffMode)));
  await settle();
  expect(mockListReads).toBe(1); // opening a chat that says the same reads nothing again
}
const back = async (List: React.ComponentType): Promise<void> => {
  await act(async () => tree.update(screens(List, false)));
  await settle();
};
const one = (type: string): Node => tree.root.findAll((n) => n.type === type)[0];
const type = async (text: string): Promise<void> => {
  await act(async () => one("Composer").props.onChangeText(text));
  await act(async () => one("Composer").props.onSend());
};
/** What support-send leaves behind, with the live events it causes. */
const posted = (at = "2026-12-24T11:00:00Z"): void => {
  mockThread = [...mockThread, message("sent-1", "me", at)];
  mockRow = { ...mockRow, last_sender_kind: "customer", last_message_at: at };
};
const message = (id: string, sender: string | null, at: string): Row => ({
  id, sender_id: sender, content: id, created_at: at, is_internal: false, message_type: "text",
  sender_display_name_snapshot: sender ? null : "Mingla Support", sender_role_snapshot: sender ? null : "Mingla Support", attachments: [],
});
const ASKED = "Send your proof here.";
const WAITING = "Waiting on Mingla";
const dots = (): number => tree.root.findAll((n) => n.type === "View" && n.props.accessibilityLabel === "New reply").length;

beforeEach(() => {
  mockListReads = 0;
  mockThreadFails = false;
  mockHoldList = null;
  mockUploads.length = 0;
  mockSend = async () => posted();
  mockThread = [message("ask", null, "2026-12-24T10:00:00Z")];
  mockRow = {
    id: "t", ticket_number: 1006, subject: "£250 dispute", topic: "payouts", status: "new", priority: "high", conversation_id: "c", brand_id: "b",
    requester_user_id: null, requester_segment: "business", origin: "staff", visibility: "brand", money_only: true, created_at: "2026-12-24T10:00:00Z",
    last_message_at: "2026-12-24T10:00:00Z", last_sender_kind: "staff", resolved_at: null, next_update_at: null, next_update_note: null,
    dispute_proof: { wanted: true, before: null, state: "needs_answer", asked_at: "2026-12-24T10:00:00Z" },
  };
});
afterEach(async () => {
  await act(async () => tree.unmount());
  client.clear();
});

test.each(LISTS)("%s: a reply, then back, says it was answered, after one read", async (name, List) => {
  await open(List);
  expect(words(tree.root)).toContain(ASKED);
  if (name === "Messages") {
    expect(dots()).toBe(1);
    expect(words(tree.root)).toContain("Mingla Support · 1");
  }
  await type("Here is the receipt");
  await settle();
  // The server's own live events for that send.
  await act(async () => { mockLive.messages(); mockLive.support_tickets(); });
  await settle();
  await back(List);
  expect(words(tree.root)).toContain(WAITING);
  expect(words(tree.root)).not.toContain(ASKED);
  expect(dots()).toBe(0);
  expect(words(tree.root)).not.toContain("Mingla Support · 1");
  expect(mockListReads).toBe(2);
});

test("the live events that come before the send answers still make one read", async () => {
  let answer = (): void => undefined;
  mockSend = () => new Promise((done) => { answer = done; });
  await open(BrandGroupInboxScreen);
  await type("Here is the receipt");
  posted();
  await act(async () => { mockLive.messages(); mockLive.support_tickets(); });
  await settle();
  await act(async () => answer());
  await settle();
  await back(BrandGroupInboxScreen);
  expect(words(tree.root)).toContain(WAITING);
  expect(mockListReads).toBe(2);
});

test("a reply that is only a file does the same", async () => {
  await open(BrandGroupInboxScreen);
  await act(async () => one("Composer").props.leading.props.onPress());
  await settle();
  await act(async () => one("Composer").props.onSend());
  await settle();
  expect(mockUploads).toEqual(["a.jpg"]);
  await back(BrandGroupInboxScreen);
  expect(words(tree.root)).toContain(WAITING);
  expect(mockListReads).toBe(2);
});

test("going back before the send is through: the list follows once it is", async () => {
  let answer = (): void => undefined;
  mockSend = () => new Promise((done) => { answer = done; });
  await open(BrandGroupInboxScreen);
  await type("Here is the receipt");
  await back(BrandGroupInboxScreen);
  expect(words(tree.root)).toContain(ASKED);
  posted();
  await act(async () => answer());
  await settle();
  expect(words(tree.root)).toContain(WAITING);
  expect(mockListReads).toBe(2);
});

test("the send went through and the chat's own re-read failed: the list still follows", async () => {
  await open(BrandGroupInboxScreen);
  mockThreadFails = true;
  await type("Here is the receipt");
  await settle();
  await back(BrandGroupInboxScreen);
  expect(words(tree.root)).toContain(WAITING);
  expect(mockListReads).toBe(2);
});

test("a send that failed is not shown as answered, and reads nothing", async () => {
  mockSend = async () => { throw new Error("offline"); };
  await open(BrandGroupInboxScreen);
  await type("Here is the receipt");
  await settle();
  await back(BrandGroupInboxScreen);
  expect(words(tree.root)).toContain(ASKED);
  expect(dots()).toBe(1);
  expect(mockListReads).toBe(1);
});

test.each<[string, Row, string]>([
  ["Mingla replies", { last_sender_kind: "staff", last_message_at: "2026-12-24T12:00:00Z", dispute_proof: { wanted: true, before: null, state: "needs_answer", asked_at: "2026-12-24T12:00:00Z" } }, "Send any more proof here."],
  ["the bank decides", { dispute_proof: { wanted: false, before: null, state: "won", asked_at: "2026-12-24T10:00:00Z" } }, "This dispute was won."],
])("with the chat open, %s live: the list under it follows after one read", async (_what, change, line) => {
  mockThread = [...mockThread, message("mine", "me", "2026-12-24T11:00:00Z")];
  mockRow = { ...mockRow, last_sender_kind: "customer", last_message_at: "2026-12-24T11:00:00Z" };
  await open(BrandGroupInboxScreen);
  mockRow = { ...mockRow, ...change };
  await act(async () => mockLive.support_tickets());
  await settle();
  await back(BrandGroupInboxScreen);
  expect(words(tree.root)).toContain(line);
  expect(mockListReads).toBe(2);
});

test("a change that comes while the list is being read is not lost", async () => {
  await open(BrandGroupInboxScreen);
  let land = (): void => undefined;
  mockHoldList = new Promise((done) => { land = done; });
  void client.invalidateQueries({ queryKey: ["support", "tickets"] });
  posted();
  await act(async () => mockLive.support_tickets());
  await settle();
  mockHoldList = null;
  await act(async () => land());
  await settle();
  await back(BrandGroupInboxScreen);
  expect(words(tree.root)).toContain(WAITING);
});

test("staff resolve it from the chat: the lists on this device follow", async () => {
  await open(BrandGroupInboxScreen, true);
  await act(async () => one("Manage").props.onChangeStatus("resolved"));
  await settle();
  await back(BrandGroupInboxScreen);
  expect(dots()).toBe(0);
  expect(mockListReads).toBe(2);
});

test("staff reply from the chat: the lists on this device follow after one read", async () => {
  mockThread = [...mockThread, message("mine", "ann", "2026-12-24T11:00:00Z")];
  mockRow = { ...mockRow, last_sender_kind: "customer", last_message_at: "2026-12-24T11:00:00Z" };
  mockSend = async () => { mockRow = { ...mockRow, last_sender_kind: "staff", last_message_at: "2026-12-24T12:00:00Z" }; };
  await open(BrandGroupInboxScreen, true);
  expect(dots()).toBe(0);
  await type("Thank you");
  await settle();
  await back(BrandGroupInboxScreen);
  expect(dots()).toBe(1);
  expect(mockListReads).toBe(2);
});
