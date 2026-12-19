/**
 * issue #3281 3d/3e (wave 2, Explorer) — the ticket's "Your stops" card.
 *
 *   LOADING  skeleton rows.
 *   ERROR    "Couldn't load your stops. Try again." + a retry that reads again.
 *   STREET   Show address / Share after booking: street + Open in maps.
 *   CALM     I'll send it, not sent, > 24 h: "Your host will send the meeting point".
 *   DUE      within 24 h: the approved warning + Message {Brand}.
 *   SENT     the host's text, a phone number in it tappable, "Sent …".
 *   CONTACT  the four fallbacks, never a dead tap: takes messages → the sheet;
 *            email → mailto; phone → tel (a malformed email falls through);
 *            none → the drawn Mingla support sheet (not a system dialog).
 *   WIRED    the ticket screen mounts the card for experiences and the service
 *            reads pg_my_experience_stops (a received ticket reads its order);
 *            a #4473 shared holder's purchase detail mounts it too.
 *
 * FAILS-ON-REVERT: drop the `due` branch in StopRow (DUE + CONTACT red), or the
 * support fallback in MessageBrandButton, or put Alert.alert back for the
 * support step (CONTACT support red).
 */
import React from "react";
import fs from "node:fs";
import path from "node:path";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type TestNode = {
  type: unknown;
  props: Record<string, unknown>;
  children: Array<TestNode | string>;
  findAll: (predicate: (node: TestNode) => boolean) => TestNode[];
};
type Renderer = { root: TestNode; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;
const textOf = (node: TestNode | string): string =>
  typeof node === "string" ? node : node.children.map(textOf).join("");

const mockQueries: Record<string, { data: unknown; isPending: boolean; isError: boolean; refetch: jest.Mock }> = {};
jest.mock("@tanstack/react-query", () => ({
  useQuery: (opts: { queryKey: readonly unknown[] }) => {
    const kind = String(opts.queryKey[1]);
    return (
      mockQueries[kind] ?? { data: undefined, isPending: false, isError: false, refetch: jest.fn() }
    );
  },
}));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("../../../services/supabase", () => ({ supabase: { rpc: jest.fn(), from: jest.fn() } }));
jest.mock("../../../hooks/useBrandEnquiries", () => ({
  useBrandIdentity: () => ({ data: { id: "b1", name: "Harmattan Club", slug: "harmattan-club", theme: null } }),
}));
const mockMessage = { available: false, open: jest.fn(), overlays: null };
jest.mock("../../brandEnquiry/useExplorerBrandMessage", () => ({
  useExplorerBrandMessage: () => mockMessage,
}));
const mockOpenMaps = jest.fn();
jest.mock("../../../utils/openMapsTarget", () => ({
  openMapsTarget: (...args: unknown[]) => mockOpenMaps(...args),
}));
jest.mock("../../ui/Toast", () => ({ toastManager: { error: jest.fn(), show: jest.fn() } }));

const mockOpenURL = jest.fn((_url: string) => undefined);
jest.mock("../../InAppBrowserProvider", () => ({
  useOpenInMingla: () => ({ open: (url: string) => mockOpenURL(url), openDocument: jest.fn() }),
}));
// The drawn support sheet (design §9): the shared sheet primitive is stubbed to
// show its children while visible.
const mockSheetProps: { last: Record<string, unknown> | null } = { last: null };
jest.mock("../../ui/BaseBottomSheet", () => ({
  BaseBottomSheet: (props: { visible: boolean; children: React.ReactNode }) => {
    mockSheetProps.last = props as unknown as Record<string, unknown>;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return props.visible ? require("react").createElement("SheetProbe", null, props.children) : null;
  },
}));
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const RN = require("react-native") as {
  Alert: { alert: jest.Mock };
  Platform: { OS: string };
  ActionSheetIOS: { showActionSheetWithOptions: jest.Mock };
};
const mockAlert = jest.fn();
(RN.Alert as unknown as { alert: jest.Mock }).alert = mockAlert;
// #4969 (item 9): on iPhone "Open in maps" asks first, through the system sheet.
RN.Platform.OS = "ios";
const mockActionSheet = jest.fn();
// react-native-web (this config's react-native) has no ActionSheetIOS, so install one.
(RN as unknown as { ActionSheetIOS: { showActionSheetWithOptions: jest.Mock } }).ActionSheetIOS = {
  showActionSheetWithOptions: mockActionSheet,
};

import { ExperienceStopsCard } from "../ExperienceStopsCard";
import { EXPERIENCE_HOST_SENDS_MEETING_POINT } from "@mingla/offering-rendering/experienceStopAddress";
import { EXPERIENCE_MEETING_POINT_NOT_SENT } from "@mingla/offering-rendering/experienceBookedStops";
import { parseBookedExperienceStops } from "@mingla/offering-rendering/experienceBookedStops";

const booked = (mp: Record<string, unknown>) =>
  parseBookedExperienceStops({
    orderId: "o1",
    eventId: "e1",
    bookedStartAt: "2026-12-14T10:00:00Z",
    stops: [
      { id: "s1", stopOrder: 0, placeName: "Terra Kulture", areaLine: "Victoria Island, NG", addressVisibility: "after_booking", address: "1376 Tiamiyu Savage St", lat: 6.43, lng: 3.42 },
      { id: "s2", stopOrder: 1, placeName: "Freedom Park", areaLine: "Lagos Island, NG", addressVisibility: "public", address: "1 Hospital Rd", lat: 6.45, lng: 3.39 },
      { id: "s3", stopOrder: 2, placeName: "Boat to Tarkwa Bay", areaLine: "Lekki, NG", addressVisibility: "host_sends", address: null, lat: null, lng: null },
    ],
    meetingPoint: { state: "not_sent", text: null, sentAt: null, revision: null, dueSoon: false, ...mp },
  });

const setStops = (data: unknown, over: Partial<{ isPending: boolean; isError: boolean }> = {}): jest.Mock => {
  const refetch = jest.fn();
  mockQueries.experienceStops = { data, isPending: over.isPending ?? false, isError: over.isError ?? false, refetch };
  return refetch;
};
const setChannels = (email: string | null, phone: string | null): void => {
  mockQueries.brandChannels = { data: { email, phone }, isPending: false, isError: false, refetch: jest.fn() };
};

const render = async (): Promise<Renderer> => {
  let tree!: Renderer;
  await act(async () => {
    tree = TestRenderer.create(
      <ExperienceStopsCard
        userId="u1"
        orderId="o1"
        eventId="e1"
        brandId="b1"
        brandSlug="harmattan-club"
        brandName="Harmattan Club"
        experienceTitle="Island Day Out"
        timezone="Africa/Lagos"
        bookingLine="Island Day Out · Sat 14 Dec · 7K2Q91AB"
      />,
    );
  });
  return tree;
};
const press = async (tree: Renderer, testID: string): Promise<void> => {
  const node = tree.root.findAll((n) => n.props?.testID === testID && typeof n.props?.onPress === "function")[0];
  if (node === undefined) throw new Error(`no ${testID}`);
  await act(async () => {
    (node.props.onPress as () => void)();
  });
};

beforeEach(() => {
  for (const key of Object.keys(mockQueries)) delete mockQueries[key];
  mockMessage.available = false;
  mockMessage.open.mockReset();
  mockOpenURL.mockClear();
  mockAlert.mockReset();
  mockPush.mockReset();
  mockOpenMaps.mockReset();
  setChannels(null, null);
});

describe("#3281 3e — Explorer Your stops", () => {
  test("LOADING and ERROR", async () => {
    setStops(undefined, { isPending: true });
    let tree = await render();
    expect(tree.root.findAll((n) => n.props?.testID === "experience-stops-loading").length).toBeGreaterThan(0);
    tree.unmount();
    const refetch = setStops(undefined, { isError: true });
    tree = await render();
    expect(textOf(tree.root)).toContain("ticket.stops.loadError");
    await press(tree, "experience-stops-retry");
    expect(refetch).toHaveBeenCalledTimes(1);
    tree.unmount();
  });

  test("STREET + CALM", async () => {
    setStops(booked({}));
    const tree = await render();
    const text = textOf(tree.root);
    expect(text).toContain("1376 Tiamiyu Savage St");
    expect(text).toContain("1 Hospital Rd");
    expect(text).toContain(EXPERIENCE_HOST_SENDS_MEETING_POINT);
    expect(text).not.toContain(EXPERIENCE_MEETING_POINT_NOT_SENT);
    await press(tree, "experience-stop-1-maps");
    // #4969: iPhone asks Apple Maps or Google Maps; nothing opens until a pick.
    expect(mockActionSheet).toHaveBeenCalledTimes(1);
    expect(mockActionSheet.mock.calls[0][0].options).toEqual(["Apple Maps", "Google Maps", "Cancel"]);
    expect(mockOpenMaps).not.toHaveBeenCalled();
    await act(async () => {
      (mockActionSheet.mock.calls[0][1] as (index: number) => void)(1);
    });
    expect(mockOpenMaps.mock.calls[0][0]).toEqual({ label: "1376 Tiamiyu Savage St", geo: { lat: 6.43, lng: 3.42 } });
    expect(mockOpenMaps.mock.calls[0][1].app).toBe("google");
    tree.unmount();
  });

  test("DUE + SENT", async () => {
    setStops(booked({ dueSoon: true }));
    let tree = await render();
    expect(textOf(tree.root)).toContain(EXPERIENCE_MEETING_POINT_NOT_SENT);
    expect(tree.root.findAll((n) => n.props?.testID === "experience-stops-message-brand").length).toBeGreaterThan(0);
    tree.unmount();
    setStops(booked({ state: "sent", text: "Gate 2. Call Kunle on 0803 555 0142.", sentAt: "2026-12-13T17:40:00Z", revision: 1 }));
    tree = await render();
    const text = textOf(tree.root);
    expect(text).toContain("ticket.stops.meetingPoint");
    expect(text).toContain("Gate 2. Call Kunle on ");
    const phone = tree.root.findAll((n) => n.props?.accessibilityRole === "link" && typeof n.props?.onPress === "function")[0];
    await act(async () => {
      (phone.props.onPress as () => void)();
    });
    expect(mockOpenURL).toHaveBeenCalledWith("tel:08035550142");
    tree.unmount();
  });

  test("CONTACT: sheet, email, phone, Mingla support", async () => {
    setStops(booked({ dueSoon: true }));
    mockMessage.available = true;
    let tree = await render();
    await press(tree, "experience-stops-message-brand");
    expect(mockMessage.open).toHaveBeenCalledTimes(1);
    tree.unmount();

    mockMessage.available = false;
    setChannels("hello@harmattanclub.ng", "+234 803 555 0100");
    tree = await render();
    await press(tree, "experience-stops-message-brand");
    expect(mockOpenURL.mock.calls[0][0]).toMatch(/^mailto:hello@harmattanclub\.ng\?subject=/);
    tree.unmount();

    setChannels(null, "+234 803 555 0100");
    tree = await render();
    await press(tree, "experience-stops-message-brand");
    expect(mockOpenURL.mock.calls[1][0]).toBe("tel:+2348035550100");
    tree.unmount();

    // Rework (tester P3-4): a malformed brand email falls through to the phone.
    setChannels("hello at harmattan", "+234 803 555 0100");
    tree = await render();
    await press(tree, "experience-stops-message-brand");
    expect(mockOpenURL.mock.calls[2][0]).toBe("tel:+2348035550100");
    tree.unmount();

    // None of them: the drawn "Get help with this booking" sheet, never a
    // system dialog; its button opens Mingla support.
    setChannels(null, null);
    tree = await render();
    expect(tree.root.findAll((n) => n.props?.testID === "meeting-point-support-sheet")).toHaveLength(0);
    await press(tree, "experience-stops-message-brand");
    expect(mockAlert).not.toHaveBeenCalled();
    expect(tree.root.findAll((n) => n.props?.testID === "meeting-point-support-sheet").length).toBeGreaterThan(0);
    expect(mockSheetProps.last?.wrapInRNModal).toBe(true);
    await press(tree, "meeting-point-support-contact");
    expect(mockPush).toHaveBeenCalledWith("/support/new?from=experience_meeting_point");
    expect(tree.root.findAll((n) => n.props?.testID === "meeting-point-support-sheet")).toHaveLength(0);
    tree.unmount();
  });

  test("WIRED: the ticket screen and the service", () => {
    const root = path.resolve(__dirname, "../../../..");
    const screen = fs.readFileSync(path.join(root, "app/purchases/[kind]/[id].tsx"), "utf8");
    expect(screen).toContain("<ExperienceStopsCard");
    expect(screen).toContain('order.eventType === "experience"');
    // #4473 — a live shared holder of the booking sees the card too.
    const shared = fs.readFileSync(path.join(root, "src/components/purchases/SharedPurchaseDetail.tsx"), "utf8");
    expect(shared).toContain("<ExperienceStopsCard");
    expect(shared).toContain('purchase.offeringType === "experience"');
    expect(shared).toContain("orderId={purchase.orderId}");
    expect(screen).toMatch(/<SharedPurchaseDetail[\s\S]*?userId=\{userId\}/);
    const service = fs.readFileSync(path.join(root, "src/services/purchasesService.ts"), "utf8");
    expect(service).toContain('supabase.rpc("pg_my_experience_stops"');
    expect(service).toContain("stopsOrderId: row.order_id ?? null");
    const en = JSON.parse(fs.readFileSync(path.join(root, "src/i18n/locales/en/purchases.json"), "utf8")) as {
      ticket: { stops: Record<string, string> };
    };
    expect(en.ticket.stops.title).toBe("Your stops");
    expect(en.ticket.stops.loadError).toBe("Couldn't load your stops. Try again.");
    expect(en.ticket.stops.supportTitle).toBe("Get help with this booking");
    expect(en.ticket.stops.supportWhy).toBe(
      "{{brand}} hasn't set up a way to reach them yet. Mingla support will contact them for you.",
    );
    expect(en.ticket.stops.supportAction).toBe("Contact Mingla support");
  });
});
