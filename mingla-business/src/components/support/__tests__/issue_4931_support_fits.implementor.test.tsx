/**
 * #4931 R3-4 — a request's subject and the line under it are whole, in My
 * requests and at the top of the chat, at 320 and 375 wide and any text size:
 * they wrap, and the status chip goes under the subject when both do not fit.
 * R3-7 — while a dispute waits for proof, the line over the chat asks for it.
 * R5-1 — My requests says the same as the chat. R5-2 — staff's Internal note
 * switch is whole at any text size.
 * Laid out with the phone's own layout engine.
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

import { phoneLayout, type Layout, type ShownText } from "../../../test/phoneLayout";

let mockFontScale = 1;
let mockWidth = 375;
let mockWide = false;
let mockKeyboard = 0;
let mockTickets: Record<string, unknown>[] = [];
let mockMessages: Record<string, unknown>[] = [];
const mockLive: Record<string, () => void> = {};
jest.mock("react-native", () => {
  const actual = jest.requireActual<Record<string, unknown>>("react-native");
  return {
    ...actual,
    Platform: { ...(actual.Platform as object), OS: "ios", select: (by: Record<string, unknown>) => by.ios ?? by.native ?? by.default },
    StyleSheet: { ...(actual.StyleSheet as object), absoluteFill: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } },
    useWindowDimensions: () => ({ width: mockWidth, height: 667, scale: 2, fontScale: mockFontScale }),
  };
});
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }) }));
jest.mock("expo-blur", () => ({ BlurView: "BlurView" }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" }, isAuthReady: true }) }));
jest.mock("../../../hooks/useSupportTickets", () => ({
  useSupportTickets: () => ({ data: mockTickets, isLoading: false, isError: false, refetch: async () => undefined }),
}));
jest.mock("../../../hooks/useCommunity", () => ({ useSupportIsOnline: () => ({ online: true, isLoading: false }) }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: mockWide }) }));
jest.mock("../../../wrappers/useKeyboardHeight", () => ({ useKeyboardHeight: () => mockKeyboard }));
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
jest.mock("../../../services/supportService", () => ({
  getOwnSupportTicket: async () => mockTickets[0],
  listSupportThread: async () => mockMessages,
  signSupportAttachments: async () => ({}),
  getSupportProductStage: async () => null,
  SupportSendError: class extends Error {},
}));
let mockHostNames: Record<string, string> = {};
jest.mock("../../../services/supportStaffService", () => ({
  listSupportHostNames: async (ids: string[]) => Object.fromEntries(ids.filter((id) => mockHostNames[id]).map((id) => [id, mockHostNames[id]])),
  getSupportTicketHolder: async () => null,
  listSupportHolderNames: async () => ({}),
}));
jest.mock("../supportImagePicker", () => ({ SupportPhotoAccessError: class extends Error {} }));
jest.mock("../SupportMedia", () => ({ SupportImageStrip: "Strip", SupportImageViewer: "Viewer" }));
jest.mock("../SupportNewRequestForm", () => ({ SupportNewRequestForm: "Form" }));
jest.mock("../SupportHandOffSheet", () => ({ SupportHandOffSheet: "HandOff" }));
jest.mock("../SupportManageSheet", () => ({ SupportManageSheet: "Manage" }));
jest.mock("../../ui/SimpleConfirmDialog", () => ({ SimpleConfirmDialog: "Confirm" }));
jest.mock("../../ui/Button", () => ({ Button: "Button" }));
jest.mock("../../ui/Icon", () => ({ Icon: "Icon" }));
jest.mock("../supportChatKit", () => ({
  supportChatKit: () => ({
    ...jest.requireActual<object>("../../hostChat/HostChatBubble"),
    ...jest.requireActual<object>("../../hostChat/hostChatRows"),
    HostChatText: jest.requireActual<{ HostChatText: unknown }>("../../hostChat/HostChatText").HostChatText,
    HostChatThread: ({ rows, renderRow }: { rows: unknown[]; renderRow: (row: unknown) => React.ReactElement }) =>
      jest.requireActual<typeof React>("react").createElement("View", { testID: "thread" },
        ...rows.map((row, key) => jest.requireActual<typeof React>("react").cloneElement(renderRow(row), { key }))),
    // The box's own sides, with what stands over the field.
    HostChatComposer: ({ above }: { above: React.ReactNode }) =>
      jest.requireActual<typeof React>("react").createElement("View", { testID: "composer", style: { paddingHorizontal: 12, gap: 8 } }, above),
    HostChatKeyboardFrame: "View",
    hostChatChrome: (keyboard: number) => ({ collapseBanner: keyboard > 0 }),
    chatTimeLabel: () => "09:03",
    useHostChatOutbox: () => ({ items: [] }),
  }),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SupportTabPanel } from "../SupportTabPanel";
import { SupportThreadCore } from "../SupportThreadCore";
import { supportCopy, supportMessageSenderLabel, supportListStatusKey, supportTicketDetails, disputeProofBanner } from "../supportRequestModel";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void | Promise<void>) => Promise<void>;
  create: (element: React.ReactElement) => { root: unknown; unmount: () => void };
};
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHORT = "£250 dispute";
const LONG = "Lantern Room: £250 payment dispute (Paystack)";
const LONGEST = "The payout for our Friday night shows zero although every ticket was scanned at the door and two guests were refunded last week, can somebody look at it before the weekend please";
const PILL = "Mingla replied";
const ticket = (subject: string, over: object = {}) => ({
  id: "t", ticket_number: 1011, subject, topic: "payouts", status: "new", priority: "high", conversation_id: "c", brand_id: "b",
  requester_user_id: null, requester_segment: "business", origin: "staff", visibility: "brand", created_at: "2026-12-20T10:00:00Z",
  last_message_at: "2026-12-24T10:00:00Z", last_sender_kind: "staff", resolved_at: null, next_update_at: null, next_update_note: null, dispute_proof: null, ...over,
});
const line = (content: string, over: object = {}) => ({
  id: content, sender_id: null, content, created_at: "2026-12-24T10:00:00Z", is_internal: false, message_type: "system",
  sender_display_name_snapshot: null, sender_role_snapshot: null, attachments: [], ...over,
});
const ASK = line("A buyer disputed a £250 payment. Send us your proof here before Mon 28 Dec, 5:00 PM: what they bought. If nobody answers in time, the money goes back to the buyer.",
  { message_type: "text", sender_display_name_snapshot: "Mingla Support", sender_role_snapshot: "Mingla Support" });

const inTime = (ms: number): string => new Date(Date.now() + ms).toISOString();
const DAY = 86_400_000;
/** The server's field; `asked_at` is the ask's own time. */
const asks = (over: object = {}) => ({ wanted: true, before: null, state: "needs_answer", asked_at: "2026-12-24T10:00:00.123456+00:00", ...over });
const WANTED = asks();
const settled = (state: string) => asks({ wanted: false, state });

