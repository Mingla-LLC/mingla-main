/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 rework 6 — retest 4 found three things this file pins:
 *
 * P1/P3: open a card, Share, close the share sheet, close the card: the first
 *   deck swipe was dead for 300–500 ms when the card was closed within ~2 s of
 *   the share sheet. (1) The card's root sheet is driven through the exact
 *   expressions ExpandedCardModal uses (step aside for share with
 *   coverWhileHidden, native dismiss, restore, native show, X) on the real
 *   BaseBottomSheet: the deck is uncovered in the X commit itself, with no
 *   suspended entry or second present left behind. (2) Uncovering no longer
 *   re-renders the deck: DeckTouchGate re-renders alone and its children (the
 *   whole deck) do not render again.
 *
 * P2: chat more-options → View profile closed the sheet and opened the profile
 *   overlay (which replaces the tabs, unmounting the chat) in one turn.
 *   runAfterClosingWindowsGone runs the navigation only once the closing window
 *   has natively gone.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON THE PRE-REWORK-6 CODE: DeckTouchGate and runAfterClosingWindowsGone
 * do not exist, and SwipeableCards read the cover through useIsDeckCovered.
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

const RN = require("react-native");
const modals: Record<string, Record<string, unknown>> = {};
const realModal = Object.getOwnPropertyDescriptor(RN, "Modal");
Object.defineProperty(RN, "Modal", {
  configurable: true,
  enumerable: true,
  get: () => function MockModal(props: Record<string, unknown>) {
    modals[String(props.testID ?? "modal")] = props;
    return React.createElement("NativeModal", { visible: props.visible }, props.visible ? props.children as React.ReactNode : null);
  },
});
const realOS = Object.getOwnPropertyDescriptor(RN.Platform, "OS");
Object.defineProperty(RN.Platform, "OS", { configurable: true, get: () => "ios" });
afterAll(() => {
  if (realModal) Object.defineProperty(RN, "Modal", realModal);
  if (realOS) Object.defineProperty(RN.Platform, "OS", realOS);
});

const { BaseBottomSheet } = require("../ui/BaseBottomSheet");
const { DeckTouchGate } = require("../swipeDeck/DeckTouchGate");
const store = require("../../store/nativeSurfaceStore");

type Renderer = import("react-test-renderer").ReactTestRenderer;
const CARD = "expanded:deck";
const SHARE = "share-sheet";

/** ExpandedCardModal's root sheet: `visible && !anyChildModalOpen`, `coverWhileHidden = visible && anyChildModalOpen`. */
function Card({ visible, stepAside, restoring }: { visible: boolean; stepAside: boolean; restoring: boolean }): React.ReactElement {
  return React.createElement(BaseBottomSheet, {
    visible: visible && !stepAside,
    surfaceId: CARD,
    coverWhileHidden: visible && stepAside,
    androidPostCommitNativeShow: restoring,
    wrapInRNModal: true,
    onClose: () => undefined,
    snapPoints: ["90%"],
  }, React.createElement(RN.Text, null, "card"));
}

