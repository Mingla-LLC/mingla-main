/* eslint-disable import/first */
// issue #3281 — the server guest roster keeps what the legacy guests screen
// shows, so it can be on for every host. Renders the REAL GuestRosterExperience
// with its data hooks mocked at the module boundary and pins:
//   P-1  the kind's title ("Travelers"), not "Guests"
//   P-2  a door sale's payment pill ("CASH") and "X OF Y CHECKED IN"
//   P-3  the day row on a multi-day event: counts from the server, and a tap
//        sends that day to the roster query
//   P-4  the phone-only re-add banner, and Re-add calls back
//   P-5  the empty roster offers "Share trip link"
//   P-6  Load more goes through the hook's stale-cursor-safe loadMore
//   P-7  Export sends the selected day
// FAILS ON REVERT: remove any of those props/branches from
// GuestRosterExperience and the matching test fails.

import React from "react";

import { beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface TestInstance {
  type: unknown;
  props: Record<string, unknown>;
  children: Array<TestInstance | string>;
  findAll: (predicate: (node: TestInstance) => boolean) => TestInstance[];
}
interface Renderer {
  root: TestInstance;
  unmount: () => void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

const EVENT_ID = "11111111-1111-4111-8111-111111111111";
const DAY_1 = "22222222-2222-4222-8222-222222222221";
const DAY_2 = "22222222-2222-4222-8222-222222222222";

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

type RosterInput = { dayId?: string | null; filter: string };
const mockRosterCalls: RosterInput[] = [];
const mockLoadMore = jest.fn(() => Promise.resolve());
let mockRows: unknown[] = [];
let mockHasNextPage = false;
jest.mock("../../../hooks/useGuestRosterList", () => ({
  useGuestRoster: (input: RosterInput) => {
    mockRosterCalls.push(input);
    return {
      data: {
        rows: mockRows,
        summary: {
          all: mockRows.length, notResponded: 0, confirmed: mockRows.length, needsAttention: 0,
          invited: 0, notSent: 0, sending: 0, inviteFailed: 0, watermark: 1,
          days: { [DAY_1]: 3, [DAY_2]: 1 }, generatedAt: "2026-12-10T20:00:00Z",
        },
        nextCursor: null, staleAfter: "2026-12-10T20:00:30Z", canBulkActions: false, canExport: true,
      },
      isLoading: false, isError: false, isFetching: false, isRefetching: false, isRefetchError: false,
      isFetchNextPageError: false, isFetchingNextPage: false, hasNextPage: mockHasNextPage,
      isStaleTruth: false, isOffline: false, refreshFromFirstPage: jest.fn(), loadMore: mockLoadMore,
      fetchNextPage: jest.fn(),
    };
  },
}));
jest.mock("../../../hooks/useOfferingAccountInvites", () => ({
  useOfferingAccountInvites: () => ({ data: undefined }),
}));
jest.mock("../../../hooks/useEventFreeTickets", () => ({
  useEventFreeTickets: () => ({ data: undefined }),
  useEventGuestCapacity: () => ({ data: undefined }),
}));
jest.mock("../../../hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ isWideDesktop: false }),
}));
jest.mock("../../../services/guestRosterService", () => ({
  createGuestRosterRequestId: jest.fn(), executeGuestRosterAction: jest.fn(),
  previewGuestRosterAction: jest.fn(), setGuestRosterRsvpApproval: jest.fn(),
}));
jest.mock("../../../services/supabase", () => ({ supabase: {} }));

