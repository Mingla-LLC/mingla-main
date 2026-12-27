/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4931 S-4 — Android's Back on a sheet with a menu open closes only the menu:
 * the sheet asks `onBack` first, whichever way it is mounted.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs.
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
    props.visible ? React.createElement("NativeModal", { onRequestClose: props.onRequestClose }, props.children as React.ReactNode) : null,
});
afterAll(() => { if (realModal) Object.defineProperty(RN, "Modal", realModal); });
const realOS = Object.getOwnPropertyDescriptor(RN.Platform, "OS");
Object.defineProperty(RN.Platform, "OS", { configurable: true, get: () => "android" });
afterAll(() => { if (realOS) Object.defineProperty(RN.Platform, "OS", realOS); });

const { BaseBottomSheet } = require("../BaseBottomSheet");

type Renderer = import("react-test-renderer").ReactTestRenderer;

describe.each([["over the app", true], ["in the page", false]])("#4931 Back on a sheet %s", (_where, wrapInRNModal) => {
  let sheet: Renderer;
  let listeners: (() => boolean)[];
  const close = jest.fn();
  let used = true;
  beforeEach(() => {
    jest.useFakeTimers();
    close.mockClear();
    listeners = [];
    RN.BackHandler.addEventListener = (_name: string, run: () => boolean) => {
      listeners.push(run);
      return { remove: () => { listeners = listeners.filter((x) => x !== run); } };
    };
    TestRenderer.act(() => {
      sheet = TestRenderer.create(React.createElement(BaseBottomSheet, {
        visible: true, onClose: close, wrapInRNModal, surfaceId: "sheet:issue-4931-back", snapPoints: ["85%"], onBack: () => used,
      }, React.createElement(RN.Text, null, "body")));
    });
  });
  afterEach(() => {
    TestRenderer.act(() => sheet.unmount());
    jest.clearAllTimers();
    jest.useRealTimers();
  });
  const back = (): void => {
    TestRenderer.act(() => {
      if (wrapInRNModal) sheet.root.findByType("NativeModal" as never).props.onRequestClose();
      else listeners[listeners.length - 1]();
    });
  };

  it("is asked first: used for the menu, the sheet stays; not used, it closes", () => {
    used = true;
    back();
    expect(close).not.toHaveBeenCalled();
    used = false;
    back();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
