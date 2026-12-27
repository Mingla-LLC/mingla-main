/**
 * #4931 — in Messages, a payment dispute under Mingla Support says what My
 * requests and its chat say, whole at any text size. Any other request keeps
 * its status tag. A dispute has no requester (dispute_ticket_make_v1): it is
 * listed for whoever the server lets read it, and nothing else is. Laid out with
 * the phone's own layout engine.
 */
import { afterEach, describe, expect, jest, test } from "@jest/globals";
import React from "react";

import { phoneLayout, type Layout } from "../../../test/phoneLayout";

let mockTickets: Record<string, unknown>[] = [];
let mockFontScale = 1;
jest.mock("react-native", () => ({
  ...jest.requireActual<object>("react-native"),
  useWindowDimensions: () => ({ width: 375, height: 667, scale: 2, fontScale: mockFontScale }),
}));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));
jest.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: mockTickets, isError: false }) }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ user: { id: "me" }, isAuthReady: true }) }));
jest.mock("../../../hooks/useBrandGroups", () => ({ useBrandGroups: () => ({ groups: [], loading: false, error: null, refresh: jest.fn() }) }));
jest.mock("../../../hooks/useBrandGuestChats", () => ({ useBrandGuestChats: () => ({ chats: [], activity: [], refresh: jest.fn() }) }));
jest.mock("../../../hooks/useSupportStaff", () => ({ useSupportStaff: () => ({ isStaff: false }) }));
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: false }) }));
jest.mock("../../../wrappers/SmartScrollView", () => ({ ScrollView: "View" }));
jest.mock("../../notifications/LazyPushOffBanner", () => ({ LazyPushOffBanner: () => null }));
jest.mock("../../support/LazySupportScreens", () => ({
  loadSupportScreens: async () => ({ supportListLabel: jest.requireActual<{ supportListLabel: unknown }>("../../support/supportRequestModel").supportListLabel }),
}));
jest.mock("../BrandEnquiryScreens", () => ({ BrandEnquiryListSection: () => null }));
jest.mock("../BrandGroupInboxList", () => ({ ...jest.requireActual<object>("../BrandGroupInboxList"), BrandGroupInboxList: ({ header }: { header: React.ReactNode }) => header }));
jest.mock("../../ui/SafeScreen", () => ({ SafeScreen: "View" }));
jest.mock("../../ui/TopBar", () => ({ TopBar: "TopBar" }));
jest.mock("../../ui/IconChrome", () => ({ IconChrome: "IconChrome" }));
jest.mock("../../ui/Button", () => ({ Button: "Button" }));
jest.mock("../../ui/Icon", () => ({ Icon: "Icon" }));

import { addMessagesEnglish } from "../../../i18n/brandMessagesEnglish";
import { BrandGroupInboxScreen } from "../BrandGroupInboxScreen";
import { BrandGroupInboxRow } from "../BrandGroupInboxList";
import { keepOwnTickets } from "../../support/supportRequestModel";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { act, create } = require("react-test-renderer") as {
  act: (run: () => void | Promise<void>) => Promise<void>;
  create: (element: React.ReactElement) => { root: { findAll: (is: (n: { type: unknown; props: Record<string, unknown> }) => boolean) => { props: Record<string, unknown> }[] }; unmount: () => void };
};
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

addMessagesEnglish();
let tree: ReturnType<typeof create>;
afterEach(() => act(() => tree.unmount()));
async function draw(over: object, width = 375, fontScale = 1): Promise<Layout> {
  mockTickets = [{ ...("dispute_proof" in over ? DISPUTE : MINE), ...over }];
  return show(width, fontScale);
}
/** What the screen gets: the rows the server let through, after the rule My requests uses. */
async function show(width = 375, fontScale = 1): Promise<Layout> {
  mockTickets = keepOwnTickets(mockTickets as never[], "me", ["b"]);
  mockFontScale = fontScale;
  await act(async () => { tree = create(<BrandGroupInboxScreen />); });
  return phoneLayout(tree, act, { width, fontScale });
}
/** As dispute_ticket_make_v1 makes it; dispute_proof follows in the same sweep. */
const DISPUTE = {
  id: "t", requester_user_id: null, requester_segment: "business", subject: "£250 dispute", status: "new", priority: "high", conversation_id: "c",
  brand_id: "b", origin: "staff", visibility: "brand", money_only: true, topic: "payouts", last_sender_kind: "staff", dispute_proof: null as unknown,
};
const MINE = { ...DISPUTE, requester_user_id: "me", subject: "Card reader", status: "pending", origin: "customer", visibility: "person", money_only: false };
const TAGS = ["New", "Open", "Pending", "Resolved", "Closed"];
const proof = (state: string, over: object = {}) => ({ wanted: state === "needs_answer", before: null, state, asked_at: "2026-12-24T10:00:00Z", ...over });
const mine = (created_at: string) => ({ sender_id: "me", sender_role_snapshot: null, is_internal: false, created_at });

