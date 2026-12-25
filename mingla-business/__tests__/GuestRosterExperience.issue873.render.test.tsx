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
// #4764: the filter sheet scrolls through SmartScrollView, whose native keyboard library cannot load here.
jest.mock("../src/wrappers/SmartScrollView", () => {
  const RN = jest.requireActual("react-native") as typeof import("react-native");
  return { ScrollView: RN.ScrollView, DONE_BAR_OCCUPIED: 53 };
});
jest.mock("../src/wrappers/useKeyboardHeight", () => ({ useKeyboardHeight: () => 0 }));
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
// [TEST-MOD #3281] item 7: the hook's input is recorded so the sort sent to the
// server can be checked; what it returns is unchanged.
const mockRosterInputs: Array<Record<string, unknown>> = [];
// [TEST-MOD #3281] the component reads the list hook from useGuestRosterList.
jest.mock("../src/hooks/useGuestRosterList", () => ({
  useGuestRoster: (input: Record<string, unknown>) => {
    mockRosterInputs.push(input);
    return mockQuery;
  },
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
type MockItem = { label: string; onPress: () => void; testID?: string };
// #4931: the roster's header is the shared ScreenHeader (TopBar + a "..." Sheet),
// which loads expo-router and react-native-gesture-handler. Its own chrome is not
// under test here: the stub keeps the title, the icon actions and every "..." item
// pressable by label, so the roster's actions are still driven through the header.
jest.mock("../src/components/ui/ScreenHeader", () => {
  const ReactLocal = require("react"); const { Pressable, Text, View } = require("react-native");
  return {
    ScreenHeader: ({ title, subtitle, actions = [], menu = [], testID }: { title: string; subtitle?: string; actions?: readonly MockItem[]; menu?: readonly MockItem[]; testID?: string }) =>
      ReactLocal.createElement(View, { testID },
        ReactLocal.createElement(Text, null, title),
        subtitle !== undefined ? ReactLocal.createElement(Text, null, subtitle) : null,
        ...[...actions, ...menu].map((item: MockItem) => ReactLocal.createElement(Pressable, { key: item.label, accessibilityLabel: item.label, onPress: item.onPress, testID: item.testID }, ReactLocal.createElement(Text, null, item.label)))),
  };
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
    // #4931 D2: the summary is one chip row; its first chip reads "All".
    expect(texts).toContain("All");
    expect(texts).toContain("Not responded");
    expect(texts).toContain("Confirmed");
    expect(texts).toContain("Needs attention");
    expect(texts).toContain("Casey Guest");
    expect(texts).toContain("Nia Buyer");
    // #4931 compact row: the status leads the one meta line ("Bought ticket · 2 people").
    expect(texts.some((text) => text.split(" · ")[0] === "Bought ticket")).toBe(true);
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
    // #4931: export is a "..." item named "Export guest list"; stale truth still hides it.
    expect(stale.root.findAll((node) => node.props.accessibilityLabel === "Export guest list")).toHaveLength(0);
    Object.assign(mockQuery, { isStaleTruth: false });
    expect(renderRoster().root.findAll((node) => node.props.accessibilityLabel === "Export guest list").length).toBeGreaterThan(0);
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
  // #4931 compact row: the booked line sits inside the one meta line
  // ("<status> · Booked for … · <party>"); read the booked part back out of it.
  const bookedRowLine = (tree: TestTree): string[] =>
    byTestID(tree, "guest-roster-booked-start").map((meta) => {
      const at = meta.indexOf(" · Booked for ");
      expect(at).toBeGreaterThan(0);
      return meta.slice(at + 3).replace(/ · (\d+ people|1 person)$/, "");
    });

  test("a booked start shows on the row and in the detail sheet, in the event's zone", () => {
    withStarts(["2026-11-14T18:30:00Z"]);
    const tree = renderIn("Africa/Lagos");
    const [line] = bookedRowLine(tree);
    expect(line).toMatch(/^Booked for /);
    // 18:30 UTC is 19:30 in Lagos (either clock, whatever the runner's locale).
    expect(line).toMatch(/(7:30|19:30)/);
    // Screen readers hear it: the row's label carries the booked line.
    // [TEST-MOD #3281] parity: the row label now also speaks the check-in pill.
    const [row] = tree.root.findAll((n: TestInstance) =>
      typeof n.props.accessibilityLabel === "string" &&
      n.props.accessibilityLabel === `Nia Buyer, Bought ticket, Invited, ${line}, 1 of 2 checked in` &&
      typeof n.props.onPress === "function");
    expect(row).toBeDefined();
    act(() => row.props.onPress?.());
    expect(byTestID(tree, "guest-roster-detail-booked-start")).toEqual([line]);
  });

  test("several orders at different starts list each", () => {
    withStarts(["2026-11-14T18:30:00Z", "2026-11-15T09:00:00Z"]);
    const [line] = bookedRowLine(renderIn("UTC"));
    const parts = line.replace(/^Booked for /, "").split(" · ");
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatch(/14/);
    expect(parts[1]).toMatch(/15/);
  });

  test("an unreadable start among several is left out, never shown wrong", () => {
    withStarts(["not-a-date", "2026-11-15T09:00:00Z"]);
    const [line] = bookedRowLine(renderIn("UTC"));
    expect(line.replace(/^Booked for /, "").split(" · ")).toHaveLength(1);
    expect(line).toMatch(/15/);
  });

  test("no booked start shows no line", () => {
    withStarts(undefined);
    expect(byTestID(renderIn("Africa/Lagos"), "guest-roster-booked-start")).toEqual([]);
  });

  // [TEST-MOD #3281 item 7] the server now sends [] for a guest with no start.
  test("the server's empty list shows no line", () => {
    withStarts([]);
    expect(byTestID(renderIn("Africa/Lagos"), "guest-roster-booked-start")).toEqual([]);
  });

  // The server writes starts as PostgreSQL does: "+00:00" and microseconds.
  // The line follows the server's rows whatever showBookedStarts says (only
  // open-hours experiences have booked starts); these renders pass none.
  test("a server-shaped start with microseconds renders", () => {
    withStarts(["2026-12-10T17:00:00.000001+00:00"]);
    const [line] = bookedRowLine(renderIn("America/Los_Angeles"));
    expect(line).toMatch(/^Booked for /);
    expect(line).toMatch(/(9:00|09:00)/);
    expect(line).toMatch(/10/);
  });

  test("an unknown zone shows UTC, never the phone's zone", () => {
    withStarts(["2026-11-14T18:30:00Z"]);
    const [line] = bookedRowLine(renderIn(null));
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

// [TEST-MOD #3281] item 7: on an open-hours experience the server sorts and
// searches by booked start; other offerings never see the sort.
describe("#3281 item 7 GuestRosterExperience booked start sort", () => {
  beforeEach(() => {
    resetMockQuery();
    mockRosterInputs.splice(0);
  });
  afterEach(() => {
    act(() => {
      renderedTrees.splice(0).forEach((tree) => tree.unmount());
    });
  });

  const renderWith = (showBookedStarts: boolean | undefined, onExport = jest.fn()): TestTree => {
    let tree!: TestTree;
    act(() => {
      tree = testRenderer.create(
        <GuestRosterExperience eventId="event-873" onBack={jest.fn()} onOpenOrder={jest.fn()} onExport={onExport}
          timeZone="UTC" showBookedStarts={showBookedStarts} />,
      );
    });
    renderedTrees.push(tree);
    return tree;
  };
  const press = (tree: TestTree, label: string): void => {
    const [node] = tree.root.findAll((n: TestInstance) => n.props.accessibilityLabel === label && typeof n.props.onPress === "function");
    expect(node).toBeDefined();
    act(() => node.props.onPress?.());
  };
  const sortLabels = (tree: TestTree): string[] =>
    tree.root.findAll((n: TestInstance) => typeof n.props.accessibilityLabel === "string"
      && n.props.accessibilityLabel.startsWith("Sort guests by ") && typeof n.props.onPress === "function")
      .map((n: TestInstance) => n.props.accessibilityLabel as string);

  test("an experience offers Booked start; pressing it asks the server for booked_start and exports it", () => {
    const onExport = jest.fn();
    const tree = renderWith(true, onExport);
    press(tree, "Filter and sort");
    expect(sortLabels(tree)).toContain("Sort guests by Booked start");
    press(tree, "Sort guests by Booked start");
    expect(mockRosterInputs[mockRosterInputs.length - 1]).toMatchObject({ sort: "booked_start" });
    expect(mockRosterInputs[mockRosterInputs.length - 1]).not.toHaveProperty("bookedStarts");
    press(tree, "Export guest list");
    expect(onExport).toHaveBeenCalledWith(expect.objectContaining({ sort: "booked_start" }));
  });

  test("other offerings never offer or send the booked start sort", () => {
    for (const shown of [false, undefined]) {
      const tree = renderWith(shown);
      press(tree, "Filter and sort");
      expect(sortLabels(tree)).not.toContain("Sort guests by Booked start");
      expect(sortLabels(tree)).toHaveLength(4);
      expect(mockRosterInputs.every((input) => input.sort !== "booked_start")).toBe(true);
    }
  });

  test("losing the experience flag falls back to action priority, never a refused sort", () => {
    let tree!: TestTree;
    const props = { eventId: "event-873", onBack: jest.fn(), onOpenOrder: jest.fn(), onExport: jest.fn(), timeZone: "UTC" };
    act(() => {
      tree = testRenderer.create(<GuestRosterExperience {...props} showBookedStarts />);
    });
    renderedTrees.push(tree);
    press(tree, "Filter and sort");
    press(tree, "Sort guests by Booked start");
    act(() => {
      tree.update(<GuestRosterExperience {...props} showBookedStarts={false} />);
    });
    expect(mockRosterInputs[mockRosterInputs.length - 1]).toMatchObject({ sort: "action_priority" });
  });

  test("an experience's search says it finds a booked time or date", () => {
    const tree = renderWith(true);
    press(tree, "Search guests");
    const [input] = tree.root.findAll((n: TestInstance) => n.type === "TextInput");
    expect(input.props.placeholder).toBe("Name, contact, order, or booked time (7:30 pm, Dec 10)");
  });

  test("other offerings keep the old search hint", () => {
    const tree = renderWith(false);
    press(tree, "Search guests");
    const [input] = tree.root.findAll((n: TestInstance) => n.type === "TextInput");
    expect(input.props.placeholder).toBe("Name, permitted contact, or order reference");
  });
});
