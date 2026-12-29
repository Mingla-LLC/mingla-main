/* eslint-disable import/first */
/**
 * #4931 — on a phone the RSVP guest list squeezed a waiting guest's name to one or two letters a
 * line at larger text, with Approve and Deny far down. The row relied on flexBasis to send the
 * actions to the next line, and Yoga reads the basis of a row's only flexible child as 0. Mounts
 * the real screen and lays its real styles out with Yoga (yogaRowLayout.mjs).
 * FAILS ON REVERT: put `minWidth: 0` back on the row's body, or drop the room that grows with the text.
 */
import { execFileSync } from "child_process";
import { join } from "path";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
Object.defineProperty(globalThis, "__DEV__", { configurable: true, value: false });

interface Found { type: unknown; props: Record<string, any>; children: (Found | string)[] }
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => { root: { findAll: (match: (node: Found) => boolean) => Found[] }; unmount: () => void };
  act: (run: () => void | Promise<void>) => Promise<void>;
};
const { act } = TestRenderer;

const mockProbe = (name: string) => (props: Record<string, unknown>) =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("react").createElement(name, props, props.children as React.ReactNode);
let mockGuests: unknown[] = [];
const mockRpc = jest.fn(async (name: string) =>
  name === "host_list_rsvp_guests" ? { data: mockGuests, error: null } : { data: { appliedCount: 1, outcomes: [] }, error: null });
jest.mock("../../../services/supabase", () => {
  const read = { select: () => read, eq: () => read, maybeSingle: async () => ({ data: { rsvp_approval_mode: "manual" }, error: null }) };
  return { supabase: { rpc: (name: string) => mockRpc(name), from: () => read } };
});
jest.mock("../../../services/guestRosterService", () => ({ createGuestRosterRequestId: () => "r" }));
jest.mock("../../../services/scanRsvpService", () => ({ checkInRsvpGuestByHand: jest.fn() }));
jest.mock("expo-router", () => ({ useRouter: () => ({ back: jest.fn() }), useFocusEffect: () => undefined, useLocalSearchParams: () => ({}) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true, user: { id: "u1" } }) }));
jest.mock("../../../hooks/useRsvpContributionRefunds", () => ({ useEventRsvpContributionRefunds: () => ({ data: [] }) }));
jest.mock("../../../services/sourceRefundService", () => ({ requestRsvpContributionRefund: jest.fn() }));
jest.mock("../../forms/formsOwner", () => ({ GuestAnswersPanel: () => null, GuestFormRequestRow: () => null, RosterAnswersProbe: () => null }));
jest.mock("../../refunds/SourceRefundStatusChip", () => ({ SourceRefundStatusChip: () => null }));
jest.mock("../../scanner/loyalty/DoorLoyalty", () => ({ DoorLoyalty: () => null }));
for (const name of ["Button", "Icon", "Input", "ScreenHeader", "ConfirmDialog", "Toast"]) {
  jest.doMock(`../../ui/${name}`, () => ({ [name]: mockProbe(name) }));
}
jest.doMock("../../ui/Sheet", () => ({ Sheet: (props: { visible: boolean; children: React.ReactNode }) => (props.visible ? props.children : null) }));
jest.mock("../../../wrappers/SmartScrollView", () => ({ ScrollView: mockProbe("ScrollView") }));

/* eslint-disable @typescript-eslint/no-require-imports */
const { StyleSheet } = require("react-native");
const { RsvpGuestConsole } = require("../RsvpGuestConsole");
/* eslint-enable @typescript-eslint/no-require-imports */


const NAME = "Olufunmilayo Adebayo-Smith";
const guest = (id: string, approval: string) => ({
  id, event_id: "ev", user_id: null, guest_name: NAME, guest_email: null, guest_phone: null, rsvp_status: "going", approval_status: approval,
  plus_count: 0, created_at: "2026-12-01T00:00:00Z", display_name: NAME, source: "web", plus_checkins: [],
});

interface Spec { id?: string; style?: Record<string, unknown>; children?: Spec[]; text?: string; fontSize?: number; width?: number; height?: number }
interface Box { left: number; top: number; width: number; height: number; brokenWord: boolean }

