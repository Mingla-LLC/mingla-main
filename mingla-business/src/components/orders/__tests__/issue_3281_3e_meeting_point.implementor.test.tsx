/**
 * issue #3281 3e (wave 2, Host) — the meeting point on the order screen.
 *
 *   COPY     every server error code maps to plain words (the four approved
 *            ones verbatim); an unknown failure reads "Couldn't send. Try again."
 *   SEND     the RPC is called with the order and the trimmed text; a refusal
 *            throws the mapped words, never the code.
 *   PILL     "Needs meeting point" only for a live booking of an "I'll send it"
 *            experience with nothing sent; sent / cancelled / no such stop → none.
 *   EMBED    the orders read embeds experience_meeting_points (object or list).
 *   ROUTE    business.meeting_point_due opens the order, with or without its deep link.
 *   CARD     not sent → pill + Send meeting point; send → toast "Meeting point
 *            sent to Tolu"; sent → the text + Edit and resend; an unchanged
 *            resend → "No change to send" and no call; a refusal keeps the
 *            typed text and shows the words under the field; "Send to everyone
 *            on {date}" sends to the date.
 *
 * FAILS-ON-REVERT: delete the `case "business.meeting_point_due"` branch or the
 * orderPath() in the event deep link (ROUTE red); drop the unchanged check in
 * MeetingPointCard.submit (CARD unchanged red); drop
 * `experience_meeting_points ( … )` from fetchEventOrders (EMBED red).
 */
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type RpcResult = { data: unknown; error: { message: string } | null };
const mockRpc = jest.fn<(name: string, args: Record<string, unknown>) => Promise<RpcResult>>();
jest.mock("../../../services/supabase", () => ({
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) => mockRpc(name, args),
    from: () => ({}),
  },
}));
jest.mock("../../../store/currentBrandStore", () => ({
  useCurrentBrandStore: { getState: () => ({ currentBrandId: null }) },
}));
jest.mock("../../../services/mixpanelService", () => ({ mixpanelService: {} }));
jest.mock("../../../constants/supportHostFacing", () => ({
  HELP_AND_SUPPORT_ROUTE: "/help",
  helpSupportAnnouncementRoute: (id: string) => `/help/${id}`,
}));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }) }));

