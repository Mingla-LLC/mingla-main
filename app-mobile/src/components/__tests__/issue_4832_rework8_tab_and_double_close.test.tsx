/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 rework 8 — D3 and D4.
 *
 * D3: a double tap on Share inside an opened card (~60 ms apart) landed on the
 *   Chats tab, with the card and the share sheet gone (10/10). The first tap
 *   steps the card aside for its share sheet, so for a moment no window is up
 *   and the second tap reaches the tab bar under the Share button. Share must
 *   be idempotent: while a native surface is on top or about to be (the one
 *   touch owner says the app is covered), a tab press is ignored.
 * D4: two instant closes before the parent commits (an X tapped twice, or a
 *   swipe-down then Android back in one frame) ran the parent's close twice.
 *   One instant close per open cycle.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON 4738b923e0: the tab bar switched tabs under a stepped-aside card,
 * and closeInstantlyThen ran `after` once per call.
 */
import React from "react";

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
jest.mock("react-native-reanimated", () => {
  const R = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    __esModule: true,
    default: { View: (p: Record<string, unknown>) => R.createElement(View, p) },
    Easing: { out: (f: unknown) => f, cubic: (t: number) => t },
    useSharedValue: (v: unknown) => ({ value: v }),
    useAnimatedStyle: (fn: () => Record<string, unknown>) => fn(),
    withSpring: (v: unknown) => v,
  };
});
jest.mock("react-native-gesture-handler", () => {
  const ReactActual = jest.requireActual("react");
  return { GestureHandlerRootView: (props: Record<string, unknown>) => ReactActual.createElement("GHRoot", props, props.children as React.ReactNode) };
});
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }) }));
jest.mock("expo-blur", () => {
  const R = jest.requireActual("react");
  return { BlurView: (p: Record<string, unknown>) => R.createElement("BlurView", p, p.children as React.ReactNode) };
});
jest.mock("../../utils/navTabHaptics", () => ({ triggerTabSwitchHaptic: jest.fn() }));
jest.mock("../../utils/tabSwitchPerf", () => ({ beginTabSwitchRun: jest.fn() }));
jest.mock("../../hooks/useA11yPreferences", () => ({ useA11yPreferences: () => ({ reduceTransparency: true, reduceMotion: true }) }));
jest.mock("../ui/Icon", () => ({ Icon: () => null }));

const RN = require("react-native");
type ModalProps = Record<string, unknown>;
const modals: Record<string, ModalProps> = {};
function MockModal(props: ModalProps): React.ReactElement {
  modals.modal = props;
  return React.createElement("NativeModal", { visible: props.visible }, props.visible ? props.children as React.ReactNode : null);
}
const realModal = Object.getOwnPropertyDescriptor(RN, "Modal");
Object.defineProperty(RN, "Modal", { configurable: true, enumerable: true, get: () => MockModal });
const realOS = Object.getOwnPropertyDescriptor(RN.Platform, "OS");
Object.defineProperty(RN.Platform, "OS", { configurable: true, get: () => "ios" });
afterAll(() => {
  if (realModal) Object.defineProperty(RN, "Modal", realModal);
  if (realOS) Object.defineProperty(RN.Platform, "OS", realOS);
});

const { BaseBottomSheet } = require("../ui/BaseBottomSheet");
const { GlassBottomNav } = require("../GlassBottomNav");
const store = require("../../store/nativeSurfaceStore");

type Renderer = import("react-test-renderer").ReactTestRenderer;
type Node = import("react-test-renderer").ReactTestInstance;
const CARD = "expanded:deck";

