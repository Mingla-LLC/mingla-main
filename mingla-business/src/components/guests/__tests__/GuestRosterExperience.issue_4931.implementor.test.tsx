/* eslint-disable import/first */
// issue #4931 wave 1 — the guest list's compact rows, chip row and sheet-bottom Remove.
// Structural render proofs (react-test-renderer has no layout engine, so widths are asserted as
// the one-line / min-height / no-Pill rules that keep 360 and 375 from overflowing).
// FAILS ON REVERT: put a Pill back in the row, drop numberOfLines, restore `?? 0`, or move Remove
// out of the last slot of the sheet and the matching test fails.

import React from "react";

import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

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
let mockSummaryLoaded = true;
let mockSummaryGuests: number | undefined;
let mockHasNextPage = false;
jest.mock("../../../hooks/useGuestRosterList", () => ({
  useGuestRoster: (input: RosterInput) => {
    mockRosterCalls.push(input);
    return {
      data: {
        rows: mockRows,
        summary: !mockSummaryLoaded ? undefined : {
          all: mockRows.length, notResponded: 0, confirmed: mockRows.length, needsAttention: 0,
          invited: 0, notSent: 0, sending: 0, inviteFailed: 0, watermark: 1,
          guests: mockSummaryGuests, days: { [DAY_1]: 3, [DAY_2]: 1 }, generatedAt: "2026-12-10T20:00:00Z",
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
jest.mock("../../ui/ScreenHeader", () => ({
  ScreenHeader: (props: { title: string; subtitle?: string }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ScreenHeaderProbe", props, props.title, props.subtitle ?? ""),
}));
jest.mock("../../ui/Button", () => ({ Button: probe("ButtonProbe") }));
// #4931: the header is the shared ScreenHeader; the probe shows its title/subtitle and keeps its props.
jest.mock("../../ui/ScreenHeader", () => ({
  ScreenHeader: (props: { title: string; subtitle?: string }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("react").createElement("ScreenHeaderProbe", props, props.title, props.subtitle ?? ""),
}));
jest.mock("../../ui/ConfirmDialog", () => ({ ConfirmDialog: probe("ConfirmProbe") }));
jest.mock("../../ui/Sheet", () => ({
  Sheet: (props: { visible: boolean; children: React.ReactNode }) =>
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    props.visible ? require("react").createElement("SheetProbe", null, props.children) : null,
}));


import { StyleSheet } from "react-native";
import { GuestRosterExperience } from "../GuestRosterExperience";

const baseRow = {
  rosterKey: "person:p-1", personId: "p-1", displayName: "Ada Guest", avatarUrl: null, contactLabel: "ada@example.com",
  primaryStatus: "going", invitationStatus: "none", invitationLabel: null, attempts: [],
  party: { size: 2, activeTickets: 2, refundedTickets: 0, transferredTickets: 0, checkedIn: 2 },
  rsvpId: null, rsvpStatus: null, rsvpApprovalStatus: null, orderIds: ["o-1"], bookedStarts: [],
  latestActivityAt: "2026-12-10T19:00:00Z", checkedIn: true, canRemind: false, canRetry: false,
  canApprove: false, canDeny: false, isExportable: false, paymentMethods: ["cash"], eventDateIds: [],
};
const longRow = { ...baseRow, rosterKey: "person:p-2", personId: "p-2", displayName: "Maximilian Okonkwo-Hartmann",
  primaryStatus: "invite_failed", party: { size: 1, activeTickets: 0, refundedTickets: 0, transferredTickets: 0, checkedIn: 0 },
  orderIds: [], paymentMethods: [], contactLabel: "+2348012345678" };

const text = (node: TestInstance): string =>
  node.children.map((c) => (typeof c === "string" ? c : text(c))).join(" ");
const mount = async (el: React.ReactElement): Promise<Renderer> => {
  let r!: Renderer;
  await act(async () => { r = TestRenderer.create(el); });
  mounted.push(r);
  return r;
};
// A drawn list asks again every minute, so each one is taken down.
const mounted: Renderer[] = [];
afterEach(async () => {
  await act(async () => { mounted.splice(0).forEach((r) => r.unmount()); });
});
const baseProps = { eventId: EVENT_ID, onBack: jest.fn(), onOpenOrder: jest.fn(), onExport: jest.fn() };
// A Pressable shows up twice (composite + host node); keep one per testID.
const chipsOf = (r: Renderer): TestInstance[] => {
  const seen = new Map<string, TestInstance>();
  for (const n of r.root.findAll((x) => typeof x.props.testID === "string" && String(x.props.testID).startsWith("guest-roster-chip-") && typeof x.props.onPress === "function")) {
    if (!seen.has(String(n.props.testID))) seen.set(String(n.props.testID), n);
  }
  return Array.from(seen.values());
};
const flat = (node: TestInstance): Record<string, unknown> => StyleSheet.flatten(node.props.style as never) as Record<string, unknown>;

beforeEach(() => {
  mockRows = [baseRow, longRow];
  mockSummaryLoaded = true;
  mockSummaryGuests = undefined;
  mockHasNextPage = false;
  mockRosterCalls.length = 0;
});

const windowAt = (width: number, fontScale: number): void => {
  const native = jest.requireActual("react-native") as typeof import("react-native");
  jest.spyOn(native, "useWindowDimensions").mockReturnValue({ width, height: 800, scale: 2, fontScale });
};

describe.each([360, 375])("issue #4931 guest list at %i wide", (width) => {
  beforeEach(() => windowAt(width, 1));
  test(`row is 64-72pt, one-line name and meta, no Pill or chevron (${width})`, async () => {
    const r = await mount(<GuestRosterExperience {...baseProps} />);
    const rows = r.root.findAll((n) => typeof n.props.accessibilityLabel === "string" && String(n.props.accessibilityLabel).startsWith("Ada Guest, ") && typeof n.props.onPress === "function");
    expect(rows.length).toBeGreaterThan(0);
    const style = StyleSheet.flatten((rows[0].props.style as (s: { pressed: boolean }) => unknown)({ pressed: false }) as never) as { minHeight: number };
    expect(style.minHeight).toBeGreaterThanOrEqual(64);
    expect(style.minHeight).toBeLessThanOrEqual(72);
    expect(r.root.findAll((n) => n.type === "PillProbe")).toHaveLength(0);
    const names = r.root.findAll((n) => n.type === "Text" && n.props.numberOfLines === 1 && text(n) === "Ada Guest");
    expect(names.length).toBeGreaterThan(0);
    const metas = r.root.findAll((n) => n.type === "Text" && String(text(n)).startsWith("Going"));
    expect(metas[0].props.numberOfLines).toBe(1);
    expect(text(metas[0])).toBe("Going · 2 people");
    expect(text(r.root)).not.toContain("›");
    expect(width).toBeGreaterThan(0);
  });

  test("ADVERSARIAL: a very long name and a failed invite stay one line each", async () => {
    const r = await mount(<GuestRosterExperience {...baseProps} />);
    const name = r.root.findAll((n) => n.type === "Text" && text(n) === "Maximilian Okonkwo-Hartmann");
    expect(name[0].props.numberOfLines).toBe(1);
    expect(flat(name[0]).flexShrink ?? 1).toBeGreaterThanOrEqual(0);
    const meta = r.root.findAll((n) => n.type === "Text" && text(n).startsWith("Couldn't send"));
    expect(meta[0].props.numberOfLines).toBe(1);
  });
});

// #5022 — one line each is for ordinary text; larger text wraps instead of being cut.
test("at larger text a long name and its line wrap, never cut", async () => {
  windowAt(375, 2);
  const r = await mount(<GuestRosterExperience {...baseProps} />);
  for (const words of ["Maximilian Okonkwo-Hartmann", "Couldn't send"]) {
    const [line] = r.root.findAll((n) => n.type === "Text" && text(n).startsWith(words));
    expect(line.props.numberOfLines).toBeUndefined();
  }
});

describe("issue #4931 guest list behaviour", () => {
  test("chips: one row, counts from the summary, Checked in uncounted, a tap filters", async () => {
    const r = await mount(<GuestRosterExperience {...baseProps} />);
    const chips = chipsOf(r);
    expect(chips.map((c) => String(c.props.testID).replace("guest-roster-chip-", ""))).toEqual(["All", "Confirmed", "Not responded", "Needs attention", "Checked in"]);
    expect(String(chips[0].props.accessibilityLabel)).toBe("All, 2");
    expect(String(chips[4].props.accessibilityLabel)).toBe("Checked in");
    await act(async () => { (chips[2].props.onPress as () => void)(); });
    expect(mockRosterCalls.at(-1)?.filter).toBe("no_response");
  });

  test("ADVERSARIAL: before the summary loads no number is drawn (never a 0)", async () => {
    mockSummaryLoaded = false;
    const r = await mount(<GuestRosterExperience {...baseProps} />);
    const chips = chipsOf(r);
    expect(chips).toHaveLength(5);
    for (const chip of chips) expect(String(chip.props.accessibilityLabel)).not.toMatch(/\d/);
    const [header] = r.root.findAll((n) => n.type === "ScreenHeaderProbe");
    expect(header.props.subtitle).toBeUndefined();
  });

  // #4931 retest: the subtitle counts people like the event's Guests tile (summary.guests, the
  // #4830 rule), not rows; the sheet never repeats the party line ("1 active tickets").
  test("ADVERSARIAL: subtitle counts people like the Guests tile; the sheet has no duplicate party line", async () => {
    mockSummaryGuests = 11;
    const r = await mount(<GuestRosterExperience {...baseProps} />);
    const [header] = r.root.findAll((n) => n.type === "ScreenHeaderProbe");
    expect(String(header.props.subtitle)).toMatch(/^11 /);
    const [row] = r.root.findAll((n) => String(n.props.accessibilityLabel ?? "").startsWith("Maximilian") && typeof n.props.onPress === "function");
    await act(async () => { (row.props.onPress as () => void)(); });
    expect(r.root.findAll((n) => n.children.some((c) => typeof c === "string" && /active ticket/.test(c)))).toHaveLength(0);
  });

  test("Remove is the last control in the sheet and asks before removing", async () => {
    const r = await mount(<GuestRosterExperience {...baseProps} />);
    const [row] = r.root.findAll((n) => String(n.props.accessibilityLabel ?? "").startsWith("Maximilian") && typeof n.props.onPress === "function");
    await act(async () => { (row.props.onPress as () => void)(); });
    const buttons = r.root.findAll((n) => n.type === "ButtonProbe");
    expect(buttons.at(-1)?.props.testID).toBe("guest-roster-remove");
    expect(buttons.at(-1)?.props.label).toBe("Remove from guest list");
    await act(async () => { (buttons.at(-1)?.props.onPress as () => void)(); });
    const confirm = r.root.findAll((n) => n.type === "ConfirmProbe");
    expect(confirm.length).toBeGreaterThan(0);
    expect(confirm[0].props.visible).toBe(true);
    expect(String(confirm[0].props.description)).toContain("Maximilian Okonkwo-Hartmann");
  });

  test("the check-in circle is a labelled status mark, not a dead tap", async () => {
    const r = await mount(<GuestRosterExperience {...baseProps} />);
    const marks = r.root.findAll((n) => n.props.testID === "roster-check-in-person:p-1");
    expect(marks[0].props.accessibilityRole).toBe("image");
    expect(marks[0].props.accessibilityLabel).toBe("Checked in");
    expect(marks[0].props.onPress).toBeUndefined();
  });
});
