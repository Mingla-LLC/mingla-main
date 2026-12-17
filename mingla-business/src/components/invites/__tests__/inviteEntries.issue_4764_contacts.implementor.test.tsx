// MINGLA-INVARIANT: I-4764-PHONE-CONTACTS-SWITCH | issue #4764 | Every Add from my contacts entry shows only when the DB flag phone_contacts_invites_v1 reads true and the binary carries expo-contacts; loading, error, a missing row or no session read as off.
/**
 * #4764 contacts track — entry points (render): the Invite people menu, the
 * empty-Book tile, the invitee row actions, the creator's texts-left counter,
 * and the creator's selection after "Add from my contacts".
 */
import React from "react";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer");
const { act } = TestRenderer;

const mockAvailable = jest.fn(() => true);
const mockFlag = jest.fn(async (_key?: string): Promise<boolean> => true);
jest.mock("../../../services/featureFlagService", () => ({ getFeatureFlag: (key: string) => mockFlag(key) }));
const mockAllowance = jest.fn();
let mockOS = "ios";
// eslint-disable-next-line @typescript-eslint/no-require-imports
Object.defineProperty(require("react-native").Platform, "OS", { get: () => mockOS, configurable: true });

jest.mock("../../../features/phone-contacts/LazyPhoneContactsFlow", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react");
  return {
    isPhoneContactsAvailable: () => mockAvailable(),
    LazyPhoneContactsFlow: (props: Record<string, unknown>) => R.createElement("phone-contacts-flow", props),
  };
});
jest.mock("../../../hooks/useInviteTextAllowance", () => ({ useInviteTextAllowance: () => mockAllowance() }));
jest.mock("expo-router", () => ({ useFocusEffect: jest.fn(), useRouter: () => ({ push: jest.fn() }), router: { push: jest.fn() } }));
jest.mock("../../../hooks/useGuestRosterList", () => ({ useGuestRoster: jest.fn() }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock("../../ui/IconChrome", () => ({ IconChrome: () => null }));
// #4931: the guest roster now uses ScreenHeader, whose menu reaches the native sheet module
// (it reads __DEV__, which this lane does not define). These tests never render the header.
jest.mock("../../ui/ScreenHeader", () => ({ ScreenHeader: () => null }));
jest.mock("../../ui/Button", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react");
  return { Button: (props: Record<string, unknown>) => R.createElement("button", props) };
});
jest.mock("../../ui/Sheet", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react");
  return { Sheet: (props: { children?: React.ReactNode; visible: boolean; testID?: string }) =>
    props.visible ? R.createElement("sheet", { testID: props.testID }, props.children) : null };
});
jest.mock("../../ui/GlassCard", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const R = require("react");
  return { GlassCard: (props: { children?: React.ReactNode; testID?: string }) => R.createElement("glass", { testID: props.testID }, props.children) };
});

import { InvitePeopleMenuSheet } from "../InvitePeopleEntry";
import {
  addedAndSelectedBanner,
  canTextMoreLine,
  EMPTY_BOOK_BODY_PHONE,
  EMPTY_BOOK_BODY_WEB,
  overTextLimit,
  selectionAfterContactsAdded,
  splitChannelsForTextLimit,
  textsLeftLine,
} from "../InvitePeopleStep";
import InviteTextAllowanceLine from "../InviteTextAllowanceLine";
import { EMPTY_WIZARD_INVITE_SOURCES } from "../../../features/invites/inviteSelectionModel";
import {
  EmptyBookContactsTile,
  emptyBookTileVariant,
  TILE_HIDDEN_TOAST,
} from "../../people/EmptyBookContactsTile";
import { useHomeSetupPromptStore } from "../../../store/homeSetupPromptStore";
import { useToastStore } from "../../ui/toastStore";
import { InviteeActions } from "../../guests/GuestRosterExperience";
import type { GuestRosterRow } from "../../../types/guestRoster";

type Node = { props: Record<string, unknown>; type: unknown; findAll: (p: (n: Node) => boolean) => Node[] };
const texts = (root: Node): string[] =>
  root.findAll((n) => typeof n.type === "string" && typeof n.props.children === "string").map((n) => n.props.children as string);
