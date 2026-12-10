/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 rework 5 (I-4832-NO-CONDITIONAL-NATIVE-SURFACE-MOUNT) — the systemic
 * sweep. Preferences was one case of a pattern: a native window mounted only
 * while a condition held, so a condition that flipped while the window was up
 * (a close, a target cleared, a ticket scanned at the door, a session that
 * ended) unmounted the presented window and froze every touch.
 *
 * The fixes take two shapes, both driven here with real components:
 *   R — retained: `useRetainedWhilePresented(target, id)` keeps the mount (and
 *       its last target) until the window's store entry is gone. Driven with
 *       the real BaseBottomSheet (wrapInRNModal), as CardDiscussionModal,
 *       ProposeDateTimeModal, ExpandedCardModal and PreferencesSheet use it.
 *   L — latched: `useLatchedValue(value)` keeps a plain RN Modal mounted once
 *       shown; the live condition only drives `visible`. Driven with the real
 *       DoorModeModal, the Door mode a scanned ticket used to tear down.
 * The source half pins that the fixed hosts use these shapes and that the
 * surfaces forward the surfaceId the hosts read. Every remaining conditional
 * mount is enforced by issue_4832_native_surface_mount_gate.cjs (ORCH-1063 T-6).
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON THE PRE-REWORK-5 CODE: the hosts mounted on the raw condition, so
 * the flip unmounted the presented window (the render cases fail on
 * `toJSON()` being null and on the "[native-surface] unmounted while
 * presented" error), and the source pins do not match.
 */
import React from "react";
import fs from "fs";
import path from "path";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

jest.mock("@gorhom/bottom-sheet", () => {
  const ReactActual = jest.requireActual("react");
  const h = ReactActual.createElement;
  const BottomSheet = ReactActual.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    ReactActual.useImperativeHandle(ref, () => ({ snapToIndex: () => undefined, close: () => undefined }));
    return h("GorhomSheet", { index: props.index }, props.children as React.ReactNode);
  });
  const passthrough = (name: string) => (props: Record<string, unknown>) => h(name, props, props.children as React.ReactNode);
  return {
    __esModule: true,
    default: BottomSheet,
    BottomSheetBackdrop: passthrough("Backdrop"),
    BottomSheetFlatList: passthrough("SheetFlatList"),
    BottomSheetScrollView: passthrough("SheetScrollView"),
    BottomSheetSectionList: passthrough("SheetSectionList"),
    BottomSheetTextInput: passthrough("SheetTextInput"),
    BottomSheetView: passthrough("SheetView"),
    useBottomSheetTimingConfigs: () => ({}),
  };
}, { virtual: true });
jest.mock("react-native-reanimated", () => ({ Easing: { out: (f: unknown) => f, cubic: (t: number) => t } }));
jest.mock("react-native-gesture-handler", () => {
  const ReactActual = jest.requireActual("react");
  return { GestureHandlerRootView: (props: Record<string, unknown>) => ReactActual.createElement("GHRoot", props, props.children as React.ReactNode) };
});
jest.mock("expo-keep-awake", () => ({ activateKeepAwakeAsync: () => Promise.resolve(), deactivateKeepAwake: () => Promise.resolve() }), { virtual: true });
jest.mock("react-native-qrcode-svg", () => {
  const ReactActual = jest.requireActual("react");
  return { __esModule: true, default: (props: Record<string, unknown>) => ReactActual.createElement("QRCode", { value: props.value }) };
}, { virtual: true });
jest.mock("../../services/postHogService", () => ({ postHogService: { capture: () => undefined } }));