test.each<[string, object, string]>([
  ["asked", { dispute_proof: proof("needs_answer") }, "Send your proof here."],
  ["asked again", { dispute_proof: proof("needs_answer"), dispute_messages: [mine("2026-12-24T09:00:00Z")] }, "Send any more proof here."],
  ["the host answered", { dispute_proof: proof("needs_answer"), dispute_messages: [mine("2026-12-24T11:00:00Z")], last_sender_kind: "customer" }, "Waiting on Mingla"],
  ["under review", { dispute_proof: proof("review") }, "This dispute was answered. The buyer's bank decides now."],
  ["late", { dispute_proof: proof("late") }, "The time to answer this dispute has ended."],
  ["won", { dispute_proof: proof("won") }, "This dispute was won."],
  ["lost", { dispute_proof: proof("lost") }, "This dispute was lost."],
  ["closed", { dispute_proof: proof("closed") }, "This dispute is closed."],
])("a dispute, %s", async (_when, over, words) => {
  for (const [width, size] of [[375, 1], [320, 1.6], [320, 3.57]]) {
    if (width === 320) await act(() => tree.unmount());
    const page = await draw(over, width, size);
    expect(page.texts.map((t) => t.text).filter((t) => TAGS.includes(t))).toEqual([]);
    const line = page.text(words);
    expect(line.lines.filter((l) => l.broken)).toEqual([]);
    expect(line.cut).toBe(false);
    const row = page.box("messages-support-ticket-t");
    expect(line.x + line.width).toBeLessThanOrEqual(row.x + row.width);
    expect(line.y + line.height).toBeLessThanOrEqual(row.y + row.height);
  }
  const [row] = tree.root.findAll((n) => n.props.testID === "messages-support-ticket-t");
  expect(row.props.accessibilityLabel).toContain(words);
});

test.each([["new", "New"], ["open", "Open"], ["pending", "Pending"], ["resolved", "Resolved"], ["closed", "Closed"]])("any other request, %s, keeps its tag", async (status, tag) => {
  const page = await draw({ status });
  expect(page.texts.map((t) => t.text).filter((t) => TAGS.includes(t))).toEqual([tag]);
});

test("only my own requests and my brands' disputes are listed, and they count as unread by the same rule", async () => {
  mockTickets = [
    { ...MINE, id: "mine", last_sender_kind: "customer" },
    { ...DISPUTE, id: "new" },
    { ...DISPUTE, id: "asked", dispute_proof: proof("needs_answer") },
    { ...DISPUTE, id: "sent", dispute_proof: proof("needs_answer"), last_sender_kind: "customer" },
    { ...DISPUTE, id: "done", dispute_proof: proof("won"), status: "resolved" },
    { ...DISPUTE, id: "other-brand", brand_id: "b2", dispute_proof: proof("needs_answer") },
    { ...MINE, id: "teammate", requester_user_id: "ann" },
    // In My requests, and not here: as before.
    { ...MINE, id: "teammate-shared", requester_user_id: "ann", visibility: "brand" },
    { ...MINE, id: "staff-shared", requester_user_id: null, origin: "staff", visibility: "brand" },
  ];
  const page = await show();
  const rows = tree.root.findAll((n) => n.type === "Pressable" && String(n.props.testID).startsWith("messages-support-ticket-"));
  expect(rows.map((n) => String(n.props.testID).slice("messages-support-ticket-".length))).toEqual(["mine", "new", "asked", "sent", "done"]);
  expect(page.texts.map((t) => t.text)).toContain("Mingla Support · 2");
  expect(tree.root.findAll((n) => n.type === "View" && n.props.accessibilityLabel === "New reply")).toHaveLength(2);
});

describe("large text", () => {
  const LONG = "The payout for our Friday night shows zero although every ticket was scanned at the door";
  test.each([320, 375].flatMap((width) => [1.4, 2, 3.57].map((size) => [width, size])))("%i wide, text × %d: the header and every row are whole", async (width, size) => {
    mockTickets = [{ ...MINE, id: "mine", subject: LONG, status: "resolved" }, { ...DISPUTE, id: "t", dispute_proof: proof("review") }];
    const page = await show(width, size);
    const said = page.texts.map((t) => t.text);
    expect(said).toEqual(expect.arrayContaining(["Messages", "New conversation", "Mingla Support", LONG, "£250 dispute", "Resolved", "Ask Ari"]));
    for (const text of page.texts) {
      expect([text.text, text.lines.filter((l) => l.broken), text.cut]).toEqual([text.text, [], false]);
      expect([text.text, text.x + text.width <= width]).toEqual([text.text, true]);
    }
    for (const id of ["mine", "t"]) {
      const row = page.box(`messages-support-ticket-${id}`);
      for (const text of page.texts.filter((t) => t.y >= row.y && t.y < row.y + row.height)) expect(text.y + text.height).toBeLessThanOrEqual(row.y + row.height);
    }
    // The letter stays inside its 40 square.
    for (const mark of page.texts.filter((t) => /^[MAN]$/.test(t.text))) expect(mark.height).toBeLessThanOrEqual(40);
  });

  test.each([320, 375])("%i wide: a brand's name is whole at the largest text", async (width) => {
    mockFontScale = 3.57;
    const row = { brandId: "b", brandName: "Harmattan Club Lagos", photoUrl: null, lastAt: "2026-12-24T10:00:00Z", teamUnread: 3, guestUnread: 12, group: null, guestChat: null, lastSide: null };
    await act(async () => { tree = create(<BrandGroupInboxRow row={row as never} viewerId="me" onPress={() => undefined} />); });
    const page = await phoneLayout(tree, act, { width, fontScale: 3.57 });
    const name = page.text("Harmattan Club Lagos");
    expect([name.cut, name.lines.filter((l) => l.broken)]).toEqual([false, []]);
    expect(name.x + name.width).toBeLessThanOrEqual(width);
    expect(page.text("H").height).toBeLessThanOrEqual(48);
  });

  test("at ordinary text the bar is the one it was", async () => {
    mockTickets = [MINE];
    await show();
    expect(tree.root.findAll((n) => n.type === "TopBar")).toHaveLength(1);
  });
});