const byTestId = (root: Node, id: string): Node[] => root.findAll((n) => n.props.testID === id && typeof n.type === "string");

function render(el: React.ReactElement): Node {
  let r: { root: Node } | null = null;
  act(() => { r = TestRenderer.create(el); });
  return (r as unknown as { root: Node }).root;
}

import { PHONE_CONTACTS_FLAG_KEY, refreshPhoneContactsSwitch, setPhoneContactsSwitch } from "../../../features/phone-contacts/phoneContactsSwitch";

beforeEach(() => { mockOS = "ios"; mockFlag.mockImplementation(async () => true); act(() => { setPhoneContactsSwitch(true); }); });

describe("contacts entry switch phone_contacts_invites_v1 (#4764)", () => {
  const base = { visible: true, eventName: "Lantern Room Supper", onClose: jest.fn(), onContacts: jest.fn(), onImportFile: jest.fn(), onChooseBook: jest.fn() };
  it("switch OFF hides Add from my contacts in the menu and the empty-Book tile, even with the module", () => {
    mockAvailable.mockReturnValue(true);
    mockFlag.mockImplementation(async () => false);
    act(() => { setPhoneContactsSwitch(false); });
    const root = render(<InvitePeopleMenuSheet {...base} bookEmpty={false} />);
    expect(texts(root)).not.toContain("Add from my contacts");
    act(() => { useHomeSetupPromptStore.setState({ hasHydrated: true, contactsTileHidden: {} }); });
    const tile = render(<EmptyBookContactsTile surface="home" userId="u9" bookCount={0} onAddFromContacts={jest.fn()} />);
    expect(texts(tile)).not.toContain("Bring in your phone contacts");
  });
  it("the server answer turns it on without a reload, and a failed read keeps it off", async () => {
    mockAvailable.mockReturnValue(true);
    act(() => { setPhoneContactsSwitch(false); });
    mockFlag.mockImplementation(async () => { throw new Error("offline"); });
    await act(async () => { await refreshPhoneContactsSwitch(); });
    const off = render(<InvitePeopleMenuSheet {...base} bookEmpty={false} />);
    expect(texts(off)).not.toContain("Add from my contacts");
    mockFlag.mockImplementation(async () => true);
    await act(async () => { await refreshPhoneContactsSwitch(); });
    expect(mockFlag).toHaveBeenLastCalledWith(PHONE_CONTACTS_FLAG_KEY);
    expect(texts(off)).toContain("Add from my contacts");
  });
});

describe("Invite people menu (#4764)", () => {
  const base = { visible: true, eventName: "Lantern Room Supper", onClose: jest.fn(), onContacts: jest.fn(), onImportFile: jest.fn(), onChooseBook: jest.fn() };
  it("phone with contacts: Add from my contacts + Choose from Your Book + Cancel", () => {
    mockAvailable.mockReturnValue(true);
    const root = render(<InvitePeopleMenuSheet {...base} bookEmpty={false} />);
    expect(texts(root)).toEqual(expect.arrayContaining([
      "Invite people", "They're invited to Lantern Room Supper and show on its guest list.",
      "Add from my contacts", "Choose from Your Book",
    ]));
    expect(byTestId(root, "invite-menu-import")).toHaveLength(0);
  });
  it("contacts unavailable on this binary: the row is hidden", () => {
    mockAvailable.mockReturnValue(false);
    const root = render(<InvitePeopleMenuSheet {...base} bookEmpty={false} />);
    expect(texts(root)).not.toContain("Add from my contacts");
  });
  it("web: Import a file instead of contacts", () => {
    mockOS = "web";
    mockAvailable.mockReturnValue(false);
    const root = render(<InvitePeopleMenuSheet {...base} bookEmpty={false} />);
    expect(texts(root)).toContain("Import a file");
    expect(texts(root)).not.toContain("Add from my contacts");
    mockOS = "ios";
  });
  it("Choose from Your Book is dimmed when the Book is empty", () => {
    mockAvailable.mockReturnValue(true);
    const root = render(<InvitePeopleMenuSheet {...base} bookEmpty />);
    const row = root.findAll((n) => n.props.testID === "invite-menu-book" && n.props.accessibilityState !== undefined)[0];
    expect(row.props.accessibilityState).toEqual({ disabled: true });
  });
});