let tree: ReturnType<typeof create>;
async function draw(node: React.ReactElement, width: number, fontScale: number): Promise<Layout> {
  mockWidth = width;
  mockFontScale = fontScale;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => { tree = create(<QueryClientProvider client={client}>{node}</QueryClientProvider>); });
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  return phoneLayout(tree, act, { width, fontScale });
}
afterEach(() => act(() => tree?.unmount()));

const whole = (text: ShownText, width: number): void => {
  expect(text.lines.filter((l) => l.broken)).toEqual([]);
  expect(text.cut).toBe(false);
  expect(text.x + text.width).toBeLessThanOrEqual(width);
};
const CASES = [320, 375].flatMap((width) => [1, 1.3, 1.6, 3.57].flatMap((size) => [SHORT, LONG, LONGEST].map((subject) => [width, size, subject] as const)));

describe("My requests", () => {
  // The page keeps 16 on each side of the panel.
  const list = (width: number, size: number, subject: string): Promise<Layout> => {
    mockTickets = [ticket(subject)];
    return draw(<SupportTabPanel onToast={() => undefined} />, width - 32, size);
  };

  test.each(CASES)("%i wide, text × %d: %s is whole, and so are its status and the line below", async (width, size, subject) => {
    const page = await list(width, size, subject);
    const title = page.text(subject);
    const chip = page.text(PILL);
    const below = page.texts.find((t) => t.text.startsWith("S-1011 · Payouts"))!;
    for (const text of [title, chip, below]) whole(text, width - 32);
    const beside = chip.x >= title.x + title.width && chip.y < title.y + title.height;
    expect(beside || chip.y >= title.y + title.height).toBe(true);
    expect(below.y).toBeGreaterThanOrEqual(Math.max(title.y + title.height, chip.y + chip.height));
  });

  test("a short subject keeps its status beside it, and a long one has the whole width", async () => {
    let page = await list(375, 1, SHORT);
    expect(page.text(PILL).x).toBeGreaterThan(page.text(SHORT).x + page.text(SHORT).width);
    await act(() => tree.unmount());
    page = await list(375, 1, LONG);
    expect(page.text(PILL).y).toBeGreaterThan(page.text(LONG).y + page.text(LONG).height);
  });
});

