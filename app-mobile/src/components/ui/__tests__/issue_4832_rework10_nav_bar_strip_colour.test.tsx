// MINGLA-INVARIANT: I-4832-NAV-BAR-STRIP-IS-SHEET-COLOUR | issue #4832 | The Android nav-bar strip a wrapInRNModal BaseBottomSheet reserves below its scroll is painted with the sheet's own background colour (the consumer's backgroundStyle, else the theme default), never left see-through.
/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 rework 10 (P3-1 from the rework 9 verdict) — on Preferences the body is
 * cream (#fff9f5) but the strip rework 9 reserves under the scroll had no
 * colour of its own. The strip now paints the sheet's resolved background, so
 * it is the same colour as the body above it on every sheet.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON 9ab26f2a3f: the strip's style is `{ height }` only (no colour).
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
jest.mock("react-native-reanimated", () => ({ Easing: { out: (f: unknown) => f, cubic: (t: number) => t } }));
jest.mock("react-native-gesture-handler", () => {
  const ReactActual = jest.requireActual("react");
  return { GestureHandlerRootView: (props: Record<string, unknown>) => ReactActual.createElement("GHRoot", props, props.children as React.ReactNode) };
});
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 30, bottom: 48, left: 0, right: 0 }) }));

const RN = require("react-native");
const realModal = Object.getOwnPropertyDescriptor(RN, "Modal");
Object.defineProperty(RN, "Modal", {
  configurable: true,
  enumerable: true,
  get: () => (props: Record<string, unknown>) =>
    props.visible ? React.createElement("NativeModal", null, props.children as React.ReactNode) : null,
});
afterAll(() => { if (realModal) Object.defineProperty(RN, "Modal", realModal); });
const realOS = Object.getOwnPropertyDescriptor(RN.Platform, "OS");
Object.defineProperty(RN.Platform, "OS", { configurable: true, get: () => "android" });
afterAll(() => { if (realOS) Object.defineProperty(RN.Platform, "OS", realOS); });

const { BaseBottomSheet } = require("../BaseBottomSheet");
const { glass } = require("../../../constants/designSystem");

type Node = import("react-test-renderer").ReactTestInstance;
type Renderer = import("react-test-renderer").ReactTestRenderer;
const mounted: Renderer[] = [];

function stripColour(extra: Record<string, unknown>): unknown {
  let renderer: Renderer | null = null;
  TestRenderer.act(() => {
    renderer = TestRenderer.create(React.createElement(BaseBottomSheet, {
      visible: true,
      onClose: () => undefined,
      wrapInRNModal: true,
      surfaceId: "sheet:rework10-strip",
      snapPoints: ["85%"],
      scrollMode: "scroll",
      ...extra,
    }, React.createElement(RN.Text, null, "body")));
  });
  const r = renderer as unknown as Renderer;
  mounted.push(r);
  // The View element itself (react-native-web's host node carries a class, not the style).
  const strip = r.root.findAll((n: Node) => typeof n.type !== "string" && n.props?.testID === "base-bottom-sheet-nav-bar-reserve");
  expect(strip.length).toBeGreaterThanOrEqual(1);
  return (RN.StyleSheet.flatten(strip[0].props.style) as { backgroundColor?: unknown }).backgroundColor;
}

describe("#4832 rework 10: the Android nav-bar strip is the sheet's own colour", () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    TestRenderer.act(() => { mounted.splice(0).forEach((r) => r.unmount()); });
    error.mockRestore();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("Preferences-style cream backgroundStyle: the strip is cream too", () => {
    expect(stripColour({ theme: "light", backgroundStyle: { backgroundColor: "#fff9f5", borderTopLeftRadius: 28 } })).toBe("#fff9f5");
  });

  it("no backgroundStyle: the strip is the theme's default sheet colour", () => {
    expect(stripColour({ theme: "light" })).toBe(glass.notificationsSheet.canvas);
    expect(stripColour({ theme: "dark" })).toBe("#0c0e12");
  });
});
