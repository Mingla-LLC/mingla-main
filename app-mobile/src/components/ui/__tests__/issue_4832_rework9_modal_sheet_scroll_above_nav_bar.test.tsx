// MINGLA-INVARIANT: I-4832-MODAL-SHEET-SCROLL-ENDS-ABOVE-NAV-BAR | issue #4832 | On Android, a wrapInRNModal BaseBottomSheet with fixed snap points reserves the navigation-bar inset OUTSIDE its scroll (a non-scrolling sibling after the scrollable), so the last control of a body taller than its viewport is never under the system navigation bar at rest.
/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 rework 9 (P1-1, Android only, main too) — the card's Schedule picker
 * opened, but its Clear and Done sat under the Android navigation bar and Done
 * could not be tapped, so nobody could schedule from a card on Android.
 *
 * The picker is BaseBottomSheet (wrapInRNModal, snap 85%, scroll body). The RN
 * Modal window draws under the nav bar (navigationBarTranslucent), so the
 * sheet's scroll viewport reaches the physical bottom. The nav-bar inset was
 * only scroll-content paddingBottom, which clears the bar once the body is
 * scrolled to its end; at rest, a body taller than the viewport kept Done in
 * the bottom `insets.bottom` dp, under the bar, where the system takes taps.
 *
 * Every schedule surface (deck, Saved, Calendar, friend's saves, collab card)
 * renders this same SchedulePickerSheet → BaseBottomSheet, so the guard is on
 * the shared primitive: the space after the scrollable must cover the inset.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON a4d287aa3b (and main): nothing follows the scrollable, so 0 dp of
 * the 48 dp nav bar is reserved outside the scroll.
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
// A Samsung A72 with 3-button navigation: a 48 dp nav bar (iOS: 34 dp indicator).
const mockInsets = { top: 30, bottom: 48, left: 0, right: 0 };
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => mockInsets }));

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
let mockOS = "android";
Object.defineProperty(RN.Platform, "OS", { configurable: true, get: () => mockOS });
afterAll(() => { if (realOS) Object.defineProperty(RN.Platform, "OS", realOS); });

const { BaseBottomSheet } = require("../BaseBottomSheet");

type Node = import("react-test-renderer").ReactTestInstance;
type Mode = "scroll" | "flatlist" | "sectionlist";

const mounted: import("react-test-renderer").ReactTestRenderer[] = [];
const SCROLLABLE: Record<Mode, string> = { scroll: "SheetScrollView", flatlist: "SheetFlatList", sectionlist: "SheetSectionList" };

function render(opts: { mode?: Mode; wrapInRNModal?: boolean; dynamic?: boolean; header?: boolean } = {}): Node {
  const mode = opts.mode ?? "scroll";
  let renderer: import("react-test-renderer").ReactTestRenderer | null = null;
  TestRenderer.act(() => {
    renderer = TestRenderer.create(React.createElement(BaseBottomSheet, {
      visible: true,
      onClose: () => undefined,
      wrapInRNModal: opts.wrapInRNModal ?? true,
      surfaceId: "sheet:rework9",
      snapPoints: ["85%"],
      enableDynamicSizing: opts.dynamic === true,
      scrollMode: mode,
      scrollProps: mode === "flatlist" ? { data: [], renderItem: () => null } : mode === "sectionlist" ? { sections: [] } : undefined,
      // The schedule picker's shape: a pinned header, then the calendar body.
      header: opts.header === false ? undefined : React.createElement(RN.Text, null, "Select Date"),
    }, React.createElement(RN.Text, null, "calendar … Clear  Done")));
  });
  const r = renderer as unknown as import("react-test-renderer").ReactTestRenderer;
  mounted.push(r);
  return r.root;
}

/** The gorhom sheet's direct children, in order (host nodes only). */
function sheetChildren(root: Node): Node[] {
  const sheet = root.findAll((n) => (n.type as unknown) === "GorhomSheet")[0];
  return sheet.children.filter((c): c is Node => typeof c !== "string");
}

function hostOf(n: Node): Node {
  return typeof n.type === "string" ? n : n.findAll((d) => typeof d.type === "string")[0] ?? n;
}

/** dp reserved BELOW the scroll viewport (non-scrolling siblings after the scrollable). */
function reservedBelowScroll(root: Node, mode: Mode): number {
  const kids = sheetChildren(root);
  const at = kids.findIndex((k) => hostOf(k).type === SCROLLABLE[mode]);
  expect(at).toBeGreaterThanOrEqual(0);
  return kids.slice(at + 1).reduce((sum, k) => {
    // react-native-web renders the host style as CSS ("48px").
    const style = RN.StyleSheet.flatten(hostOf(k).props.style) as { height?: number | string } | undefined;
    const height = typeof style?.height === "string" ? parseFloat(style.height) : style?.height;
    return sum + (typeof height === "number" && Number.isFinite(height) ? height : 0);
  }, 0);
}

function contentPaddingBottom(root: Node, mode: Mode): number {
  const scroll = root.findAll((n) => (n.type as unknown) === SCROLLABLE[mode])[0];
  const flat = RN.StyleSheet.flatten(scroll.props.contentContainerStyle) as { paddingBottom?: number };
  return flat.paddingBottom ?? 0;
}

describe("#4832 rework 9: a modal sheet's scroll ends above the Android navigation bar", () => {
  beforeEach(() => { mockOS = "android"; jest.useFakeTimers(); });
  afterEach(() => {
    // Unmounting a shown sheet logs the #4832 unmount-while-presented error; expected here.
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    TestRenderer.act(() => { mounted.splice(0).forEach((r) => r.unmount()); });
    error.mockRestore();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it.each<Mode>(["scroll", "flatlist", "sectionlist"])(
    "Android, modal, fixed snap (%s): the whole nav-bar inset is reserved outside the scroll",
    (mode) => {
      const root = render({ mode });
      expect(reservedBelowScroll(root, mode)).toBeGreaterThanOrEqual(mockInsets.bottom);
      // The content no longer needs the inset itself, only the 16 dp floor.
      expect(contentPaddingBottom(root, mode)).toBe(16);
    },
  );

  it("Android, modal, no header: the spacer still follows the scroll", () => {
    const root = render({ header: false });
    expect(reservedBelowScroll(root, "scroll")).toBe(mockInsets.bottom);
  });

  it("iOS is unchanged: no reserve, content keeps the indicator padding", () => {
    mockOS = "ios";
    const root = render();
    expect(reservedBelowScroll(root, "scroll")).toBe(0);
    expect(contentPaddingBottom(root, "scroll")).toBe(48);
  });

  it("Android dynamic-sizing and inline sheets are unchanged", () => {
    const dynamic = render({ dynamic: true });
    expect(reservedBelowScroll(dynamic, "scroll")).toBe(0);
    expect(contentPaddingBottom(dynamic, "scroll")).toBe(48);
    const inline = render({ wrapInRNModal: false });
    expect(reservedBelowScroll(inline, "scroll")).toBe(0);
    expect(contentPaddingBottom(inline, "scroll")).toBe(48);
  });
});