const mockStops: { data: Array<{ id: string; stopOrder: number; placeName: string }>; status: string } = {
  data: [{ id: "s3", stopOrder: 2, placeName: "Boat to Tarkwa Bay" }],
  status: "success",
};
const mockSendOne = jest.fn<(v: { orderId: string; text: string }) => Promise<unknown>>();
const mockSendDate = jest.fn<(v: { localDate: string; text: string }) => Promise<unknown>>();
jest.mock("../../../hooks/useMeetingPointStops", () => ({
  ...(jest.requireActual("../../../hooks/useMeetingPointStops") as object),
  useHostSendsStops: () => ({ data: mockStops.data, status: mockStops.status, refetch: jest.fn() }),
}));
jest.mock("../../../hooks/useMeetingPoint", () => ({
  useSendMeetingPoint: () => ({ mutateAsync: mockSendOne, isPending: false }),
  useSendMeetingPointToDate: () => ({ mutateAsync: mockSendDate, isPending: false }),
}));
const mockOrders: { data: unknown } = { data: null };
jest.mock("../../../hooks/useEventOrders", () => ({
  useEventOrders: () => ({ data: mockOrders.data }),
}));
jest.mock("../../ui/Sheet", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react") as typeof React;
  return {
    Sheet: ({ visible, children, onDismissed }: { visible: boolean; children: React.ReactNode; onDismissed?: () => void }) => {
      const was = R.useRef(visible);
      R.useEffect(() => {
        if (was.current && !visible) onDismissed?.();
        was.current = visible;
      }, [visible, onDismissed]);
      return visible ? R.createElement("SheetProbe", null, children) : null;
    },
  };
});
jest.mock("../../ui/SheetScrollLayout", () => ({
  SheetScrollLayout: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("SheetLayoutProbe", null, children, footer),
}));
jest.mock("../../ui/IconChrome", () => ({
  IconChrome: (props: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("IconChromeProbe", props),
}));
jest.mock("../../../utils/deferAfterDismiss", () => ({
  deferAfterDismiss: (fn: () => void) => fn(),
}));

import {
  MEETING_POINT_ERROR_CODES,
  MEETING_POINT_ERROR_COPY,
  MeetingPointError,
  meetingPointErrorCode,
  sendMeetingPoint,
} from "../../../services/meetingPointService";
import { orderNeedsMeetingPoint } from "../../../hooks/useMeetingPointStops";
import { meetingPointFromRow } from "../../../services/eventOrdersService";
import { resolveBusinessNavTarget } from "../../../services/businessNotificationRouting";
import { MeetingPointCard } from "../MeetingPointCard";
import type { OrderRecord } from "../../../store/orderStore";

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  children: Array<Node | string>;
  findAll: (p: (n: Node) => boolean) => Node[];
};
type Tree = { root: Node; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (el: React.ReactElement) => Tree;
  act: (cb: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;
const textOf = (node: Node | string): string =>
  typeof node === "string" ? node : (node.children ?? []).map(textOf).join("");
const press = async (tree: Tree, testID: string): Promise<void> => {
  const node = tree.root.findAll((n) => n.props?.testID === testID && typeof n.props?.onPress === "function")[0];
  if (node === undefined) throw new Error(`no ${testID}`);
  await act(async () => {
    await (node.props.onPress as () => unknown)();
  });
};
const type = async (tree: Tree, text: string): Promise<void> => {
  const field = tree.root.findAll((n) => n.props?.testID === "meeting-point-field" && typeof n.props?.onChangeText === "function")[0];
  await act(async () => {
    (field.props.onChangeText as (t: string) => void)(text);
  });
};

const ORDER_ID = "6f9b5c2e-1d4a-4b7e-9c3f-2a1b0c9d8e7f";
const EVENT_ID = "0e8f6a4b-3c2d-4e1f-8a9b-7c6d5e4f3a2b";

const order = (over: Partial<OrderRecord> = {}): OrderRecord =>
  ({
    id: ORDER_ID,
    eventId: EVENT_ID,
    brandId: "b1",
    buyer: { name: "Tolu Adeyemi", email: "tolu@example.com", phone: "", marketingOptIn: false },
    lines: [{ ticketTypeId: "t1", ticketNameAtPurchase: "General", quantity: 2, refundedQuantity: 0 }],
    bookedStartAt: "2026-12-14T10:00:00.000Z",
    status: "paid",
    cancelledAt: null,
    refunds: [],
    ...over,
  }) as unknown as OrderRecord;

const event = { id: EVENT_ID, name: "Island Day Out", timezone: "Africa/Lagos", singleStartAt: null };

const mount = async (o: OrderRecord, orders: OrderRecord[] = [o]): Promise<{ tree: Tree; notices: string[] }> => {
  const notices: string[] = [];
  let tree!: Tree;
  mockOrders.data = orders;
  await act(async () => {
    tree = TestRenderer.create(
      <MeetingPointCard order={o} event={event} onNotice={(m) => notices.push(m)} />,
    );
  });
  return { tree, notices };
};

beforeEach(() => {
  mockRpc.mockReset();
  mockSendOne.mockReset();
  mockSendDate.mockReset();
  mockStops.data = [{ id: "s3", stopOrder: 2, placeName: "Boat to Tarkwa Bay" }];
  mockStops.status = "success";
});

describe("#3281 3e — meeting point service", () => {
  test("COPY: every server code has words; the approved four are verbatim", () => {
    for (const code of MEETING_POINT_ERROR_CODES) {
      expect(MEETING_POINT_ERROR_COPY[code].length).toBeGreaterThan(0);
      expect(MEETING_POINT_ERROR_COPY[code]).not.toMatch(/_/);
      expect(meetingPointErrorCode({ message: code })).toBe(code);
    }
    expect(MEETING_POINT_ERROR_COPY.meeting_point_forbidden).toBe("You need event manager access to send this.");
    expect(MEETING_POINT_ERROR_COPY.meeting_point_order_inactive).toBe("This order is cancelled.");
    expect(MEETING_POINT_ERROR_COPY.meeting_point_text_invalid).toBe("Write the meeting point first.");
    expect(MEETING_POINT_ERROR_COPY.unknown).toBe("Couldn't send. Try again.");
    expect(meetingPointErrorCode({ message: "TypeError: Failed to fetch" })).toBe("unknown");
  });

  test("SEND: calls the RPC; a refusal throws the words, not the code", async () => {
    mockRpc.mockResolvedValueOnce({ data: { status: "sent", sentAt: "2026-12-13T17:40:00Z", revision: 1 }, error: null });
    await expect(sendMeetingPoint(ORDER_ID, "Gate 2")).resolves.toEqual({
      status: "sent",
      sentAt: "2026-12-13T17:40:00Z",
      revision: 1,
    });
    expect(mockRpc).toHaveBeenCalledWith("biz_experience_send_meeting_point", { p_order_id: ORDER_ID, p_text: "Gate 2" });
    mockRpc.mockResolvedValueOnce({ data: null, error: { message: "meeting_point_forbidden" } });
    const failure = await sendMeetingPoint(ORDER_ID, "Gate 2").catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(MeetingPointError);
    expect((failure as Error).message).toBe("You need event manager access to send this.");
  });

  test("PILL: live booking of an I'll send it experience with nothing sent", () => {
    expect(orderNeedsMeetingPoint({ status: "paid", cancelledAt: null }, 1)).toBe(true);
    expect(orderNeedsMeetingPoint({ status: "refunded_partial", cancelledAt: null }, 1)).toBe(true);
    expect(orderNeedsMeetingPoint({ status: "paid", cancelledAt: null, meetingPoint: { text: "x" } }, 1)).toBe(false);
    expect(orderNeedsMeetingPoint({ status: "refunded_full", cancelledAt: null }, 1)).toBe(false);
    expect(orderNeedsMeetingPoint({ status: "cancelled", cancelledAt: "2026-12-01T00:00:00Z" }, 1)).toBe(false);
    expect(orderNeedsMeetingPoint({ status: "paid", cancelledAt: null }, 0)).toBe(false);
  });

  test("EMBED: the orders read carries the meeting point (object or list)", () => {
    const row = { meeting_point: "Gate 2", sent_at: "2026-12-13T17:40:00Z", revision: 2 };
    expect(meetingPointFromRow(row)).toEqual({ text: "Gate 2", sentAt: "2026-12-13T17:40:00Z", revision: 2 });
    expect(meetingPointFromRow([row])).toEqual({ text: "Gate 2", sentAt: "2026-12-13T17:40:00Z", revision: 2 });
    expect(meetingPointFromRow(null)).toBeNull();
    expect(meetingPointFromRow([])).toBeNull();
    // #4943: the orders list reads public.host_event_orders_page, which builds the same embed server-side.
    const source = fs.readFileSync(
      path.resolve(__dirname, "../../../../../supabase/migrations/20290305204943_issue_4943_host_event_orders_page.sql"),
      "utf8",
    );
    expect(source).toMatch(/'experience_meeting_points',\s*\(\s*SELECT jsonb_build_object\(\s*'meeting_point', mp\.meeting_point,\s*'sent_at', mp\.sent_at,\s*'revision', mp\.revision/);
  });

  test("ROUTE: the reminder opens the order, with or without its deep link", () => {
    expect(
      resolveBusinessNavTarget({
        type: "business.meeting_point_due",
        deepLink: `mingla-business://event/${EVENT_ID}/orders/${ORDER_ID}`,
      }),
    ).toBe(`/event/${EVENT_ID}/orders/${ORDER_ID}`);
    expect(
      resolveBusinessNavTarget({ type: "business.meeting_point_due", event_id: EVENT_ID, order_id: ORDER_ID }),
    ).toBe(`/event/${EVENT_ID}/orders/${ORDER_ID}`);
    expect(resolveBusinessNavTarget({ type: "business.meeting_point_due", event_id: EVENT_ID })).toBe(
      `/event/${EVENT_ID}/orders`,
    );
    // An ordinary event link is unchanged.
    expect(resolveBusinessNavTarget({ type: "business.order_paid", deepLink: `mingla-business://event/${EVENT_ID}` })).toBe(
      `/event/${EVENT_ID}`,
    );
  });
});

describe("#3281 3e — Meeting point card", () => {
  test("CARD not sent → send → toast", async () => {
    mockSendOne.mockResolvedValueOnce({ status: "sent", sentAt: "2026-12-13T17:40:00Z", revision: 1 });
    const { tree, notices } = await mount(order());
    const text = textOf(tree.root as unknown as Node);
    expect(text).toContain("Needs meeting point");
    expect(text).toContain("Stop 3, Boat to Tarkwa Bay is set to I'll send it. Tolu sees what you write on their ticket and by email.");
    await press(tree, "meeting-point-send");
    expect(textOf(tree.root as unknown as Node)).toContain("Meeting point for Tolu");
    await type(tree, "  Meet at gate 2.  ");
    await press(tree, "meeting-point-submit");
    expect(mockSendOne).toHaveBeenCalledWith({ orderId: ORDER_ID, text: "Meet at gate 2." });
    expect(notices).toEqual(["Meeting point sent to Tolu"]);
    tree.unmount();
  });

  test("CARD sent → Edit and resend unchanged → no call, 'No change to send'", async () => {
    const sent = order({ meetingPoint: { text: "Meet at gate 2.", sentAt: "2026-12-13T17:40:00Z", revision: 1 } });
    const { tree, notices } = await mount(sent);
    const text = textOf(tree.root as unknown as Node);
    expect(text).toContain("Meet at gate 2.");
    const edit = tree.root.findAll((n) => n.props?.testID === "meeting-point-edit")[0];
    expect(edit.props.label).toBe("Edit and resend");
    expect(text).not.toContain("Needs meeting point");
    await press(tree, "meeting-point-edit");
    expect(textOf(tree.root as unknown as Node)).toContain("Edit meeting point");
    await press(tree, "meeting-point-submit");
    expect(mockSendOne).not.toHaveBeenCalled();
    expect(notices).toEqual(["No change to send"]);
    tree.unmount();
  });

  test("CARD refusal keeps the typed text and shows the words", async () => {
    mockSendOne.mockRejectedValueOnce(new MeetingPointError("meeting_point_order_inactive"));
    const { tree, notices } = await mount(order());
    await press(tree, "meeting-point-send");
    await type(tree, "Gate 2");
    await press(tree, "meeting-point-submit");
    const text = textOf(tree.root as unknown as Node);
    expect(text).toContain("This order is cancelled.");
    const field = tree.root.findAll((n) => n.props?.testID === "meeting-point-field" && typeof n.props?.onChangeText === "function")[0];
    expect(field.props.value).toBe("Gate 2");
    expect(notices).toEqual([]);
    tree.unmount();
  });

  test("CARD send to everyone on the date", async () => {
    mockSendDate.mockResolvedValueOnce({ status: "sent", orders: 3, sent: 2, updated: 0, unchanged: 0, kept: 1 });
    const other = order({ id: "7f9b5c2e-1d4a-4b7e-9c3f-2a1b0c9d8e7f", buyer: { name: "Chidi", email: "", phone: "", marketingOptIn: false } });
    const { tree, notices } = await mount(order(), [order(), other]);
    const link = tree.root.findAll((n) => n.props?.testID === "meeting-point-send-date")[0];
    expect(textOf(link)).toMatch(/^Send to everyone on /);
    await press(tree, "meeting-point-send-date");
    await type(tree, "Gate 2");
    await press(tree, "meeting-point-submit");
    expect(mockSendDate).toHaveBeenCalledWith({ localDate: "2026-12-14", text: "Gate 2" });
    expect(notices[0]).toMatch(/^Meeting point sent to 2 bookings on .*\. 1 booking keeps its own\.$/);
    tree.unmount();
  });

  test("CARD hidden when the experience has no I'll send it stop", async () => {
    mockStops.data = [];
    const { tree } = await mount(order());
    expect(textOf(tree.root as unknown as Node)).toBe("");
    tree.unmount();
  });
});