const RN = require("react-native");
/** Every RN Modal rendered, by its `testID`-less order; the last props win per mount. */
const mockModals: Array<Record<string, unknown>> = [];
const realModal = Object.getOwnPropertyDescriptor(RN, "Modal");
Object.defineProperty(RN, "Modal", {
  configurable: true,
  enumerable: true,
  get: () => function MockModal(props: Record<string, unknown>) {
    mockModals.push(props);
    return React.createElement("NativeModal", { visible: props.visible }, props.visible ? props.children as React.ReactNode : null);
  },
});
const realOS = Object.getOwnPropertyDescriptor(RN.Platform, "OS");
Object.defineProperty(RN.Platform, "OS", { configurable: true, get: () => "ios" });
jest.spyOn(RN.AccessibilityInfo, "isReduceMotionEnabled").mockImplementation(() => Promise.resolve(true));
if (typeof globalThis.requestAnimationFrame !== "function") {
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (cb: () => void) => setTimeout(cb, 0) });
}
afterAll(() => {
  if (realModal) Object.defineProperty(RN, "Modal", realModal);
  if (realOS) Object.defineProperty(RN.Platform, "OS", realOS);
});
const lastModal = (): Record<string, unknown> => mockModals[mockModals.length - 1];

const { BaseBottomSheet } = require("../ui/BaseBottomSheet");
const { DoorModeModal } = require("../purchases/DoorModeModal");
const {
  resetNativeSurfaceStoreForTests,
  surfacePhaseOf,
  useLatchedValue,
  useNativeSurfaceStore,
  useRetainedWhilePresented,
} = require("../../store/nativeSurfaceStore");

type Renderer = import("react-test-renderer").ReactTestRenderer;
type Discussion = { savedCardId: string; cardTitle: string };

const ID = "sheet:session-card-discussion:test";
/** SessionViewModal's CardDiscussionModal mount, with the real BaseBottomSheet underneath. */
function RetainedHost({ selected }: { selected: Discussion | null }): React.ReactElement | null {
  const { value: retained } = useRetainedWhilePresented(selected, ID) as { value: Discussion | null };
  return retained
    ? React.createElement(
        BaseBottomSheet,
        { visible: !!selected, surfaceId: ID, wrapInRNModal: true, onClose: () => undefined, snapPoints: ["80%"] },
        React.createElement(RN.Text, null, retained.cardTitle),
      )
    : null;
}

const ticket = (id: string, status: string) => ({
  id,
  ticketTypeId: "tt",
  ticketTypeName: "General",
  qrCode: `qr-${id}`,
  status,
  attendeeName: null,
  attendeeEmail: null,
  eventDateIds: [],
  ticketIndex: 0,
  transferState: "none" as const,
  holderFirstName: null,
});
type Ticket = ReturnType<typeof ticket>;

/** SharedPurchaseDetail's Door mode mount: latched passes, live validity drives `visible`. */
function LatchedDoorHost({ passes, open }: { passes: Ticket[]; open: boolean }): React.ReactElement | null {
  const validPasses = passes.filter((p) => p.status === "valid");
  const doorPasses = useLatchedValue(validPasses.length > 0 ? validPasses : null) as Ticket[] | null;
  return doorPasses
    ? React.createElement(DoorModeModal, {
        onClose: () => undefined,
        title: "Harmattan Club",
        subtitle: "Tonight",
        tickets: doorPasses,
        visible: open && validPasses.length > 0,
      })
    : null;
}

const nativeSurfaceErrors = (spy: jest.SpyInstance): unknown[][] =>
  spy.mock.calls.filter(([message]) => String(message).startsWith("[native-surface]"));

