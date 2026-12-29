/**
 * #4931 — in the guest list, the "Ask guests to answer" row sits above the list. Its form name is no
 * longer cut to one line, so in large text a long name filled the phone and left no room for the
 * guests. Mounts the real screen and lays it out with Yoga on an iPhone SE (375 x 667).
 * FAILS ON REVERT: keep the row above the list in large text.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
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
  GuestAnswersChip: (): null => null, GuestAnswersPanel: (): null => null,
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  GuestFormRequestRow: (require("../../forms/GuestFormRequestRow") as { GuestFormRequestRow: unknown }).GuestFormRequestRow,
}));
jest.mock("../../../hooks/useBrandForms", () => ({
  useRosterAnswers: () => ({
    data: {
      formName: "Dietary needs, access needs and who you would like to sit with at the long table", // the 80 letters a form name may have
      truncated: false, notAnswered: new Map([["a", 1], ["b", 1]]), page: { total: 3, form: { id: "f1", status: "live" } },
    },
  }),
}));
jest.mock("../../forms/FormRequestSheet", () => ({ FormRequestSheet: (): null => null }));
jest.mock("../../forms/useFormsToast", () => ({ useFormsToast: () => ({ show: jest.fn(), toast: null }) }));
jest.mock("../../ui/Icon", () => ({ Icon: probe("IconProbe") }));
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

interface Spec { id?: string; style?: Record<string, unknown>; children?: Spec[]; text?: string; fontSize?: number; lineHeight?: number; width?: number; height?: number }
const SCROLLER = { flexGrow: 1, flexShrink: 1, overflow: "scroll" }; // what React Native gives every scroller
const wordsOf = (node: TestInstance | string): string => (typeof node === "string" ? node : node.children.map(wordsOf).join(""));
const specOf = (node: TestInstance, scale: number): Spec[] => {
  const below = (): Spec[] => node.children.flatMap((child) => (typeof child === "string" ? [] : specOf(child, scale)));
  if (typeof node.type !== "string") return below();
  const raw = node.props.style;
  const style = (StyleSheet.flatten((typeof raw === "function" ? raw({ pressed: false }) : raw) as object) ?? {}) as Record<string, any>;
  const id = node.props.testID as string | undefined;
  switch (node.type) {
    case "Text": return [{ id, style, text: wordsOf(node), fontSize: (style.fontSize ?? 14) * scale, lineHeight: (style.lineHeight ?? (style.fontSize ?? 14) * 1.2) * scale }];
    case "ScreenHeaderProbe": return [{ width: 375, height: 24 + 36 * scale }];
    case "ButtonProbe": return [{ width: 24 + 27 * Math.min(scale, 2), height: 36 }];
    case "IconProbe": return [{ width: 18, height: 18 }];
    case "ScrollView":
      if (node.props.horizontal) return [{ width: 300, height: 44 }];
      return [{ id: "guest-list", style: { ...SCROLLER, ...style }, children: [{ style: StyleSheet.flatten(node.props.contentContainerStyle as object) as Record<string, unknown>, children: below() }] }];
    default: return [{ id, style, children: below() }];
  }
};

describe("#4931: the guest list on an iPhone SE with a long form name", () => {
  beforeEach(() => { mockRows = [baseRow]; });
  test.each([1, 1.353, 1.786, 2.143, 2.643, 3.143, 3.571])("text size x%f: the guests keep most of the screen", async (scale) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    jest.spyOn(require("react-native") as { useWindowDimensions: () => object }, "useWindowDimensions")
      .mockReturnValue({ width: 375, height: 667, scale: 2, fontScale: scale });
    let screen!: Renderer;
    await act(async () => { screen = TestRenderer.create(<GuestRosterExperience eventId={EVENT_ID} onBack={jest.fn()} onOpenOrder={jest.fn()} onExport={jest.fn()} />); });
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    const out = execFileSync(process.execPath, [join(__dirname, "../../rsvp/__tests__/yogaRowLayout.mjs")], {
      input: JSON.stringify({ width: 375, height: 667, node: { style: { flex: 1 }, children: specOf(screen.root, scale) } }),
    });
    await act(async () => screen.unmount());
    const at = JSON.parse(out.toString()) as Record<string, { top: number; height: number }>;
    expect(at["guest-form-request-row"].height).toBeGreaterThan(0);
    expect(at["guest-list"].height).toBeGreaterThan(330);
    expect(at["guest-list"].top + at["guest-list"].height).toBeLessThanOrEqual(667);
  });
});
