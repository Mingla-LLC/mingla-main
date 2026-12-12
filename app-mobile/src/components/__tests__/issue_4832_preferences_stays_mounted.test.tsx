/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 rework 4 (P2, I-4832-NO-UNMOUNT-WHILE-PRESENTED) — closing Preferences
 * by swipe-down logged "[native-surface] unmounted while presented sheet:«ro»".
 *
 * Root cause: app/index.tsx mounted the sheet only while open
 * (`showPreferences ? <PreferencesSheet visible={true} …/> : null`). Its onClose
 * set `showPreferences=false`, which removed the whole sheet, RN Modal and all,
 * while the window was still presented (R-1 commits the swipe-down close at
 * release). The sheet now stays mounted with visible=false until its surface
 * entry is removed by the native dismiss, then leaves.
 *
 * The render half drives the exact mount expression app/index.tsx uses with the
 * real BaseBottomSheet; the source half pins those expressions and that
 * PreferencesSheet forwards its surfaceId.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON THE PRE-REWORK-4 CODE: the mount was conditional on showPreferences
 * with visible={true}.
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
const { hasSurfaceEntry, resetNativeSurfaceStoreForTests, surfacePhaseOf, useNativeSurfaceStore } = require("../../store/nativeSurfaceStore");

const ID = "sheet:preferences";
/** app/index.tsx's mount: `showPreferences || preferencesSurfaceUp ? <PreferencesSheet visible={showPreferences} surfaceId=… /> : null`. */
function Host({ showPreferences, onClose }: { showPreferences: boolean; onClose: () => void }): React.ReactElement | null {
  const preferencesSurfaceUp = useNativeSurfaceStore((s: { entries: unknown[] }) => hasSurfaceEntry(s, ID));
  return showPreferences || preferencesSurfaceUp
    ? React.createElement(BaseBottomSheet, { visible: showPreferences, surfaceId: ID, wrapInRNModal: true, onClose, snapPoints: ["90%"] }, React.createElement(RN.Text, null, "Preferences"))
    : null;
}

type Renderer = import("react-test-renderer").ReactTestRenderer;

describe("#4832 Preferences stays mounted until its window has gone", () => {
  beforeEach(() => resetNativeSurfaceStoreForTests());

  it("closing commits visible=false and unmounts only after the native dismiss; nothing is unmounted while presented", () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let renderer: Renderer | null = null;
    TestRenderer.act(() => { renderer = TestRenderer.create(React.createElement(Host, { showPreferences: true, onClose: () => undefined })); });
    TestRenderer.act(() => { (mockModal.props?.onShow as () => void)(); });
    const onDismiss = mockModal.props?.onDismiss as () => void;
    // The swipe-down close: the parent sets showPreferences=false.
    TestRenderer.act(() => { (renderer as unknown as Renderer).update(React.createElement(Host, { showPreferences: false, onClose: () => undefined })); });
    expect((renderer as unknown as Renderer).toJSON()).not.toBeNull();
    expect(mockModal.props?.visible).toBe(false);
    expect(surfacePhaseOf(useNativeSurfaceStore.getState(), ID)).toBe("closing");
    TestRenderer.act(() => { onDismiss(); });
    expect((renderer as unknown as Renderer).toJSON()).toBeNull();
    expect(error.mock.calls.filter(([message]) => String(message).startsWith("[native-surface]"))).toEqual([]);
    error.mockRestore();
  });

  it("app/index.tsx keeps both Preferences sheets mounted until dismissed, and PreferencesSheet forwards its surfaceId", () => {
    const index = fs.readFileSync(path.join(__dirname, "../../../app/index.tsx"), "utf8");
    expect(index).toMatch(/const preferencesSurfaceUp = useNativeSurfaceStore\(\(s\) => hasSurfaceEntry\(s, PREFERENCES_SURFACE_ID\)\);/);
    expect(index).toMatch(/\) : showPreferences \|\| preferencesSurfaceUp \? \(\s*<ErrorBoundary>\s*<PreferencesSheet\s+visible=\{showPreferences\}\s+surfaceId=\{PREFERENCES_SURFACE_ID\}/);
    expect(index).toMatch(/useRetainedWhilePresented\(\s*showCollabPreferences && collabPreferencesTarget \? collabPreferencesTarget : null,\s*COLLAB_PREFERENCES_SURFACE_ID,\s*\)/);
    expect(index).toMatch(/\{collabPreferencesShown \? \(\s*<ErrorBoundary>\s*<PreferencesSheet\s+visible=\{showCollabPreferences && collabPreferencesTarget !== null\}\s+surfaceId=\{COLLAB_PREFERENCES_SURFACE_ID\}/);
    expect(index).not.toMatch(/<PreferencesSheet\s+visible=\{true\}/);
    const sheet = fs.readFileSync(path.join(__dirname, "../PreferencesSheet.tsx"), "utf8");
    expect(sheet).toMatch(/<BaseBottomSheet\s+visible=\{!!visible\}\s+surfaceId=\{surfaceId\}/);
  });
});
