/**
 * #873 rendered contract: the shared Business iOS/Android/web component shows
 * person-first status truth and never upgrades provider acceptance to delivery.
 * Append-only new test; fails if the approved labels/detail are removed.
 */
import React from "react";
interface TestInstance {
  type: unknown;
  children: Array<string | TestInstance>;
  props: Record<string, unknown> & { onPress?: () => void };
  findAll(predicate: (node: TestInstance) => boolean): TestInstance[];
  findByProps(props: Record<string, unknown>): TestInstance;
}
interface TestTree { root: TestInstance; unmount: () => void; update: (element: React.ReactElement) => void }
const testRenderer = require("react-test-renderer") as {
  create: (element: React.ReactElement) => TestTree;
  act: (callback: () => void | Promise<void>) => void | Promise<void>;
};
const { act } = testRenderer;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// #4514: the roster's answers chip, panel and "Ask guests" row load from the
// forms lazy owner (expo-router, auth); stubbed like the other children so
// this proof stays on the roster. The forms suites cover those parts.
jest.mock("../src/components/forms/formsOwner", () => ({
  GuestAnswersChip: () => null,
  GuestAnswersPanel: () => null,
  GuestFormRequestRow: () => null,
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock("../src/hooks/useResponsiveLayout", () => ({
  useResponsiveLayout: () => ({ isWideDesktop: false }),
}));
// #4830: the roster's free tags and Guests capacity footer read the server
// through useEventFreeTickets (auth context); stubbed with no data so this
// proof stays on the roster. The #4830 suites cover those lines.
jest.mock("../src/hooks/useEventFreeTickets", () => ({
  useEventFreeTickets: () => ({ data: undefined }),
  useEventGuestCapacity: () => ({ data: undefined }),
}));

const mockRoster = {
  rows: [
    {
      rosterKey: "person:casey", personId: "casey", displayName: "Casey Guest", avatarUrl: null,
      contactLabel: "casey@example.test", primaryStatus: "not_responded", invitationStatus: "invited",
      invitationLabel: null,
      attempts: [{ channel: "email", status: "sent", providerAccepted: true, retryable: false, reason: null, occurredAt: "2026-08-11T00:00:00Z" }],
      party: { size: 1, activeTickets: 0, refundedTickets: 0, transferredTickets: 0, checkedIn: 0 },
      rsvpId: null, rsvpStatus: null, rsvpApprovalStatus: null, orderIds: [], latestActivityAt: "2026-08-11T00:00:00Z", checkedIn: false,
      canRemind: true, canRetry: false, canApprove: false, canDeny: false, isExportable: true,
    },
    {
      rosterKey: "person:nia", personId: "nia", displayName: "Nia Buyer", avatarUrl: null,
      contactLabel: null, primaryStatus: "bought_ticket", invitationStatus: "invited", invitationLabel: null,
      attempts: [], party: { size: 2, activeTickets: 2, refundedTickets: 0, transferredTickets: 0, checkedIn: 1 },
      rsvpId: null, rsvpStatus: null, rsvpApprovalStatus: null, orderIds: ["order-1"], latestActivityAt: "2026-08-11T00:00:00Z", checkedIn: true,
      canRemind: false, canRetry: false, canApprove: false, canDeny: false, isExportable: true,
    },
  ],
  summary: { all: 2, notResponded: 1, confirmed: 1, needsAttention: 1, invited: 2, notSent: 0, sending: 0, inviteFailed: 0, watermark: 3, generatedAt: "2026-08-11T00:00:00Z" },
  nextCursor: null, staleAfter: "2026-08-11T00:00:30Z", canBulkActions: true, canExport: true,
};
const mockQuery: Record<string, unknown> = {};
const resetMockQuery = (): void => {
  Object.assign(mockQuery, { data: mockRoster, isLoading: false, isError: false, isFetching: false,
    isRefetching: false, isRefetchError: false, isStaleTruth: false, isOffline: false, refetch: jest.fn() });
  Object.assign(mockQuery, { refreshFromFirstPage: jest.fn(), fetchNextPage: jest.fn(), hasNextPage: false,
    isFetchingNextPage: false, isFetchNextPageError: false });
};
resetMockQuery();

// #3682 — the account-invite card reads an auth-scoped RPC (folds isAuthReady
// from AuthContext, which pulls native Expo modules). The roster is what this
// suite proves; the card is covered by AccountInviteSummaryCard.issue3682.
jest.mock("../src/hooks/useOfferingAccountInvites", () => ({
  useOfferingAccountInvites: () => ({ data: undefined }),
}));
jest.mock("../src/hooks/useGuestRoster", () => ({
  useGuestRoster: () => mockQuery,
}));
jest.mock("../src/services/guestRosterService", () => ({
  createGuestRosterRequestId: () => "87300000-0000-4000-8000-000000000099",
  previewGuestRosterAction: jest.fn(),
  executeGuestRosterAction: jest.fn(),
  setGuestRosterRsvpApproval: jest.fn(),
}));
jest.mock("../src/components/ui/GlassCard", () => {
  const ReactLocal = require("react"); const { View } = require("react-native");
  return { GlassCard: ({ children }: { children?: React.ReactNode }) => ReactLocal.createElement(View, null, children) };
});
jest.mock("../src/components/ui/Pill", () => {
  const ReactLocal = require("react"); const { Text } = require("react-native");
  return { Pill: ({ children }: { children?: React.ReactNode }) => ReactLocal.createElement(Text, null, children) };
});
jest.mock("../src/components/ui/IconChrome", () => {
  const ReactLocal = require("react"); const { Pressable, Text } = require("react-native");
  return { IconChrome: ({ accessibilityLabel, onPress }: { accessibilityLabel: string; onPress: () => void }) => ReactLocal.createElement(Pressable, { accessibilityRole: "button", accessibilityLabel, onPress }, ReactLocal.createElement(Text, null, accessibilityLabel)) };
});
jest.mock("../src/components/ui/Input", () => {
  const ReactLocal = require("react"); const { TextInput } = require("react-native");
  return { Input: ({ value, onChangeText, placeholder }: { value: string; onChangeText: (value: string) => void; placeholder: string }) => ReactLocal.createElement(TextInput, { value, onChangeText, placeholder }) };
});
jest.mock("../src/components/ui/EmptyState", () => {
  const ReactLocal = require("react"); const { Text } = require("react-native");
  return { EmptyState: ({ title }: { title: string }) => ReactLocal.createElement(Text, null, title) };
});
jest.mock("../src/components/ui/Button", () => {
  const ReactLocal = require("react"); const { Pressable, Text } = require("react-native");
  return { Button: ({ label, onPress }: { label: string; onPress: () => void }) => ReactLocal.createElement(Pressable, { onPress }, ReactLocal.createElement(Text, null, label)) };
});
jest.mock("../src/components/ui/Sheet", () => {
  const ReactLocal = require("react"); const { View } = require("react-native");
  return { Sheet: ({ visible, children }: { visible: boolean; children?: React.ReactNode }) => visible ? ReactLocal.createElement(View, null, children) : null };
});

import { GuestRosterExperience } from "../src/components/guests/GuestRosterExperience";

const renderedTrees: TestTree[] = [];

const textOf = (node: TestInstance): string => node.children.map((child: string | TestInstance) =>
  typeof child === "string" ? child : textOf(child)).join("");

const renderRoster = (): TestTree => {
  let tree!: TestTree;
  act(() => {
    tree = testRenderer.create(<GuestRosterExperience eventId="event-873" onBack={jest.fn()} onOpenOrder={jest.fn()} onExport={jest.fn()} />);
  });
  renderedTrees.push(tree);
  return tree;
};

const visibleTexts = (tree: TestTree): string[] =>
  tree.root.findAll((node: TestInstance) => node.type === "Text").map(textOf);

describe("#873 GuestRosterExperience rendered status truth", () => {
  beforeEach(resetMockQuery);
  afterEach(() => {
    act(() => {
      renderedTrees.splice(0).forEach((tree) => tree.unmount());
    });
  });

  test("renders approved summary cards and one row per person", () => {
    const texts = visibleTexts(renderRoster());
    expect(texts).toContain("All guests");
    expect(texts).toContain("Not responded");
    expect(texts).toContain("Confirmed");
    expect(texts).toContain("Needs attention");
    expect(texts).toContain("Casey Guest");
    expect(texts).toContain("Nia Buyer");
    expect(texts).toContain("Bought ticket");
  });

  test("opens person detail and describes acceptance honestly", () => {
    const tree = renderRoster();
    const row = tree.root.findByProps({ accessibilityLabel: "Casey Guest, Not responded, Invited" });
    act(() => row.props.onPress?.());
    const texts = visibleTexts(tree);
    expect(texts).toContain("Sent to provider. This does not claim delivery, display, opening, or reading.");
    expect(texts).not.toContain("Delivered");
    expect(texts).not.toContain("Read");
  });

  test("bulk selection includes only an eligible action kind and reaches preview", () => {
    const tree = renderRoster();
    act(() => tree.root.findByProps({ accessibilityLabel: "Select guests" }).props.onPress?.());
    act(() => tree.root.findByProps({ accessibilityLabel: "Casey Guest, Not responded, Invited" }).props.onPress?.());
    const texts = visibleTexts(tree);
    expect(texts).toContain("1 selected");
    expect(texts).toContain("Preview reminders");
  });

  test("distinguishes loading, genuine empty, and stale cached states", () => {
    Object.assign(mockQuery, { data: undefined, isLoading: true });
    const loading = visibleTexts(renderRoster());
    expect(loading).toContain("Loading guest status…");
    expect(loading).not.toContain("No guests yet");

    Object.assign(mockQuery, { data: { ...mockRoster, rows: [], summary: { ...mockRoster.summary, all: 0 } }, isLoading: false });
    expect(visibleTexts(renderRoster())).toContain("No guests yet");

    Object.assign(mockQuery, { data: mockRoster, isStaleTruth: true });
    const stale = renderRoster();
    expect(visibleTexts(stale)).toContain("Guest list may be out of date");
    expect(stale.root.findAll((node) => node.props.accessibilityLabel === "Export current guest roster")).toHaveLength(0);
  });

  test("rendered stale and load-more recovery discard retained page cursors", () => {
    Object.assign(mockQuery, { isStaleTruth: true });
    const stale = renderRoster();
    act(() => stale.root.findAll((node) => typeof node.props.onPress === "function" && textOf(node) === "Refresh")[0]?.props.onPress?.());
    expect(mockQuery.refreshFromFirstPage).toHaveBeenCalledTimes(1);
    expect(mockQuery.refetch).not.toHaveBeenCalled();

    Object.assign(mockQuery, { isStaleTruth: false, isFetchNextPageError: true });
    const loadFailure = renderRoster();
    act(() => loadFailure.root.findAll((node) => typeof node.props.onPress === "function" && textOf(node) === "Refresh list")[0]?.props.onPress?.());
    expect(mockQuery.refreshFromFirstPage).toHaveBeenCalledTimes(2);
    expect(mockQuery.fetchNextPage).not.toHaveBeenCalled();
  });
});

// [TEST-MOD-APPROVED #3281] the roster shows each guest's booked start (the
// guest-chosen start on an open-hours experience), on the row and in the
// detail sheet, in the event's time zone (UTC when unknown).
describe("#3281 GuestRosterExperience booked start", () => {
  beforeEach(resetMockQuery);
  afterEach(() => {
    act(() => {
      renderedTrees.splice(0).forEach((tree) => tree.unmount());
    });
  });

  const withStarts = (bookedStarts: string[] | undefined): void => {
    const [casey, nia] = mockRoster.rows;
    Object.assign(mockQuery, {
      data: { ...mockRoster, rows: [casey, { ...nia, ...(bookedStarts ? { bookedStarts } : {}) }] },
    });
  };
  const renderIn = (timeZone: string | null): TestTree => {
    let tree!: TestTree;
    act(() => {
      tree = testRenderer.create(
        <GuestRosterExperience eventId="event-873" onBack={jest.fn()} onOpenOrder={jest.fn()} onExport={jest.fn()} timeZone={timeZone} />,
      );
    });
    renderedTrees.push(tree);
    return tree;
  };
  const byTestID = (tree: TestTree, id: string): string[] =>
    tree.root.findAll((n: TestInstance) => n.type === "Text" && n.props.testID === id).map(textOf);

  test("a booked start shows on the row and in the detail sheet, in the event's zone", () => {
    withStarts(["2026-11-14T18:30:00Z"]);
    const tree = renderIn("Africa/Lagos");
    const [line] = byTestID(tree, "guest-roster-booked-start");
    expect(line).toMatch(/^Booked for /);
    // 18:30 UTC is 19:30 in Lagos (either clock, whatever the runner's locale).
    expect(line).toMatch(/(7:30|19:30)/);
    // Screen readers hear it: the row's label carries the booked line.
    const [row] = tree.root.findAll((n: TestInstance) =>
      typeof n.props.accessibilityLabel === "string" &&
      n.props.accessibilityLabel === `Nia Buyer, Bought ticket, Invited, ${line}` &&
      typeof n.props.onPress === "function");
    expect(row).toBeDefined();
    act(() => row.props.onPress?.());
    expect(byTestID(tree, "guest-roster-detail-booked-start")).toEqual([line]);
  });

  test("several orders at different starts list each", () => {
    withStarts(["2026-11-14T18:30:00Z", "2026-11-15T09:00:00Z"]);
    const [line] = byTestID(renderIn("UTC"), "guest-roster-booked-start");
    const parts = line.replace(/^Booked for /, "").split(" · ");
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatch(/14/);
    expect(parts[1]).toMatch(/15/);
  });

  test("an unreadable start among several is left out, never shown wrong", () => {
    withStarts(["not-a-date", "2026-11-15T09:00:00Z"]);
    const [line] = byTestID(renderIn("UTC"), "guest-roster-booked-start");
    expect(line.replace(/^Booked for /, "").split(" · ")).toHaveLength(1);
    expect(line).toMatch(/15/);
  });

  test("no booked start shows no line", () => {
    withStarts(undefined);
    expect(byTestID(renderIn("Africa/Lagos"), "guest-roster-booked-start")).toEqual([]);
  });

  test("an unknown zone shows UTC, never the phone's zone", () => {
    withStarts(["2026-11-14T18:30:00Z"]);
    const [line] = byTestID(renderIn(null), "guest-roster-booked-start");
    expect(line).toMatch(/(6:30|18:30)/);
  });

  test("the guests screen passes the event's zone and asks only for experiences", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require("fs");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require("path");
    const screen = fs.readFileSync(
      path.join(__dirname, "..", "app", "event", "[id]", "guests", "index.tsx"),
      "utf8",
    );
    const roster = screen.slice(screen.indexOf("<GuestRosterExperience"), screen.indexOf("/>", screen.indexOf("<GuestRosterExperience")));
    expect(roster).toContain("timeZone={event?.timezone ?? null}");
    expect(roster).toContain('showBookedStarts={event?.event_type === "experience"}');
  });
});