describe("Invite people step contacts rules (#4764)", () => {
  it("added people join Choose people and Text is ticked when any has a phone", () => {
    const r = selectionAfterContactsAdded({ ...EMPTY_WIZARD_INVITE_SOURCES, personIds: ["p1"] }, ["p1"], ["email"], { brandPersonIds: ["p3", "p2"], withPhone: ["p2"] });
    expect(r.ids).toEqual(["p1", "p2", "p3"]);
    expect(r.selection.personIds).toEqual(expect.arrayContaining(["p1", "p2", "p3"]));
    expect(r.selection.includeEveryone).toBe(false);
    expect(r.selection.deliveryChannels).toEqual(expect.arrayContaining(["email", "sms"]));
  });
  it("no phone: channels unchanged", () => {
    const r = selectionAfterContactsAdded(EMPTY_WIZARD_INVITE_SOURCES, [], ["email"], { brandPersonIds: ["p1"], withPhone: [] });
    expect(r.selection.deliveryChannels).toEqual(["email"]);
  });
  it("copy", () => {
    expect(addedAndSelectedBanner(4)).toBe("4 people added to Your Book and selected.");
    expect(EMPTY_BOOK_BODY_PHONE).toBe("Pick people from your phone. They're saved to Your Book and selected here.");
    expect(EMPTY_BOOK_BODY_WEB).toBe("Upload a CSV of people you know. They're saved to Your Book and selected here.");
    expect(canTextMoreLine(12)).toBe("You can text 12 more this month.");
    expect(textsLeftLine(1)).toBe("1 text left this month");
  });
  it("over-limit only when Text is on and reachable > remaining", () => {
    expect(overTextLimit(["sms"], 30, 12)).toBe(true);
    expect(overTextLimit(["sms"], 12, 12)).toBe(false);
    expect(overTextLimit(["email"], 30, 12)).toBe(false);
    expect(overTextLimit(["sms"], null, 12)).toBe(false);
  });
  it("over the limit the creator step splits (texts up to the limit, the rest Email and Push), never just a warning", () => {
    mockAllowance.mockReturnValue({ data: { cap: 100, used: 88, remaining: 12, resetsAt: null, limitSource: null } });
    const onSplit = jest.fn();
    let root = render(<InviteTextAllowanceLine brandId="b1" channels={["sms"]} smsReachable={30} onSplitNeeded={onSplit} />);
    expect(texts(root)).toEqual([
      "12 texts left this month",
      "Mingla texts 12 when it's published.",
      "The other 18 get Email and Push. You can text them from your phone on the guest list.",
    ]);
    expect(texts(root)).not.toContain("You can text 12 more this month.");
    expect(onSplit).toHaveBeenCalledTimes(1);
    expect(splitChannelsForTextLimit(["sms"])).toEqual(["sms", "email", "push"]);
    expect(splitChannelsForTextLimit(["sms", "push"])).toEqual(["sms", "push", "email"]);
    expect(splitChannelsForTextLimit(["sms", "email", "push"])).toBeNull();
    const fits = jest.fn();
    root = render(<InviteTextAllowanceLine brandId="b1" channels={["sms"]} smsReachable={5} onSplitNeeded={fits} />);
    expect(texts(root)).toEqual(["12 texts left this month"]);
    expect(fits).not.toHaveBeenCalled();
    mockAllowance.mockReturnValue({ data: undefined });
    root = render(<InviteTextAllowanceLine brandId="b1" channels={["sms"]} smsReachable={5} />);
    expect(texts(root)).toEqual([]);
  });
});

