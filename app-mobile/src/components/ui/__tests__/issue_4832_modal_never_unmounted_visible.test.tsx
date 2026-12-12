// MINGLA-INVARIANT: I-4832-NO-UNMOUNT-WHILE-PRESENTED | issue #4832 | A component never unmounts an RN Modal whose last committed visible was true; it commits visible=false and keeps rendering until the native dismiss (extends ORCH-1063 to every ExpandedCardModal mount and SharedCardArrivalHost).
/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 test 2 — the real BaseBottomSheet (wrapInRNModal) and the one touch owner.
 *
 *  (a) visible true→false makes the entry `closing`; the deck is uncovered
 *      BEFORE the native onDismiss arrives (I-4832-CLOSE-RELEASES-DECK-AT-START);
 *  (b) unmounting while visible logs `[native-surface] unmounted while presented`
 *      and leaves no entry behind;
 *  (c) gorhom's onAnimate(1, -1) (pan-down / backdrop) calls onClose once, and
 *      the onChange(-1) that follows does not call it again.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON THE PRE-#4832 CODE: there is no store, no onAnimate, and onClose
 * fired only at index -1.
 */
import React from "react";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const mockGorhomProps: { current: Record<string, unknown> | null } = { current: null };
jest.mock("@gorhom/bottom-sheet", () => {
  const ReactActual = jest.requireActual("react");
  const h = ReactActual.createElement;
  const BottomSheet = ReactActual.forwardRef((props: Record<string, unknown>, ref: unknown) => {
    ReactActual.useImperativeHandle(ref, () => ({ snapToIndex: () => undefined, close: () => undefined }));
    mockGorhomProps.current = props;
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
const mockModalProps: { current: Record<string, unknown> | null } = { current: null };
const realModal = Object.getOwnPropertyDescriptor(RN, "Modal");
Object.defineProperty(RN, "Modal", {
  configurable: true,
  enumerable: true,
  get: () => (props: Record<string, unknown>) => {
    mockModalProps.current = props;
    return props.visible ? React.createElement("NativeModal", null, props.children as React.ReactNode) : null;
  },
});
afterAll(() => { if (realModal) Object.defineProperty(RN, "Modal", realModal); });
// The iOS path: RN Modal's onDismiss is the native dismiss acknowledgement.
const realOS = Object.getOwnPropertyDescriptor(RN.Platform, "OS");
Object.defineProperty(RN.Platform, "OS", { configurable: true, get: () => "ios" });
afterAll(() => { if (realOS) Object.defineProperty(RN.Platform, "OS", realOS); });

const { BaseBottomSheet } = require("../BaseBottomSheet");
const { isDeckCovered, resetNativeSurfaceStoreForTests, surfacePhaseOf, useNativeSurfaceStore } = require("../../../store/nativeSurfaceStore");

type Renderer = import("react-test-renderer").ReactTestRenderer;
const sheet = (visible: boolean, onClose: () => void) => React.createElement(BaseBottomSheet, {
  visible, onClose, wrapInRNModal: true, surfaceId: "sheet:test", snapPoints: ["80%"],
}, React.createElement(RN.Text, null, "body"));
const state = () => useNativeSurfaceStore.getState();

describe("#4832 a native sheet reports to the one touch owner", () => {
  beforeEach(() => {
    resetNativeSurfaceStoreForTests();
    mockGorhomProps.current = null;
  });
  // Leaves no watchdog or share-preparation timer behind: under the CI step's
  // --runInBand a timer that fires after this file logs into a frozen console,
  // and Jest then exits 1 with every test green (#1486 dormant render suites).
  afterEach(() => resetNativeSurfaceStoreForTests());

  it("(a) the committed close uncovers the deck before the native dismiss; the dismiss removes the entry", () => {
    let renderer: Renderer | null = null;
    TestRenderer.act(() => { renderer = TestRenderer.create(sheet(true, jest.fn())); });
    expect(surfacePhaseOf(state(), "sheet:test")).toBe("requested");
    expect(isDeckCovered(state())).toBe(true);
    TestRenderer.act(() => { (mockModalProps.current?.onShow as () => void)(); });
    expect(surfacePhaseOf(state(), "sheet:test")).toBe("shown");
    const onDismiss = mockModalProps.current?.onDismiss as () => void;
    TestRenderer.act(() => { (renderer as unknown as Renderer).update(sheet(false, jest.fn())); });
    expect(surfacePhaseOf(state(), "sheet:test")).toBe("closing");
    expect(isDeckCovered(state())).toBe(false);
    TestRenderer.act(() => { onDismiss(); });
    expect(surfacePhaseOf(state(), "sheet:test")).toBeNull();
  });

  it("(b) unmounting while presented reports the broken invariant and leaves no entry", () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let renderer: Renderer | null = null;
    TestRenderer.act(() => { renderer = TestRenderer.create(sheet(true, jest.fn())); });
    TestRenderer.act(() => { (renderer as unknown as Renderer).unmount(); });
    expect(error).toHaveBeenCalledWith("[native-surface] unmounted while presented", "sheet:test");
    expect(state().entries).toHaveLength(0);
    error.mockRestore();
  });

  it("(c) a pan-down close asks the parent to close when the animation starts, once", () => {
    const onClose = jest.fn();
    TestRenderer.act(() => { TestRenderer.create(sheet(true, onClose)); });
    const props = mockGorhomProps.current as Record<string, unknown>;
    expect(typeof props.onAnimate).toBe("function");
    TestRenderer.act(() => { (props.onAnimate as (from: number, to: number) => void)(0, -1); });
    expect(onClose).toHaveBeenCalledTimes(1);
    TestRenderer.act(() => { (props.onChange as (index: number) => void)(-1); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