const wordsOf = (node: Found | string): string => (typeof node === "string" ? node : node.children.map(wordsOf).join(""));
/** The host tree below `node`, with text and buttons as measured leaves (button sizes read off an iPhone SE). */
const specOf = (node: Found, scale: number): Spec[] => {
  if (typeof node.type !== "string") return node.children.flatMap((child) => (typeof child === "string" ? [] : specOf(child, scale)));
  const raw = typeof node.props.style === "function" ? node.props.style({ pressed: false }) : node.props.style;
  const style = (StyleSheet.flatten(raw) ?? {}) as Record<string, any>;
  if (node.type === "Text") {
    const text = wordsOf(node);
    return [{ id: text, style, text, fontSize: style.fontSize * scale }];
  }
  if (node.type === "Button") {
    const grown = Math.min(scale, 2);
    return [{ id: node.props.label, width: 24 + (node.props.label === "Approve" ? 58 : 35) * grown, height: Math.max(36, 18 * grown) }];
  }
  if (node.type === "Icon") return [{ width: node.props.size, height: node.props.size }];
  return [{ id: node.props.testID, style, children: node.children.flatMap((child) => (typeof child === "string" ? [] : specOf(child, scale))) }];
};

/** The row that holds a guest, laid out `width` wide with the phone's text size at `scale`. */
const layOut = async (approval: string, scale: number, width: number): Promise<Record<string, Box>> => {
  jest.spyOn(require("react-native"), "useWindowDimensions").mockReturnValue({ width: width + 32, height: 667, scale: 2, fontScale: scale });
  mockGuests = [guest("r1", approval)];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  let screen!: ReturnType<typeof TestRenderer.create>;
  await act(async () => {
    screen = TestRenderer.create(<QueryClientProvider client={client}><RsvpGuestConsole eventId="ev" /></QueryClientProvider>);
  });
  for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 3)); });
  const holds = (node: Found): boolean => node.children.some((child) => typeof child !== "string" && (child.props.testID === "rsvp-row-r1" || (typeof child.type !== "string" && holds(child))));
  const [row] = screen.root.findAll((node) => node.type === "View" && holds(node));
  const [node] = specOf(row, scale);
  const out = execFileSync(process.execPath, [join(__dirname, "yogaRowLayout.mjs")], { input: JSON.stringify({ width, node: { ...node, id: "row" } }) });
  await act(async () => screen.unmount());
  client.clear();
  return JSON.parse(out.toString()) as Record<string, Box>;
};

/** iOS text sizes: large (the default), xL, xxL, xxxL, then the accessibility sizes. */
const IOS_LARGER = [1.118, 1.235, 1.353, 1.786, 2.143, 2.643, 3.143, 3.571];
const SE = 343; // an iPhone SE's 375 less the list's side gaps

describe("#4931: a waiting guest's name and the actions on a phone", () => {
  test.each([SE, 328])("at the normal text size they share one line, as before (%i wide)", async (width) => {
    const at = await layOut("pending", 1, width);
    expect(at.Approve.left).toBeGreaterThan(at[NAME].left + at[NAME].width);
    expect(at.Approve.top).toBeLessThan(at["rsvp-row-r1"].top + at["rsvp-row-r1"].height);
    expect(at.Deny.top).toBe(at.Approve.top);
  });

  test.each(IOS_LARGER)("at text size x%f the actions sit right under a name that keeps the card's width", async (scale) => {
    const at = await layOut("pending", scale, SE);
    const body = at["rsvp-row-r1"];
    expect(at.Approve.top).toBeGreaterThanOrEqual(body.top + body.height);
    expect(at.Approve.top - (body.top + body.height)).toBeLessThanOrEqual(16);
    expect(at[NAME].width).toBeGreaterThan(200);
    // The very largest sizes cannot fit a 12-letter word on any phone line.
    if (scale <= 2.643) expect(at[NAME].brokenWord).toBe(false);
    for (const label of ["Approve", "Deny"]) {
      expect(at[label].left).toBeGreaterThanOrEqual(0);
      expect(at[label].left + at[label].width).toBeLessThanOrEqual(SE);
    }
    expect(at.Deny.top + at.Deny.height).toBeLessThanOrEqual(at.row.height);
  });

  test("a guest who is going keeps the count beside the name, until the text is too large for both", async () => {
    const beside = await layOut("approved", 1.353, SE);
    expect(beside["0/1"].top).toBeLessThan(beside["rsvp-row-r1"].top + beside["rsvp-row-r1"].height);
    const under = await layOut("approved", 2.643, SE);
    expect(under["0/1"].top).toBeGreaterThanOrEqual(under["rsvp-row-r1"].top + under["rsvp-row-r1"].height);
    expect(under[NAME].brokenWord).toBe(false);
  });
});
