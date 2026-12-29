/* eslint-disable import/first */
/**
 * #4931 faults 5, 6 and 7 on the RSVP guest list, on the real screen and the
 * real decision hooks.
 *   5: "Everyone who taps Going is in automatically." shows only on a listing
 *      known to let people straight in, never while someone waits;
 *   6: Approve, Deny, Remove and Approve all read "a of n answered" again;
 *   7: a name is never limited to one line, and the actions can drop below it.
 * FAILS ON REVERT: drop the approval mode from the hint, the answers key from
 * the decision hooks, or the wrap from the row.
 */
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
let mockMode: string | null = "auto";
let mockModeError: { message: string } | null = null;
let mockGuests: unknown[] = [];
const mockRpc = jest.fn(async (name: string) =>
  name === "host_list_rsvp_guests" ? { data: mockGuests, error: null } : { data: { appliedCount: 1, outcomes: [] }, error: null });
jest.mock("../../../services/supabase", () => {
  const read = { select: () => read, eq: () => read, maybeSingle: async () => ({ data: mockModeError ? null : { rsvp_approval_mode: mockMode }, error: mockModeError }) };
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
const { brandFormKeys } = require("../../../hooks/brandFormKeys");
/* eslint-enable @typescript-eslint/no-require-imports */

const HINT = "Everyone who taps Going is in automatically.";
const guest = (id: string, name: string, approval: string) => ({
  id, event_id: "ev", user_id: null, guest_name: name, guest_email: null, guest_phone: null, rsvp_status: "going", approval_status: approval,
  plus_count: 0, created_at: "2026-12-01T00:00:00Z", display_name: name, source: "web", plus_checkins: [],
});
let client: QueryClient;
let screen: ReturnType<typeof TestRenderer.create>;
const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i += 1) await act(async () => { await new Promise((done) => setTimeout(done, 3)); });
};
const open = async (): Promise<void> => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  await act(async () => {
    screen = TestRenderer.create(<QueryClientProvider client={client}><RsvpGuestConsole eventId="ev" /></QueryClientProvider>);
  });
  await settle();
};
const words = (): string => {
  const read = (node: Found | string): string => (typeof node === "string" ? node : node.children.map(read).join(""));
  return screen.root.findAll((node) => node.type === "Text").map(read).join(" | ");
};
const byId = (id: string): Found => screen.root.findAll((node) => node.props.testID === id && typeof node.type === "string")[0];

beforeEach(() => {
  mockMode = "auto";
  mockModeError = null;
  mockGuests = [guest("r1", "Ada Eze", "approved")];
  mockRpc.mockClear();
});
afterEach(async () => {
  await act(async () => screen.unmount());
  client.clear();
});

describe("#4931 fault 5: who gets in without being asked", () => {
  it("says so on a listing that lets people straight in", async () => {
    await open();
    expect(words()).toContain(HINT);
  });
  it.each([["the host approves each guest", "manual"], ["the listing has no setting", null]])("never when %s", async (_why, mode) => {
    mockMode = mode;
    await open();
    expect(words()).toContain("Ada Eze");
    expect(words()).not.toContain(HINT);
  });
  it("never while the setting can't be read", async () => {
    mockModeError = { message: "offline" };
    await open();
    expect(words()).not.toContain(HINT);
  });
  it("not while someone still waits, even when a search hides them", async () => {
    mockGuests = [guest("r1", "Ada Eze", "approved"), guest("r2", "Ned Okonkwo", "pending")];
    await open();
    await act(async () => screen.root.findAll((n) => n.type === "ScreenHeader")[0].props.actions[0].onPress());
    await act(async () => screen.root.findAll((n) => n.type === "Input")[0].props.onChangeText("Ada"));
    expect(words()).not.toContain("Ned Okonkwo");
    expect(words()).not.toContain(HINT);
  });
});

describe("#4931 fault 6: a decision reads the answers count again", () => {
  it.each([["Approve", "rsvp-approve-r2"], ["Deny", "rsvp-deny-r2"], ["Approve all", "rsvp-bulk-approve"]])("%s", async (_name, id) => {
    mockGuests = [guest("r1", "Ada Eze", "approved"), guest("r2", "Ned Okonkwo", "pending")];
    await open();
    client.setQueryData(brandFormKeys.rosterAnswers("ev"), { answered: 1 });
    client.setQueryData(brandFormKeys.rosterAnswers("other"), { answered: 1 });
    await act(async () => byId(id).props.onPress());
    await settle();
    expect(client.getQueryState(brandFormKeys.rosterAnswers("ev"))?.isInvalidated).toBe(true);
    expect(client.getQueryState(brandFormKeys.rosterAnswers("other"))?.isInvalidated).toBe(false);
  });
});

describe("#4931 fault 7: names at the largest text", () => {
  it("the name has no line limit, and the actions can take the next line", async () => {
    mockGuests = [guest("r2", "Maximilian Okonkwo-Hartmann", "pending")];
    await open();
    const [name] = screen.root.findAll((n) => n.type === "Text" && n.children[0] === "Maximilian Okonkwo-Hartmann");
    expect(name.props.numberOfLines).toBeUndefined();
    const body = StyleSheet.flatten((byId("rsvp-row-r2").props.style as unknown) instanceof Function
      ? byId("rsvp-row-r2").props.style({ pressed: false }) : byId("rsvp-row-r2").props.style);
    expect(body.flexBasis).toBeGreaterThanOrEqual(140);
    const row = screen.root.findAll((n) => typeof n.type === "string" && StyleSheet.flatten(n.props.style)?.flexWrap === "wrap"
      && n.children.some((c) => typeof c !== "string" && JSON.stringify(Object.keys(c.props)).includes("testID") && c.props.testID === "rsvp-row-r2"));
    expect(row.length).toBeGreaterThan(0);
  });
  it("the guest sheet shows the whole name too", async () => {
    mockGuests = [guest("r2", "Maximilian Okonkwo-Hartmann", "pending")];
    await open();
    await act(async () => byId("rsvp-row-r2").props.onPress());
    const names = screen.root.findAll((n) => n.type === "Text" && n.children[0] === "Maximilian Okonkwo-Hartmann");
    expect(names.map((n) => n.props.numberOfLines)).toEqual([undefined, undefined]);
  });
});