describe("#4832 conditional native mounts stay mounted until their window has gone", () => {
  beforeEach(() => {
    resetNativeSurfaceStoreForTests();
    mockModals.length = 0;
  });

  it("R: a retained sheet whose target clears while presented closes, keeps its last content, and leaves only after the native dismiss", () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let renderer: Renderer | null = null;
    const card = { savedCardId: "s1", cardTitle: "Lantern Room" };
    TestRenderer.act(() => { renderer = TestRenderer.create(React.createElement(RetainedHost, { selected: card })); });
    TestRenderer.act(() => { (lastModal().onShow as () => void)(); });
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), ID)).toBe("shown");
    const onDismiss = lastModal().onDismiss as () => void;
    // The flip: the host clears its target while the window is up.
    TestRenderer.act(() => { (renderer as unknown as Renderer).update(React.createElement(RetainedHost, { selected: null })); });
    const tree = JSON.stringify((renderer as unknown as Renderer).toJSON());
    expect(tree).not.toBe("null");
    expect(lastModal().visible).toBe(false);
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), ID)).toBe("closing");
    TestRenderer.act(() => { onDismiss(); });
    expect((renderer as unknown as Renderer).toJSON()).toBeNull();
    expect(nativeSurfaceErrors(error)).toEqual([]);
    error.mockRestore();
  });

  it("R: reopening with a new target while the old window is still closing re-requests the same surface (no second mount)", () => {
    let renderer: Renderer | null = null;
    TestRenderer.act(() => { renderer = TestRenderer.create(React.createElement(RetainedHost, { selected: { savedCardId: "a", cardTitle: "A" } })); });
    TestRenderer.act(() => { (lastModal().onShow as () => void)(); });
    TestRenderer.act(() => { (renderer as unknown as Renderer).update(React.createElement(RetainedHost, { selected: null })); });
    TestRenderer.act(() => { (renderer as unknown as Renderer).update(React.createElement(RetainedHost, { selected: { savedCardId: "b", cardTitle: "B" } })); });
    expect(lastModal().visible).toBe(true);
    expect(JSON.stringify((renderer as unknown as Renderer).toJSON())).toContain("\"B\"");
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), ID)).not.toBeNull();
  });

  it("L: Door mode stays mounted when the last pass is scanned (stops being valid) while it is up; it only closes", () => {
    let renderer: Renderer | null = null;
    TestRenderer.act(() => { renderer = TestRenderer.create(React.createElement(LatchedDoorHost, { passes: [ticket("t1", "valid")], open: true })); });
    expect(lastModal().visible).toBe(true);
    expect(JSON.stringify((renderer as unknown as Renderer).toJSON())).toContain("qr-t1");
    // The door scans the pass: it is no longer valid on the next refetch.
    TestRenderer.act(() => { (renderer as unknown as Renderer).update(React.createElement(LatchedDoorHost, { passes: [ticket("t1", "used")], open: true })); });
    expect((renderer as unknown as Renderer).toJSON()).not.toBeNull();
    expect(lastModal().visible).toBe(false);
    // A later valid pass reopens the same mount.
    TestRenderer.act(() => { (renderer as unknown as Renderer).update(React.createElement(LatchedDoorHost, { passes: [ticket("t2", "valid")], open: true })); });
    expect(lastModal().visible).toBe(true);
    expect(JSON.stringify((renderer as unknown as Renderer).toJSON())).toContain("qr-t2");
  });

  it("source: every fixed host mounts from a retained or latched value, and each surface forwards the id its host reads", () => {
    const read = (rel: string): string => fs.readFileSync(path.join(__dirname, "../../..", rel), "utf8");
    const session = read("src/components/SessionViewModal.tsx");
    expect(session).toMatch(/\{retainedDiscussionCard && \(\s*<CardDiscussionModal\s+visible=\{!!selectedCardForDiscussion\}\s+surfaceId=\{discussionSurfaceId\}/);
    expect(session).toMatch(/\{retainedModalTarget && \(\s*<ExpandedCardModal\s+visible=\{isExpandedModalVisible && modalTarget !== null\}\s+surfaceId=\{cardSurfaceId\}/);
    const calendar = read("src/components/activity/CalendarTab.tsx");
    expect(calendar).toMatch(/\{retainedRescheduleEntry && \(\s*<ProposeDateTimeModal\s+visible=\{showProposeDateTimeModal && entryToReschedule !== null\}\s+surfaceId=\{rescheduleSurfaceId\}/);
    expect(calendar).toMatch(/\{retainedModalTarget && \(\s*<ExpandedCardModal\s+visible=\{isExpandedModalVisible && modalTarget !== null\}\s+surfaceId=\{cardSurfaceId\}/);
    expect(read("src/components/activity/SavedTab.tsx")).toMatch(/\{retainedModalTarget && \(\s*<ExpandedCardModal\s+visible=\{isModalVisible && modalTarget !== null\}\s+surfaceId=\{cardSurfaceId\}/);
    expect(read("src/components/profile/ViewFriendProfileScreen.tsx")).toMatch(/\{retainedModalTarget && \(\s*<ExpandedCardModal\s+visible=\{modalTarget !== null\}\s+surfaceId=\{cardSurfaceId\}/);
    const chat = read("src/components/MessageInterface.tsx");
    expect(chat).toMatch(/\{retainedChatCard && \(\s*<ExpandedCardModal\s+visible=\{showExpandedCardFromChat && expandedCardFromChat !== null\}\s+surfaceId=\{chatCardSurfaceId\}/);
    expect(chat).toMatch(/\{retainedPrefsSessionId \? \(\s*<PreferencesSheet\s+visible=\{collabPrefsLink\.visible && prefsSessionId !== null\}\s+surfaceId=\{chatPrefsSurfaceId\}/);
    expect(chat).toMatch(/\{collabDeckSessionId \? \(\s*<CollabDeckSheet\s+visible=\{showCollabDeckSheet && collabDeckLive\}/);
    expect(chat).toMatch(/const planSheetsConversationId = useLatchedValue\(planConversationId\);/);
    const index = read("app/index.tsx");
    expect(index).toMatch(/useRetainedWhilePresented\(\s*reviewModalPolicy\.render \? activeReviewTarget : null,\s*PLACE_REVIEW_SURFACE_ID,\s*\)/);
    expect(index).toMatch(/\{retainedReviewTarget && \(\s*<PostExperienceModal/);
    expect(index).toMatch(/\{user\?\.id && \(showPaywall \|\| paywallSurfaceUp\) \? \(\s*<CustomPaywallScreen\s+isVisible=\{showPaywall\}\s+surfaceId=\{PAYWALL_SURFACE_ID\}/);
    expect(index).not.toMatch(/showPaywall && user\?\.id \? \(/);
    const purchase = read("app/purchases/[kind]/[id].tsx");
    expect(purchase).toMatch(/\{doorContent \? \(\s*<DoorModeModal/);
    expect(purchase).toMatch(/visible=\{doorVisible && doorLive\}/);
    expect(purchase).toMatch(/\{rsvpPassRow \? \(\s*<RsvpPassSheet/);
    expect(read("src/components/purchases/SharedPurchaseDetail.tsx")).toMatch(/visible=\{doorVisible && validPasses\.length > 0\}/);
    const venue = read("src/components/purchases/VenuePurchaseDetail.tsx");
    expect(venue).toMatch(/visible=\{doorVisible && door !== null\}/);
    expect(venue).toMatch(/visible=\{doorVisible && memberDoorLive\}/);
    expect(read("src/screens/Event/ConsumerEventDetailScreen.tsx")).toMatch(/visible=\{guestPassOpen && claimedGuestPass !== null\}/);
    // The always-mounted ones: only `visible` flips.
    expect(read("src/components/expandedCard/ActionButtons.tsx")).not.toMatch(/\{showDateTimePicker && \(/);
    expect(read("src/components/profile/ViewFriendProfileScreen.tsx")).not.toMatch(/\{showCustomHolidayModal && \(/);
    expect(read("src/components/ExpandedCardModal.tsx")).not.toMatch(/\{isNightOut && nightOut && \(\s*<InAppBrowserModal/);
    // The surfaces forward the id the host reads.
    expect(read("src/components/board/CardDiscussionModal.tsx")).toMatch(/wrapInRNModal\s+surfaceId=\{surfaceId\}/);
    expect(read("src/components/activity/ProposeDateTimeModal.tsx")).toMatch(/wrapInRNModal\s+surfaceId=\{surfaceId\}/);
    expect(read("src/components/CustomPaywallScreen.tsx")).toMatch(/<NativeModalLifecycleAdapter\s+visible=\{isVisible\}\s+surfaceId=\{surfaceId\}/);
  });
});