const probe = (name: string) => (props: Record<string, unknown>) =>
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("react").createElement(name, props, props.children as React.ReactNode);
jest.mock("../AccountInviteSummaryCard", () => ({ AccountInviteSummaryCard: (): null => null }));
jest.mock("../../forms/formsOwner", () => ({
  GuestAnswersChip: (): null => null, GuestAnswersPanel: (): null => null, GuestFormRequestRow: (): null => null,
}));
jest.mock("../../ui/EmptyState", () => ({ EmptyState: probe("EmptyStateProbe") }));
jest.mock("../../ui/IconChrome", () => ({ IconChrome: probe("IconChromeProbe") }));
jest.mock("../../ui/Input", () => ({ Input: probe("InputProbe") }));
jest.mock("../../ui/Pill", () => ({ Pill: probe("PillProbe") }));
jest.mock("../../ui/Button", () => ({ Button: probe("ButtonProbe") }));
// #4931: the header is the shared ScreenHeader; the probe shows its title/subtitle and keeps its props.
jest.mock("../../ui/ScreenHeader", () => ({
  ScreenHeader: (props: { title: string; subtitle?: string }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ScreenHeaderProbe", props, props.title, props.subtitle ?? ""),
}));
jest.mock("../../ui/Sheet", () => ({
  Sheet: (props: { visible: boolean; children: React.ReactNode }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    props.visible ? require("react").createElement("SheetProbe", null, props.children) : null,
}));

import { GuestRosterExperience } from "../GuestRosterExperience";
import type { PublicEventOccurrence } from "../../../services/publicEventOccurrencesService";

const doorRow = {
  rosterKey: "order:door-1", personId: null, displayName: "Walk-up", avatarUrl: null, contactLabel: null,
  primaryStatus: "bought_ticket", invitationStatus: "none", invitationLabel: null, attempts: [],
  party: { size: 1, activeTickets: 1, refundedTickets: 0, transferredTickets: 0, checkedIn: 1 },
  rsvpId: null, rsvpStatus: null, rsvpApprovalStatus: null, orderIds: ["door-1"], bookedStarts: [],
  latestActivityAt: "2026-12-10T19:00:00Z", checkedIn: true, canRemind: false, canRetry: false,
  canApprove: false, canDeny: false, isExportable: false, paymentMethods: ["cash"], eventDateIds: [],
};
const partyRow = {
  ...doorRow, rosterKey: "person:p-1", personId: "p-1", displayName: "Ada Guest", paymentMethods: [],
  party: { size: 2, activeTickets: 2, refundedTickets: 0, transferredTickets: 0, checkedIn: 1 },
  orderIds: ["o-1"], eventDateIds: [DAY_1],
};
const occurrences: PublicEventOccurrence[] = [
  { id: DAY_1, startAt: "2026-12-12T18:00:00Z", endAt: "2026-12-12T23:00:00Z", timezone: "UTC", isMaster: true, ticketsRemaining: null },
  { id: DAY_2, startAt: "2026-12-13T18:00:00Z", endAt: "2026-12-13T23:00:00Z", timezone: "UTC", isMaster: false, ticketsRemaining: null },
];
const dayLabels = new Map([[DAY_1, "Sat 12 Dec"], [DAY_2, "Sun 13 Dec"]]);

const text = (node: TestInstance): string =>
  node.children.map((c) => (typeof c === "string" ? c : text(c))).join(" ");

const mount = async (el: React.ReactElement): Promise<Renderer> => {
  let r!: Renderer;
  await act(async () => { r = TestRenderer.create(el); });
  return r;
};

const baseProps = {
  eventId: EVENT_ID,
  onBack: jest.fn(),
  onOpenOrder: jest.fn(),
  onExport: jest.fn(),
  headcount: { title: "Travelers", plural: "travelers", singular: "traveler" },
};

beforeEach(() => {
  mockRows = [doorRow, partyRow];
  mockHasNextPage = false;
  mockRosterCalls.length = 0;
  mockLoadMore.mockClear();
});

describe("issue #3281 — server roster keeps the legacy screen", () => {
  test("P-1 the title is the offering's headcount word", async () => {
    const r = await mount(<GuestRosterExperience {...baseProps} />);
    const all = text(r.root);
    expect(all).toContain("Travelers");
    expect(all).not.toMatch(/(^|\s)Guests(\s|$)/);
    const [header] = r.root.findAll((n) => n.type === "ScreenHeaderProbe");
    expect(header.props.subtitle).toBe("2 travelers");
  });

  test("P-2 payment and check-in pills (#4931: they live in the guest sheet, not the row)", async () => {
    const r = await mount(<GuestRosterExperience {...baseProps} />);
    expect(r.root.findAll((n) => n.type === "PillProbe")).toHaveLength(0);
    const openRow = async (name: string): Promise<void> => {
      const [row] = r.root.findAll((n) => typeof n.props.accessibilityLabel === "string" && (n.props.accessibilityLabel as string).startsWith(name) && typeof n.props.onPress === "function");
      await act(async () => { (row.props.onPress as () => void)(); });
    };
    await openRow("Walk-up");
    let pills = r.root.findAll((n) => n.type === "PillProbe").map((n) => text(n));
    expect(pills).toContain("Cash");
    expect(pills).toContain("Checked in");
    await openRow("Ada Guest");
    pills = r.root.findAll((n) => n.type === "PillProbe").map((n) => text(n));
    expect(pills).toContain("1 of 2 checked in");
  });

  test("P-3 the day row shows server counts and a tap filters the roster by day", async () => {
    const onSelectDay = jest.fn();
    const r = await mount(
      <GuestRosterExperience {...baseProps} occurrences={occurrences} dayLabels={dayLabels} dayFilter={null} onSelectDay={onSelectDay} />,
    );
    const day1 = r.root.findAll((n) => n.props.testID === `issue-2160-day-chip-${DAY_1}` && typeof n.props.onPress === "function");
    expect(day1.length).toBeGreaterThan(0);
    expect(text(day1[0])).toMatch(/Sat 12 Dec\s+·\s+3/);
    await act(async () => { (day1[0].props.onPress as () => void)(); });
    expect(onSelectDay).toHaveBeenCalledWith(DAY_1);
    expect(mockRosterCalls.at(-1)?.dayId ?? null).toBeNull();
    r.unmount();
    const filtered = await mount(
      <GuestRosterExperience {...baseProps} occurrences={occurrences} dayLabels={dayLabels} dayFilter={DAY_2} onSelectDay={onSelectDay} />,
    );
    expect(mockRosterCalls.at(-1)?.dayId).toBe(DAY_2);
    filtered.unmount();
  });

  test("P-4 the phone-only re-add banner", async () => {
    const onReAdd = jest.fn();
    const r = await mount(<GuestRosterExperience {...baseProps} legacyReAdd={{ count: 2, onReAdd }} />);
    expect(text(r.root)).toContain(
      "2 guests you added before this update are saved only on this phone and have no ticket. Re-add them to send real tickets.",
    );
    const [readd] = r.root.findAll((n) => n.type === "ButtonProbe" && n.props.label === "Re-add");
    await act(async () => { (readd.props.onPress as () => void)(); });
    expect(onReAdd).toHaveBeenCalledTimes(1);
  });

  test("P-5 the empty roster offers the share link", async () => {
    mockRows = [];
    const onShare = jest.fn();
    const r = await mount(<GuestRosterExperience {...baseProps} emptyShare={{ label: "Share trip link", onPress: onShare }} />);
    const [empty] = r.root.findAll((n) => n.type === "EmptyStateProbe");
    expect(empty.props.title).toBe("No travelers yet");
    const cta = empty.props.cta as { label: string; onPress: () => void };
    expect(cta.label).toBe("Share trip link");
    cta.onPress();
    expect(onShare).toHaveBeenCalledTimes(1);
  });

  test("P-7 Export follows the day chip the host is on (tester P2-1)", async () => {
    const onExport = jest.fn();
    const r = await mount(
      <GuestRosterExperience {...baseProps} onExport={onExport} occurrences={occurrences} dayLabels={dayLabels} dayFilter={DAY_2} onSelectDay={jest.fn()} />,
    );
    const [header] = r.root.findAll((n) => n.type === "ScreenHeaderProbe");
    const exportItem = (header.props.menu as Array<{ key: string; onPress: () => void }>).find((item) => item.key === "export");
    expect(exportItem).toBeDefined();
    await act(async () => { exportItem?.onPress(); });
    expect(onExport).toHaveBeenCalledWith(expect.objectContaining({ filter: "all", dayId: DAY_2 }));
  });

  test("P-6 Load more goes through the stale-cursor-safe loadMore", async () => {
    mockHasNextPage = true;
    const r = await mount(<GuestRosterExperience {...baseProps} />);
    const [more] = r.root.findAll((n) => n.type === "ButtonProbe" && n.props.label === "Load more guests");
    await act(async () => { (more.props.onPress as () => void)(); });
    expect(mockLoadMore).toHaveBeenCalledTimes(1);
  });
});
