/* eslint-disable @typescript-eslint/no-require-imports */
// MINGLA-INVARIANT: I-4832-ENCLOSING-WINDOW-CLOSES-LAST | issue #4832 | A full-screen RN Modal that presents sheets from its own window (the collab deck) never dismisses while a window it presents is still up: its close first tells every BaseBottomSheet inside to commit visible=false (EnclosingWindowClosingContext) and holds its own window until those have natively gone (runAfterClosingWindowsGone).
/**
 * #4832 rework 8 (D1) — backing out of a collab session froze the whole app.
 *
 * On iOS the opened card (and the share sheet) are presented FROM the collab
 * deck's full-screen window. Closing that window while a card it presents was
 * still up dismissed only the card and left the deck's window on screen with
 * nothing in it, so every tap was swallowed until the app was killed (the
 * device log showed `unmounted while presented expanded:…` at the back tap).
 * Now the deck's close asks every sheet inside to leave first and keeps its
 * own window until their windows are gone; with nothing inside it closes in
 * the same turn, exactly as before.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON 4738b923e0: the deck's Modal took `visible` straight from its
 * parent, and BaseBottomSheet did not read the enclosing window's close.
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
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn() }) }));
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 20, bottom: 0, left: 0, right: 0 }) }));
jest.mock("../PreferencesSheet", () => ({ __esModule: true, default: () => null }));
jest.mock("../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../utils/hapticFeedback", () => ({ HapticFeedback: { light: jest.fn(), medium: jest.fn() } }));
jest.mock("../../contexts/RecommendationsContext", () => ({
  RecommendationsProvider: ({ children }: { children: React.ReactNode }) => children,
}));
// The session deck: what matters is the card sheet it presents from the window.
const mockCard = { open: false };
jest.mock("../SwipeableCards", () => {
  const R = jest.requireActual("react");
  const { BaseBottomSheet } = jest.requireActual("../ui/BaseBottomSheet");
  return {
    __esModule: true,
    default: () => R.createElement(BaseBottomSheet, {
      visible: mockCard.open, surfaceId: "expanded:collab", wrapInRNModal: true, onClose: () => undefined, snapPoints: ["90%"],
    }, R.createElement("CardBody")),
  };
});

const RN = require("react-native");
type ModalProps = Record<string, unknown>;
const modals: { deck: ModalProps | null; card: ModalProps | null } = { deck: null, card: null };
const realModal = Object.getOwnPropertyDescriptor(RN, "Modal");
// One stable component type (a new function per access would remount the deck's subtree on every render).
function MockModal(props: ModalProps): React.ReactElement {
  if (props.presentationStyle === "fullScreen") modals.deck = props;
  else modals.card = props;
  return React.createElement("NativeModal", { visible: props.visible }, props.visible ? props.children as React.ReactNode : null);
}
Object.defineProperty(RN, "Modal", { configurable: true, enumerable: true, get: () => MockModal });
const realOS = Object.getOwnPropertyDescriptor(RN.Platform, "OS");
Object.defineProperty(RN.Platform, "OS", { configurable: true, get: () => "ios" });
jest.spyOn(RN.Linking, "addEventListener").mockReturnValue({ remove: () => undefined });
afterAll(() => {
  if (realModal) Object.defineProperty(RN, "Modal", realModal);
  if (realOS) Object.defineProperty(RN.Platform, "OS", realOS);
});

const { CollabDeckSheet } = require("../connections/CollabDeckSheet");
const store = require("../../store/nativeSurfaceStore");

type Renderer = import("react-test-renderer").ReactTestRenderer;
const deck = (visible: boolean): React.ReactElement => React.createElement(CollabDeckSheet, {
  visible, onClose: () => undefined, sessionId: "session-1", sessionName: "Ada", userPreferences: {}, accountPreferences: {}, savedCards: [],
});

describe("#4832 rework 8 (D1): the collab deck's window closes last", () => {
  beforeEach(() => {
    store.resetNativeSurfaceStoreForTests();
    jest.useFakeTimers();
    mockCard.open = false;
    modals.deck = null;
    modals.card = null;
  });
  afterEach(() => jest.useRealTimers());

  it("back with a card up: the card's window leaves first, and the deck's window only after the card's native dismiss", () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    let r: Renderer | null = null;
    mockCard.open = true;
    TestRenderer.act(() => { r = TestRenderer.create(deck(true)); });
    const root = r as unknown as Renderer;
    TestRenderer.act(() => { (modals.card?.onShow as () => void)(); });
    expect(store.surfacePhaseOf(store.useNativeSurfaceStore.getState(), "expanded:collab")).toBe("shown");
    const dismissCard = modals.card?.onDismiss as () => void;

    // The parent closes the deck while its card is still presented.
    TestRenderer.act(() => root.update(deck(false)));
    expect(modals.deck?.visible).toBe(true);
    expect(modals.card?.visible).toBe(false);
    expect(store.surfacePhaseOf(store.useNativeSurfaceStore.getState(), "expanded:collab")).toBe("closing");
    TestRenderer.act(() => { jest.advanceTimersByTime(200); });
    expect(modals.deck?.visible).toBe(true);

    // The card's window is gone: now the deck's window goes.
    TestRenderer.act(() => { dismissCard(); });
    expect(modals.deck?.visible).toBe(false);
    expect(error.mock.calls.filter(([message]) => String(message).startsWith("[native-surface]"))).toEqual([]);
    TestRenderer.act(() => root.unmount());
    error.mockRestore();
  });

  it("a card that never reports its dismiss holds the deck at most NATIVE_SURFACE_TIMEOUT_MS", () => {
    let r: Renderer | null = null;
    mockCard.open = true;
    TestRenderer.act(() => { r = TestRenderer.create(deck(true)); });
    const root = r as unknown as Renderer;
    TestRenderer.act(() => { (modals.card?.onShow as () => void)(); });
    TestRenderer.act(() => root.update(deck(false)));
    expect(modals.deck?.visible).toBe(true);
    TestRenderer.act(() => { jest.advanceTimersByTime(store.NATIVE_SURFACE_TIMEOUT_MS + 10); });
    expect(modals.deck?.visible).toBe(false);
    TestRenderer.act(() => root.unmount());
  });

  it("with nothing up inside, the deck closes in the same turn (no added delay)", () => {
    let r: Renderer | null = null;
    TestRenderer.act(() => { r = TestRenderer.create(deck(true)); });
    const root = r as unknown as Renderer;
    expect(modals.deck?.visible).toBe(true);
    TestRenderer.act(() => root.update(deck(false)));
    expect(modals.deck?.visible).toBe(false);
    TestRenderer.act(() => root.unmount());
  });
});