describe("#4832 rework 6: closing a card that was shared from", () => {
  beforeEach(() => store.resetNativeSurfaceStoreForTests());

  it("card → Share → close share → card X: the X commit uncovers the deck; nothing is left suspended or requested", () => {
    let card: Renderer | null = null;
    const render = (p: { visible: boolean; stepAside: boolean; restoring: boolean }) => {
      TestRenderer.act(() => {
        if (card) card.update(React.createElement(Card, p));
        else card = TestRenderer.create(React.createElement(Card, p));
      });
    };
    render({ visible: true, stepAside: false, restoring: false });
    let cardModal = modals.modal;
    TestRenderer.act(() => { (cardModal.onShow as () => void)(); });
    expect(store.surfacePhaseOf(store.useNativeSurfaceStore.getState(), CARD)).toBe("shown");

    // Share: the card steps aside (keeps covering), its window dismisses.
    render({ visible: true, stepAside: true, restoring: false });
    const dismissCard = modals.modal.onDismiss as () => void;
    TestRenderer.act(() => { dismissCard(); });
    expect(store.surfacePhaseOf(store.useNativeSurfaceStore.getState(), CARD)).toBe("suspended");
    // The share sheet presents and closes (requested synchronously by openContentShare, adopted by its adapter).
    TestRenderer.act(() => { store.useNativeSurfaceStore.getState().request(SHARE); store.useNativeSurfaceStore.getState().markShown(SHARE); });
    TestRenderer.act(() => { store.useNativeSurfaceStore.getState().markHidden(SHARE, false); });
    TestRenderer.act(() => { store.useNativeSurfaceStore.getState().markDismissed(SHARE, false); });
    expect(store.isDeckCovered(store.useNativeSurfaceStore.getState())).toBe(true); // the card still covers

    // Restore: expanded_restoring, then the native show, then idle.
    render({ visible: true, stepAside: false, restoring: true });
    expect(store.surfacePhaseOf(store.useNativeSurfaceStore.getState(), CARD)).toBe("requested");
    cardModal = modals.modal;
    TestRenderer.act(() => { (cardModal.onShow as () => void)(); });
    render({ visible: true, stepAside: false, restoring: false });
    expect(store.useNativeSurfaceStore.getState().entries).toEqual([expect.objectContaining({ id: CARD, phase: "shown" })]);

    // X: the parent commits visible=false. The deck is uncovered in THIS commit.
    render({ visible: false, stepAside: false, restoring: false });
    const state = store.useNativeSurfaceStore.getState();
    expect(store.isDeckCovered(state)).toBe(false);
    expect(state.entries).toEqual([expect.objectContaining({ id: CARD, phase: "closing" })]);
    TestRenderer.act(() => { (modals.modal.onDismiss as () => void)(); });
    expect(store.useNativeSurfaceStore.getState().entries).toEqual([]);
    TestRenderer.act(() => { (card as unknown as Renderer).unmount(); });
  });

  it("uncovering re-renders only DeckTouchGate, never the deck under it", () => {
    let deckRenders = 0;
    function Deck(): React.ReactElement {
      deckRenders += 1;
      return React.createElement(RN.Text, null, "deck");
    }
    const deckElement = React.createElement(Deck);
    function Screen(): React.ReactElement {
      return React.createElement(DeckTouchGate, { style: null }, deckElement);
    }
    let root: Renderer | null = null;
    TestRenderer.act(() => { root = TestRenderer.create(React.createElement(Screen)); });
    const gate = () => (root as unknown as Renderer).root.findByType(RN.View);
    expect(gate().props.pointerEvents).toBe("auto");
    const before = deckRenders;
    TestRenderer.act(() => { store.useNativeSurfaceStore.getState().request(CARD); store.useNativeSurfaceStore.getState().markShown(CARD); });
    expect(gate().props.pointerEvents).toBe("none");
    TestRenderer.act(() => { store.useNativeSurfaceStore.getState().markHidden(CARD, false); });
    expect(gate().props.pointerEvents).toBe("auto");
    expect(deckRenders).toBe(before);
    TestRenderer.act(() => { (root as unknown as Renderer).unmount(); });
  });

  it("SwipeableCards reads the cover from the store (no deck re-render) and invalidates on cover", () => {
    const deck = fs.readFileSync(path.join(__dirname, "..", "SwipeableCards.tsx"), "utf8");
    expect(deck).not.toMatch(/useIsDeckCovered\(\)/);
    expect(deck).toMatch(/<DeckTouchGate style=\{styles\.safeArea\}>/);
    expect(deck).toMatch(/useNativeSurfaceStore\.subscribe\(\(state, previous\) => \{\s*const covered = isDeckCovered\(state\);\s*if \(covered && !isDeckCovered\(previous\)\) invalidateDeckSwipe\('deck-surface-replacement'\);/);
  });
});

describe("#4832 rework 6: navigation waits for a closing window", () => {
  beforeEach(() => {
    store.resetNativeSurfaceStoreForTests();
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  it("runs only after the sheet that was up has natively dismissed", () => {
    const MENU = "sheet:chat-menu";
    store.useNativeSurfaceStore.getState().request(MENU);
    store.useNativeSurfaceStore.getState().markShown(MENU);
    const navigate = jest.fn();
    // The handler: close the sheet, then navigate (the overlay would unmount the chat).
    store.runAfterClosingWindowsGone(navigate);
    store.useNativeSurfaceStore.getState().markHidden(MENU, false); // the commit
    jest.advanceTimersByTime(0);
    expect(navigate).not.toHaveBeenCalled();
    jest.advanceTimersByTime(200);
    expect(navigate).not.toHaveBeenCalled();
    store.useNativeSurfaceStore.getState().markDismissed(MENU, false); // the native dismiss
    expect(navigate).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(5000);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("waits even when the close commits after the handler's turn, and is bounded by the store's timeout", () => {
    const MENU = "sheet:chat-menu";
    store.useNativeSurfaceStore.getState().request(MENU);
    store.useNativeSurfaceStore.getState().markShown(MENU);
    const navigate = jest.fn();
    store.runAfterClosingWindowsGone(navigate);
    jest.advanceTimersByTime(0); // the close has not committed yet: still shown
    expect(navigate).not.toHaveBeenCalled();
    store.useNativeSurfaceStore.getState().markHidden(MENU, false);
    jest.advanceTimersByTime(store.NATIVE_SURFACE_TIMEOUT_MS); // no native dismiss ever
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("with no window up it runs on the next macrotask", () => {
    const navigate = jest.fn();
    store.runAfterClosingWindowsGone(navigate);
    expect(navigate).not.toHaveBeenCalled();
    jest.advanceTimersByTime(0);
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("the chat menu, the event audience sheet, Friends and the guest sign-in defer their navigation", () => {
    const read = (rel: string): string => fs.readFileSync(path.join(__dirname, "../../..", rel), "utf8");
    const chat = read("src/components/MessageInterface.tsx");
    expect(chat).toMatch(/setShowMoreOptionsMenu\(false\);\s*runAfterClosingWindowsGone\(\(\) => onViewProfile\?\.\(friend\.id\)\);/);
    expect(chat).toMatch(/setShowMoreOptionsMenu\(false\);\s*runAfterClosingWindowsGone\(\(\) => onOpenPairedProfile\?\.\(friend\.id\)\);/);
    expect(chat).toMatch(/runAfterClosingWindowsGone\(\(\) => onViewProfile\?\.\(participantId\)\);/);
    expect((read("src/components/ConnectionsPage.tsx").match(/runAfterClosingWindowsGone\(\(\) => onNavigateToFriendProfile/g) ?? []).length).toBe(4);
    for (const screen of ["src/screens/Event/ConsumerEventDetailScreen.tsx", "src/screens/Experience/ConsumerExperienceDetailScreen.tsx", "src/screens/Trip/ConsumerTripDetailScreen.tsx"]) {
      expect(read(screen)).toMatch(/setGuestSheetVisible\(false\);[\s\S]{0,200}?runAfterClosingWindowsGone\(\(\) => router\.replace\("\/"\)\);/);
    }
  });
});

describe("#4832 rework 7 (Seth's pick A): the opened card closes instantly", () => {
  beforeEach(() => {
    store.resetNativeSurfaceStoreForTests();
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  type HostProps = { visible: boolean; instant: boolean; onClose: () => void; closeRef?: React.MutableRefObject<((after: () => void) => void) | null> };
  function Host({ visible, instant, onClose, closeRef }: HostProps): React.ReactElement {
    return React.createElement(BaseBottomSheet, {
      visible, surfaceId: CARD, wrapInRNModal: true, instantClose: instant, instantCloseRef: closeRef,
      onClose, snapPoints: ["90%"],
    }, React.createElement(RN.Text, null, "card"));
  }
  const open = (props: HostProps): Renderer => {
    let r: Renderer | null = null;
    TestRenderer.act(() => { r = TestRenderer.create(React.createElement(Host, props)); });
    TestRenderer.act(() => { (modals.modal.onShow as () => void)(); });
    return r as unknown as Renderer;
  };

  it("Android back / swipe-down: the window goes in the sheet's own commit; the parent's close runs on the next macrotask", () => {
    const parentClose = jest.fn();
    const r = open({ visible: true, instant: true, onClose: parentClose });
    TestRenderer.act(() => { (modals.modal.onRequestClose as () => void)(); });
    expect(modals.modal.visible).toBe(false);
    expect(store.surfacePhaseOf(store.useNativeSurfaceStore.getState(), CARD)).toBe("closing");
    expect(store.isDeckCovered(store.useNativeSurfaceStore.getState())).toBe(false);
    expect(parentClose).not.toHaveBeenCalled();
    TestRenderer.act(() => { jest.advanceTimersByTime(0); });
    expect(parentClose).toHaveBeenCalledTimes(1);
    TestRenderer.act(() => { r.update(React.createElement(Host, { visible: false, instant: true, onClose: parentClose })); });
    TestRenderer.act(() => { (modals.modal.onDismiss as () => void)(); });
    TestRenderer.act(() => { jest.advanceTimersByTime(2000); });
    expect(modals.modal.visible).toBe(false);
    expect(parentClose).toHaveBeenCalledTimes(1);
    TestRenderer.act(() => { r.unmount(); });
  });

  it("the card's own X (instantCloseRef) hides the window first, then runs the card's close", () => {
    const closeRef: React.MutableRefObject<((after: () => void) => void) | null> = { current: null };
    const parentClose = jest.fn();
    const r = open({ visible: true, instant: true, onClose: () => undefined, closeRef });
    expect(typeof closeRef.current).toBe("function");
    TestRenderer.act(() => { closeRef.current?.(parentClose); });
    expect(modals.modal.visible).toBe(false);
    expect(parentClose).not.toHaveBeenCalled();
    TestRenderer.act(() => { jest.advanceTimersByTime(0); });
    expect(parentClose).toHaveBeenCalledTimes(1);
    TestRenderer.act(() => { r.unmount(); });
  });

  it("a parent that refuses the close gets its sheet back; with instantClose off nothing hides early", () => {
    const r = open({ visible: true, instant: true, onClose: () => undefined });
    TestRenderer.act(() => { (modals.modal.onRequestClose as () => void)(); });
    expect(modals.modal.visible).toBe(false);
    TestRenderer.act(() => { jest.advanceTimersByTime(0); });
    TestRenderer.act(() => { jest.advanceTimersByTime(1000); });
    expect(modals.modal.visible).toBe(true);
    TestRenderer.act(() => { r.update(React.createElement(Host, { visible: true, instant: false, onClose: () => undefined })); });
    TestRenderer.act(() => { (modals.modal.onRequestClose as () => void)(); });
    expect(modals.modal.visible).toBe(true);
    TestRenderer.act(() => { r.unmount(); });
  });

  it("ExpandedCardModal routes X, swipe-down and back through the instant close while a close would be accepted; the picker sheet mounts on first use", () => {
    const modal = fs.readFileSync(path.join(__dirname, "..", "ExpandedCardModal.tsx"), "utf8");
    expect(modal).toMatch(/const instantCloseAllowed = shareHandoffPhase === 'idle' && !anyChildModalOpen;/);
    expect(modal).toMatch(/instantClose=\{instantCloseAllowed\}\s+instantCloseRef=\{rootInstantCloseRef\}/);
    expect(modal).toMatch(/<ExpandedCardHeader onClose=\{closeFromUser\} \/>/);
    expect(modal).not.toMatch(/<PlaceGallery[\s\S]{0,400}?onClose=\{onClose\}/);
    const actions = fs.readFileSync(path.join(__dirname, "..", "expandedCard", "ActionButtons.tsx"), "utf8");
    // #4832 rework 8: the picker moved into the card-owned schedule flow.
    expect(actions).toMatch(/const pickerMounted = useLatchedValue\(pickerVisible \? true : null\) === true;/);
    expect(actions).toMatch(/\{flow\.pickerMounted \? \(\s*<BaseBottomSheet\s+visible=\{flow\.pickerVisible\}/);
  });
});