describe("#4832 rework 8 (D4): one instant close per open cycle", () => {
  beforeEach(() => { store.resetNativeSurfaceStoreForTests(); jest.useFakeTimers(); });
  // Leaves no watchdog or share-preparation timer behind: under the CI step's
  // --runInBand a timer that fires after this file logs into a frozen console,
  // and Jest then exits 1 with every test green (#1486 dormant render suites).
  afterEach(() => { jest.clearAllTimers(); jest.useRealTimers(); store.resetNativeSurfaceStoreForTests(); });
  type HostProps = { visible: boolean; onClose: () => void; closeRef?: React.MutableRefObject<((after: () => void) => void) | null> };
  function Host({ visible, onClose, closeRef }: HostProps): React.ReactElement {
    return React.createElement(BaseBottomSheet, { visible, surfaceId: CARD, wrapInRNModal: true, instantClose: true, instantCloseRef: closeRef, onClose, snapPoints: ["90%"] }, React.createElement(RN.Text, null, "card"));
  }
  const open = (props: HostProps): Renderer => {
    let r: Renderer | null = null;
    TestRenderer.act(() => { r = TestRenderer.create(React.createElement(Host, props)); });
    TestRenderer.act(() => { (modals.modal.onShow as () => void)(); });
    return r as unknown as Renderer;
  };

  it("an X tapped twice before the parent commits runs the parent's close once", () => {
    const closeRef: React.MutableRefObject<((after: () => void) => void) | null> = { current: null };
    const parentClose = jest.fn();
    const r = open({ visible: true, onClose: () => undefined, closeRef });
    TestRenderer.act(() => { closeRef.current?.(parentClose); });
    TestRenderer.act(() => { closeRef.current?.(parentClose); });
    TestRenderer.act(() => { jest.advanceTimersByTime(0); });
    expect(parentClose).toHaveBeenCalledTimes(1);
    expect(modals.modal.visible).toBe(false);
    TestRenderer.act(() => { r.unmount(); });
  });

  it("swipe-down then Android back in one frame runs the parent's close once", () => {
    const parentClose = jest.fn();
    const r = open({ visible: true, onClose: parentClose });
    TestRenderer.act(() => {
      (modals.modal.onRequestClose as () => void)();
      (modals.modal.onRequestClose as () => void)();
    });
    TestRenderer.act(() => { jest.advanceTimersByTime(0); });
    expect(parentClose).toHaveBeenCalledTimes(1);
    TestRenderer.act(() => { r.unmount(); });
  });

  it("a parent that refused the close gets its sheet back and can close it again; a new open cycle closes again", () => {
    const parentClose = jest.fn();
    const r = open({ visible: true, onClose: parentClose });
    TestRenderer.act(() => { (modals.modal.onRequestClose as () => void)(); });
    TestRenderer.act(() => { jest.advanceTimersByTime(0); });
    expect(parentClose).toHaveBeenCalledTimes(1);
    // Refused: still visible after the refusal window, so the sheet comes back.
    TestRenderer.act(() => { jest.advanceTimersByTime(1000); });
    expect(modals.modal.visible).toBe(true);
    TestRenderer.act(() => { (modals.modal.onRequestClose as () => void)(); });
    TestRenderer.act(() => { jest.advanceTimersByTime(0); });
    expect(parentClose).toHaveBeenCalledTimes(2);
    // Accepted this time; then a fresh open closes again.
    TestRenderer.act(() => { r.update(React.createElement(Host, { visible: false, onClose: parentClose })); });
    TestRenderer.act(() => { r.update(React.createElement(Host, { visible: true, onClose: parentClose })); });
    TestRenderer.act(() => { (modals.modal.onRequestClose as () => void)(); });
    TestRenderer.act(() => { jest.advanceTimersByTime(0); });
    expect(parentClose).toHaveBeenCalledTimes(3);
    TestRenderer.act(() => { r.unmount(); });
  });
});

describe("#4832 rework 8 (D3): the tab bar never switches tabs under a window", () => {
  beforeEach(() => store.resetNativeSurfaceStoreForTests());
  afterEach(() => store.resetNativeSurfaceStoreForTests());

  const tab = (r: Renderer, label: string): Node => r.root.find((n: Node) =>
    typeof n.props?.onPress === "function" && n.findAll((c: Node) => c.props?.children === label).length > 0);
  const LABELS = { home: "Explore", discover: "Discover", connections: "Chats", likes: "Likes", profile: "Profile" };

  it("a Chats tap while a card has stepped aside for its share sheet (the second tap of a double tap) is ignored", () => {
    const onNavigate = jest.fn();
    let r: Renderer | null = null;
    TestRenderer.act(() => { r = TestRenderer.create(React.createElement(GlassBottomNav, { currentPage: "home", onNavigate, labels: LABELS })); });
    const nav = r as unknown as Renderer;
    // Tap 1: the card steps aside (suspended); the share sheet is requested, not shown yet.
    TestRenderer.act(() => {
      const s = store.useNativeSurfaceStore.getState();
      s.request(CARD); s.markShown(CARD); s.markHidden(CARD, true); s.markDismissed(CARD, true);
      s.request("share-sheet");
    });
    // Tap 2 lands on the tab bar under the Share button.
    TestRenderer.act(() => { tab(nav, "Chats").props.onPress(); });
    expect(onNavigate).not.toHaveBeenCalled();
    // The same gap with only the card suspended (between its dismiss and the sheet's request).
    TestRenderer.act(() => { store.useNativeSurfaceStore.getState().remove("share-sheet"); });
    TestRenderer.act(() => { tab(nav, "Chats").props.onPress(); });
    expect(onNavigate).not.toHaveBeenCalled();
    TestRenderer.act(() => nav.unmount());
  });

  it("with nothing on top, a tab tap switches tabs as before", () => {
    const onNavigate = jest.fn();
    let r: Renderer | null = null;
    TestRenderer.act(() => { r = TestRenderer.create(React.createElement(GlassBottomNav, { currentPage: "home", onNavigate, labels: LABELS })); });
    const nav = r as unknown as Renderer;
    TestRenderer.act(() => { tab(nav, "Chats").props.onPress(); });
    expect(onNavigate).toHaveBeenCalledWith("connections");
    // A closing window (already committed closed) does not block the next tap.
    TestRenderer.act(() => {
      const s = store.useNativeSurfaceStore.getState();
      s.request(CARD); s.markShown(CARD); s.markHidden(CARD, false);
    });
    TestRenderer.act(() => { tab(nav, "Likes").props.onPress(); });
    expect(onNavigate).toHaveBeenCalledWith("likes");
    TestRenderer.act(() => nav.unmount());
  });
});