describe("the top of the chat", () => {
  const chat = (width: number, size: number, subject: string, messages: object[] = [ASK], over: object = {}): Promise<Layout> => {
    mockTickets = [ticket(subject, { dispute_proof: WANTED, ...over })];
    mockMessages = messages as typeof mockMessages;
    return draw(<SupportThreadCore ticketId="t" />, width, size);
  };
  const REPLIED = supportCopy("thread.banner_mingla_replied");
  const PROOF = "Send your proof here.";

  test.each(CASES)("%i wide, text × %d: %s and the line under it are whole, and the messages keep room", async (width, size, subject) => {
    const page = await chat(width, size, subject);
    whole(page.text(subject), width);
    whole(page.text("S-1011 · Payouts"), width);
    whole(page.text(PROOF), width);
    const back = page.box("support-thread-back");
    expect([back.width, back.height]).toEqual([44, 44]);
    // Large text: the words have the whole width, under the buttons.
    expect(page.text(subject).y >= back.y + 44).toBe(size >= 1.35);
    if (subject !== LONGEST) expect(page.box("thread").y).toBeLessThan(667 / 2);
  });

  test.each([[320, 1.4], [320, 3.57], [375, 3.57]])("%i wide, text × %d: a long subject never pushes the message box off while the host types", async (width, size) => {
    mockKeyboard = 260;
    try {
      const page = await chat(width, size, LONGEST);
      // The status bar, the keyboard with its Done bar, and the message box at its tallest.
      expect(667 - 20 - 260 - 53 - 140 - page.box("thread").y).toBeGreaterThan(0);
      whole(page.text(PROOF), width);
      expect(page.box("support-thread-back").height).toBe(44);
    } finally {
      mockKeyboard = 0;
    }
  });

  test("a resolved request's line is whole at the largest text", async () => {
    const page = await chat(320, 3.57, SHORT, [ASK], { status: "resolved" });
    whole(page.text(supportCopy("thread.banner_resolved_body")), 320);
  });

  test("while the dispute waits for proof it asks for the proof, and never says reply if you need anything else", async () => {
    const page = await chat(375, 1, SHORT);
    expect(page.texts.map((t) => t.text)).toContain(PROOF);
    expect(page.texts.map((t) => t.text)).not.toContain(REPLIED);
  });

  // S-1. The request is shared and has no requester; Ann is on the host's team.
  const ann = line("Here is the receipt", { sender_id: "ann", message_type: "text" });
  test.each<[string, boolean, Record<string, string>, string]>([
    ["a teammate, who may see her name", false, { ann: "Ann Bello" }, "Ann Bello"],
    ["a teammate, who may not", false, {}, "Your team"],
    ["Mingla staff, who may see her name", true, { ann: "Ann Bello" }, "Ann Bello"],
    ["Mingla staff, who may not", true, {}, "Host team"],
  ])("a teammate's own message, read by %s", async (_who, staffMode, names, expected) => {
    mockHostNames = names;
    mockTickets = [ticket(SHORT, { dispute_proof: WANTED })];
    mockMessages = [ASK, ann];
    const page = await draw(<SupportThreadCore ticketId="t" staffMode={staffMode} />, 375, 1);
    const shown = page.texts.map((t) => t.text);
    expect(shown).toContain(expected);
    expect(shown).not.toContain("A teammate");
    expect(shown.filter((t) => t === "Mingla Support")).toHaveLength(1);
  });

  test("the sender is named once", async () => {
    const page = await chat(375, 1, SHORT);
    expect(page.texts.filter((t) => t.text.includes("Mingla Support")).map((t) => t.text)).toEqual(["Mingla Support"]);
  });

  test("lines from the server and messages leave no word alone at the end", async () => {
    const page = await chat(375, 1, SHORT, [ASK, line("This dispute was answered. The buyer's bank decides now.")]);
    for (const text of [ASK.content, "This dispute was answered. The buyer's bank decides now."]) {
      expect(page.text(text).props.lineBreakStrategyIOS).toBe("push-out");
    }
  });

  test("the line that says Support is online leaves none either", async () => {
    mockTickets = [];
    const page = await draw(<SupportTabPanel onToast={() => undefined} />, 343, 1);
    expect(page.texts.find((t) => t.text.startsWith("Support is online"))!.props.lineBreakStrategyIOS).toBe("push-out");
  });

  /** At this many minutes after the first ask. */
  const at = (minutes: number, message: ReturnType<typeof line>) => ({ ...message, created_at: new Date(Date.parse("2026-12-24T10:00:00Z") + minutes * 60_000).toISOString() });
  const mine = line("Here is the receipt", { sender_id: "me", message_type: "text" });
  const theirs = line("Thank you, is there more?", { sender_id: "staff", message_type: "text", sender_display_name_snapshot: "Zara", sender_role_snapshot: "Mingla Support" });
  const JOINED = line("Zara from Mingla joined");
  const REASK = line("The bank needs more. Send it before Fri 1 Jan.");
  const MORE = "Mingla replied. Send any more proof here.";
  const AGAIN = "Send any more proof here.";
  const WAITING = "Waiting on Mingla";
  const REVIEW = "This dispute was answered. The buyer's bank decides now.";
  const LATE = "The time to answer this dispute has ended.";
  const WON = "This dispute was won.";
  const LOST = "This dispute was lost.";
  const CLOSED = "This dispute is closed.";
  const again = asks({ asked_at: at(20, REASK).created_at });
  test.each<[string, object | null, object[], string]>([
    ["asked, with no date", WANTED, [ASK], PROOF],
    ["asked, with a date to come", asks({ before: inTime(DAY) }), [ASK], PROOF],
    ["Mingla wrote before any proof", WANTED, [ASK, at(5, theirs)], PROOF],
    ["Mingla joined before any proof", WANTED, [ASK, at(5, JOINED)], PROOF],
    ["the host answered", WANTED, [ASK, at(10, mine)], WAITING],
    ["the host answered, then Mingla joined", WANTED, [ASK, at(10, mine), at(11, JOINED)], WAITING],
    ["the host answered, then Mingla wrote", WANTED, [ASK, at(10, mine), at(15, theirs)], MORE],
    ["asked again after the host's answer", again, [ASK, at(10, mine), at(20, REASK)], AGAIN],
    ["asked again, then Mingla wrote and joined", again, [ASK, at(10, mine), at(20, REASK), at(21, JOINED), at(22, theirs)], AGAIN],
    ["asked again, whatever order the lines come in", again, [ASK, at(20, REASK), at(10, mine)], AGAIN],
    ["the host answered the new ask", again, [ASK, at(10, mine), at(20, REASK), at(25, mine)], WAITING],
    ["a message as old as the ask is not an answer", again, [ASK, at(20, mine)], AGAIN],
    ["no time for the ask", asks({ asked_at: null }), [ASK, at(10, mine)], AGAIN],
    ["the date has passed, before the server says so", asks({ before: inTime(-1000) }), [ASK, at(10, mine)], LATE],
    ["answered, the bank decides", settled("review"), [ASK, at(10, mine)], REVIEW],
    ["late", settled("late"), [ASK], LATE],
    ["won", settled("won"), [ASK, at(10, mine)], WON],
    ["lost, and the host wrote after it", settled("lost"), [ASK, at(10, mine), at(30, mine)], LOST],
    ["closed, and Mingla wrote after it", settled("closed"), [ASK, at(30, theirs)], CLOSED],
    ["any other request, whatever the messages say", null, [ASK], REPLIED],
  ])("%s", async (_when, dispute_proof, messages, words) => {
    // Who spoke last, as the server keeps it: its own lines don't count.
    const last = (messages as { message_type: string; sender_role_snapshot: string | null }[]).filter((m) => m.message_type !== "system").pop();
    const over = { dispute_proof, last_sender_kind: last && !last.sender_role_snapshot ? "requester" : "staff" };
    const page = await chat(375, 1, SHORT, messages, over);
    const shown = page.texts.map((t) => t.text);
    expect([PROOF, MORE, REPLIED, AGAIN, WAITING, REVIEW, LATE, WON, LOST, CLOSED].filter((t) => shown.includes(t))).toEqual([words]);
    whole(page.text(words), 375);
    const status = supportTicketDetails(ticket(SHORT, over) as never, { proof: disputeProofBanner(dispute_proof as never, messages as never) })
      .find((row) => row.key === "status");
    expect(status?.value).toBe(words);
    // R5-1: My requests, from the request and its messages, at the smallest screen and the largest text too.
    const said = words === REPLIED ? "Mingla replied" : words;
    for (const [width, size] of [[343, 1], [288, 3.57]]) {
      await act(() => tree.unmount());
      mockTickets = [ticket(SHORT, { ...over, dispute_messages: messages })];
      const list = await draw(<SupportTabPanel onToast={() => undefined} />, width, size);
      const labels = list.texts.map((t) => t.text);
      expect([PROOF, MORE, "Mingla replied", AGAIN, WAITING, REVIEW, LATE, WON, LOST, CLOSED].filter((t) => labels.includes(t))).toEqual([said]);
      whole(list.text(said), width);
    }
  });

  test.each(["resolved", "closed"])("a %s request says so in the list, whatever its dispute says", (status) => {
    for (const dispute_proof of [null, WANTED, settled("won")]) {
      expect(supportListStatusKey({ status, last_sender_kind: "staff", dispute_proof } as never)).toBe(`status.${status}`);
    }
  });

  test.each([320, 375].flatMap((width) => [1, 1.6, 3.57].map((size) => [width, size])))("%i wide, text × %d: staff's Reply and Internal note are whole and easy to tap", async (width, size) => {
    mockTickets = [ticket(SHORT)];
    mockMessages = [ASK];
    const page = await draw(<SupportThreadCore ticketId="t" staffMode />, width, size);
    for (const label of ["Reply", "Internal note"]) {
      whole(page.text(label), width - 12);
      const chip = page.box(label === "Reply" ? "support-mode-reply" : "support-mode-note");
      expect(chip.height).toBeGreaterThanOrEqual(44);
      expect(chip.x + chip.width).toBeLessThanOrEqual(width - 12);
    }
  });

  const words = async (): Promise<string[]> => (await phoneLayout(tree, act, { width: 375, fontScale: 1 })).texts.map((t) => t.text);
  const pause = (ms: number): Promise<void> => act(async () => { await new Promise((done) => setTimeout(done, ms)); });

  test.each([1024, 1280, 1440])("the Ticket card on a computer, %i wide, shows every line whole", async (width) => {
    mockWide = true;
    try {
      const page = await chat(width, 1, SHORT, [ASK], { dispute_proof: null });
      const card = page.box("support-ticket-details");
      const inCard = page.texts.filter((t) => t.x >= card.x && t.text !== "Ticket");
      expect(inCard.map((t) => t.text)).toEqual(expect.arrayContaining(["Status", REPLIED, "S-1011", "Payouts"]));
      for (const text of inCard) {
        whole(text, card.x + card.width - 20);
        expect(text.props.numberOfLines === 1).toBe(false);
      }
    } finally {
      mockWide = false;
    }
  });

  test("a live change to the request changes the line, both ways", async () => {
    await chat(375, 1, SHORT, [ASK]);
    expect(await words()).toContain(PROOF);
    for (const [field, expected] of [[settled("won"), WON], [WANTED, PROOF]] as const) {
      mockTickets = [ticket(SHORT, { dispute_proof: field })];
      await act(async () => { mockLive.support_tickets(); });
      await pause(0);
      expect(await words()).toContain(expected);
    }
  });

  test("it stops asking by itself when the time ends with the chat open", async () => {
    await chat(375, 1, SHORT, [ASK], { dispute_proof: asks({ before: inTime(4000) }) });
    expect(await words()).toContain(PROOF);
    await pause(4100);
    expect(await words()).toContain(LATE);
    expect(await words()).not.toContain(PROOF);
  }, 30_000);

  test("a date further off than a timer can wait still asks", async () => {
    await chat(375, 1, SHORT, [ASK], { dispute_proof: asks({ before: inTime(60 * DAY) }) });
    await pause(20);
    expect(await words()).toContain(PROOF);
  });

  test("the host's own last word still waits on Mingla", async () => {
    const page = await chat(375, 1, SHORT, [ASK, at(10, mine)], { last_sender_kind: "requester" });
    expect(page.texts.map((t) => t.text)).toContain("Waiting on Mingla");
  });
});

test("a named teammate keeps the role after the name", () => {
  const label = (senderName: string | null, senderRole: string | null): string =>
    supportMessageSenderLabel({ senderName, senderRole, senderId: "s", requesterId: "r", shared: false, hostNames: {}, staffMode: false, agentLabel: "Mingla Support" });
  expect(label("Mingla Support", "Mingla Support")).toBe("Mingla Support");
  expect(label("Mingla Support", null)).toBe("Mingla Support");
  expect(label("Zara", "Mingla Support")).toBe("Zara · Mingla Support");
});
