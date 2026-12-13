/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 test 3 — a parent that clears `visible` AND the card in one commit (the
 * deck, Saved, the arrival) must not unmount a presented card. The card keeps
 * rendering its root sheet with visible=false until its surface entry is
 * removed by the native dismiss (I-4832-NO-UNMOUNT-WHILE-PRESENTED).
 *
 * ExpandedCardModal itself (2,800+ lines, ~60 imports) is pinned as a source
 * contract, like orch-1063 and #4814; the retained-target behaviour is rendered
 * here through the exact hook and real BaseBottomSheet it uses.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON THE PRE-#4832 CODE: the hook does not exist and ExpandedCardModal
 * returns null as soon as its target is null.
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
const mockModal: { props: Record<string, unknown> | null } = { props: null };
const realModal = Object.getOwnPropertyDescriptor(RN, "Modal");
Object.defineProperty(RN, "Modal", {
  configurable: true,
  enumerable: true,
  get: () => (props: Record<string, unknown>) => {
    mockModal.props = props;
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
const { resetNativeSurfaceStoreForTests, surfacePhaseOf, useNativeSurfaceStore, useRetainedWhilePresented } = require("../../store/nativeSurfaceStore");

type Target = { kind: "nightOut"; data: { id: string; title: string } };
/** The exact shape ExpandedCardModal uses around its root sheet. */
function CardHost({ visible, target }: { visible: boolean; target: Target | null }): React.ReactElement | null {
  const { value, retaining } = useRetainedWhilePresented(target, "expanded:test");
  if (!value) return null;
  return React.createElement(BaseBottomSheet, {
    visible: visible && !retaining, surfaceId: "expanded:test", wrapInRNModal: true, onClose: () => undefined, snapPoints: ["90%"],
  }, React.createElement(RN.Text, null, value.data.title));
}

type Renderer = import("react-test-renderer").ReactTestRenderer;
const CARD: Target = { kind: "nightOut", data: { id: "card-a", title: "Lantern Room" } };

describe("#4832 a presented card is never unmounted", () => {
  beforeEach(() => resetNativeSurfaceStoreForTests());

  it("visible=false and target=null in one commit keep the sheet rendered (visible=false) until the native dismiss", () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let renderer: Renderer | null = null;
    TestRenderer.act(() => { renderer = TestRenderer.create(React.createElement(CardHost, { visible: true, target: CARD })); });
    TestRenderer.act(() => { (mockModal.props?.onShow as () => void)(); });
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), "expanded:test")).toBe("shown");
    const onDismiss = mockModal.props?.onDismiss as () => void;

    TestRenderer.act(() => { (renderer as unknown as Renderer).update(React.createElement(CardHost, { visible: false, target: null })); });
    // Still rendered, with the window asked to close — never unmounted while presented.
    expect(mockModal.props?.visible).toBe(false);
    expect((renderer as unknown as Renderer).toJSON()).not.toBeNull();
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), "expanded:test")).toBe("closing");
    expect(error).not.toHaveBeenCalledWith("[native-surface] unmounted while presented", "expanded:test");

    TestRenderer.act(() => { onDismiss(); });
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), "expanded:test")).toBeNull();
    expect((renderer as unknown as Renderer).toJSON()).toBeNull();
    expect(error.mock.calls.filter(([message]) => String(message).startsWith('[native-surface]'))).toEqual([]);
    error.mockRestore();
  });

  it("ExpandedCardModal renders from the retained target and hides its root sheet while retaining", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "ExpandedCardModal.tsx"), "utf8");
    expect(src).toMatch(/const \{ value: target, retaining: retainingTarget \} = useRetainedWhilePresented\(targetProp, surfaceId\);/);
    expect(src).toMatch(/const card = target\?\.kind === "nightOut" \? target\.data : null;/);
    expect(src).toMatch(/visible=\{visible && !retainingTarget && !anyChildModalOpen\}\s*surfaceId=\{surfaceId\}/);
    expect(src).toMatch(/coverWhileHidden=\{visible && !retainingTarget && anyChildModalOpen\}/);
    // Retained and hidden, the callbacks are inert.
    expect(src).toMatch(/const callbacksInert = retainingTarget && !visible;/);
    // The #4381 slot counter is gone from the card (the adapter reports the window).
    expect(src).not.toMatch(/holdPlaceReviewSlot|releasePlaceReviewSlot|holdsPresentationSlot/);
  });
});