describe("empty-Book tile (#4764)", () => {
  it("variant rules", () => {
    const base = { hidden: false, hydrated: true, phoneContacts: true };
    expect(emptyBookTileVariant({ ...base, surface: "home", bookCount: 0 })).toBe("phone");
    expect(emptyBookTileVariant({ ...base, surface: "home", bookCount: 3 })).toBeNull();
    expect(emptyBookTileVariant({ ...base, surface: "home", bookCount: null })).toBeNull();
    expect(emptyBookTileVariant({ ...base, surface: "home", bookCount: 0, hidden: true })).toBeNull();
    expect(emptyBookTileVariant({ ...base, surface: "home", bookCount: 0, hydrated: false })).toBeNull();
    expect(emptyBookTileVariant({ ...base, surface: "home", bookCount: 0, phoneContacts: false })).toBeNull();
    expect(emptyBookTileVariant({ ...base, surface: "people", bookCount: 0, phoneContacts: false })).toBe("file");
  });
  it("close hides it for this account and says where import lives", () => {
    mockAvailable.mockReturnValue(true);
    act(() => { useHomeSetupPromptStore.setState({ hasHydrated: true, contactsTileHidden: {} }); });
    const onAdd = jest.fn();
    const root = render(<EmptyBookContactsTile surface="home" userId="u1" bookCount={0} onAddFromContacts={onAdd} />);
    expect(texts(root)).toEqual(expect.arrayContaining(["Bring in your phone contacts", "Invite people you already know to your events."]));
    const close = root.findAll((n) => n.props.testID === "empty-book-tile-close" && typeof n.props.onPress === "function")[0];
    expect((close.props.style as { width: number })).toBeDefined();
    act(() => { (close.props.onPress as () => void)(); });
    expect(useHomeSetupPromptStore.getState().contactsTileHidden).toEqual({ u1: true });
    expect(useToastStore.getState().toasts.some((t) => t.message === TILE_HIDDEN_TOAST)).toBe(true);
    const after = render(<EmptyBookContactsTile surface="home" userId="u1" bookCount={0} onAddFromContacts={onAdd} />);
    expect(texts(after)).toEqual([]);
  });
});

describe("invitee row actions (#4764)", () => {
  const row = (over: Partial<GuestRosterRow>): GuestRosterRow => ({
    rosterKey: "person:p1", personId: "p1", displayName: "Ada", avatarUrl: null, contactLabel: "+15550102000",
    primaryStatus: "invite_failed", invitationStatus: "failed", invitationLabel: null, attempts: [],
    party: { size: 1, activeTickets: 0, refundedTickets: 0, transferredTickets: 0, checkedIn: 0 },
    rsvpId: null, rsvpStatus: null, rsvpApprovalStatus: null, orderIds: [], latestActivityAt: "2026-12-01T00:00:00Z",
    checkedIn: false, canRemind: false, canRetry: true, canApprove: false, canDeny: false, isExportable: true, ...over,
  });
  const labels = (root: Node) => root.findAll((n) => n.type === "button").map((n) => n.props.label);
  it("phone row: Resend by text, Send by email, Text from my phone, Remove, Cancel", () => {
    const onResend = jest.fn();
    const root = render(<InviteeActions row={row({})} disabled={false} pending={false} onResend={onResend}
      onRemove={jest.fn()} onTextFromMyPhone={jest.fn()} onCancel={jest.fn()} />);
    expect(labels(root)).toEqual(["Resend by text", "Send by email", "Cancel", "Remove from guest list"]);
    expect(texts(root)).toContain("Text from my phone");
    act(() => { (root.findAll((n) => n.props.label === "Resend by text")[0].props.onPress as () => void)(); });
    expect(onResend).toHaveBeenCalledWith("retry_delivery", ["sms"]);
  });
  it("opt-out: no Text from my phone", () => {
    const root = render(<InviteeActions row={row({ attempts: [{ channel: "sms", status: "suppressed", providerAccepted: false, retryable: false, reason: "opted_out", occurredAt: null }] })}
      disabled={false} pending={false} onResend={jest.fn()} onRemove={jest.fn()} onTextFromMyPhone={jest.fn()} onCancel={jest.fn()} />);
    expect(texts(root)).not.toContain("Text from my phone");
  });
  it("email row, not responded: Resend sends a reminder", () => {
    const onResend = jest.fn();
    const root = render(<InviteeActions row={row({ contactLabel: "ada@example.com", primaryStatus: "not_responded", canRemind: true, canRetry: false })}
      disabled={false} pending={false} onResend={onResend} onRemove={jest.fn()} onCancel={jest.fn()} />);
    expect(labels(root)).toEqual(["Resend", "Cancel", "Remove from guest list"]);
    act(() => { (root.findAll((n) => n.props.label === "Resend")[0].props.onPress as () => void)(); });
    expect(onResend).toHaveBeenCalledWith("reminder");
  });
});
