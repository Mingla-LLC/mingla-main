// MINGLA-INVARIANT: I-4832-SCHEDULE-PICKER-ACTIONS-PINNED | issue #4832 | The card's Schedule picker renders the calendar's Clear and Done in BaseBottomSheet's sticky footer, a sibling AFTER the scrolling calendar body (never inside it), padded by the bottom inset, so Done is on screen and tappable the moment the picker opens on Android and iOS.
/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 rework 10 (P1-1 from the rework 9 verdict, Android) — the Schedule
 * picker opened with Clear and Done hidden. Rework 9 made the sheet's scroll
 * viewport end above the nav bar, but the calendar (month grid + time list +
 * readout) is taller than that viewport at the 85% snap, so Done started below
 * the fold: 0/6 visible at open on a Samsung A72, with no hint to scroll.
 *
 * Fix: the calendar publishes its Clear / Done row through `actionsSlot` and
 * SchedulePickerSheet pins it as BaseBottomSheet's `stickyFooter`, so the row
 * is a non-scrolling sibling after the scroll body. Every Schedule entry point
 * (deck, Saved, Calendar, friend's profile and saves, collab card) renders this
 * one SchedulePickerSheet.
 *
 * Renders the REAL SchedulePickerSheet → BaseBottomSheet → calendar surface
 * (the eager twin of CalendarEmbed, so no lazy chunk in jest); only gorhom,
 * reanimated, gesture-handler, safe-area and the app services are mocked.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON 9ab26f2a3f: Done and Clear render inside the SheetScrollView (the
 * calendar's own footer) and there is no sticky footer after the scroll.
 */
import React from "react";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

// The real surface, eagerly (CalendarField's CalendarEmbed lazy-loads the same surface).
jest.mock("@mingla/calendar/CalendarField", () => {
  const eager = jest.requireActual("@mingla/calendar/CalendarFieldEager");
  return { CalendarEmbed: eager.CalendarEmbed };
});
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
    useAnimatedStyle: (fn: () => Record<string, unknown>) => fn(),
    withTiming: (v: unknown) => v,
  };
});
jest.mock("react-native-gesture-handler", () => {
  const ReactActual = jest.requireActual("react");
  return { GestureHandlerRootView: (props: Record<string, unknown>) => ReactActual.createElement("GHRoot", props, props.children as React.ReactNode) };
});
// Samsung A72, 3-button navigation: 48 dp nav bar. iOS: 34 dp home indicator.
const mockInsets = { top: 30, bottom: 48, left: 0, right: 0 };
jest.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => mockInsets }));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key.split(".").pop() ?? key, i18n: { language: "en" } }),
  initReactI18next: {},
}));
jest.mock("expo-image", () => {
  const R = jest.requireActual("react");
  return { Image: (p: Record<string, unknown>) => R.createElement("ExpoImage", p) };
});
jest.mock("@mingla/offering-rendering", () => {
  const R = jest.requireActual("react");
  return { EventCoverMedia: (p: Record<string, unknown>) => R.createElement("EventCoverMedia", p) };
});
jest.mock("../../../utils/singleCardAvailability", () => ({
  checkSingleCardSchedulingAvailability: () => ({ status: "open", isSafeToSchedule: true, timeLabel: "7pm" }),
  buildSingleCardNotSafeMessage: () => "",
}));
jest.mock("../../../utils/breadcrumbs", () => ({ breadcrumbs: { add: jest.fn(), tap: jest.fn() } }));
jest.mock("../../../services/currencyService", () => ({ convertBetween: (a: number) => a, getServableRate: () => null }));
jest.mock("../../../services/countryCurrencyService", () => ({ currencySymbolMap: { USD: "$", NGN: "₦" } }));
jest.mock("../../../utils/localeUtils", () => ({ getUserLocale: () => "en-US" }));
jest.mock("../../../services/mixpanelService", () => ({ mixpanelService: new Proxy({}, { get: () => jest.fn() }) }));
jest.mock("../../../services/savedCardsService", () => ({ savedCardsService: {} }));
jest.mock("../../../services/calendarService", () => ({ CalendarService: { addEntryFromSavedCard: jest.fn() } }));
jest.mock("@/src/services/deviceCalendarService", () => ({ DeviceCalendarService: {} }), { virtual: true });
jest.mock("../../../store/appStore", () => ({
  useAppStore: (sel?: (s: { user: { id: string } }) => unknown) => (typeof sel === "function" ? sel({ user: { id: "u1" } }) : { user: { id: "u1" } }),
}));
jest.mock("../../../hooks/useCalendarEntries", () => ({ useCalendarEntries: () => ({ data: [] }) }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: jest.fn(), setQueryData: jest.fn() }) }));
jest.mock("@react-native-community/datetimepicker", () => () => null);
jest.mock("expo-haptics", () => ({ impactAsync: jest.fn(), notificationAsync: jest.fn(), ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }));
jest.mock("expo-calendar", () => ({}), { virtual: true });
jest.mock("../../ui/Toast", () => ({ toastManager: { show: jest.fn(), success: jest.fn(), error: jest.fn() } }));
jest.mock("../../../../../packages/card-identity/phone.mjs", () => ({ dialablePhone: () => null }));
jest.mock("../../InAppBrowserProvider", () => ({ useOpenInMingla: () => jest.fn() }));
jest.mock("../../../hooks/useIsPlaceOpen", () => ({ useIsPlaceOpen: () => null }));

const RN = require("react-native");
const realModal = Object.getOwnPropertyDescriptor(RN, "Modal");
// One stable component (a getter returning a fresh function would remount the
// whole sheet on every render).
const FakeModal = (props: Record<string, unknown>) =>
  props.visible ? React.createElement("NativeModal", null, props.children as React.ReactNode) : null;
Object.defineProperty(RN, "Modal", { configurable: true, enumerable: true, get: () => FakeModal });
afterAll(() => { if (realModal) Object.defineProperty(RN, "Modal", realModal); });
const realOS = Object.getOwnPropertyDescriptor(RN.Platform, "OS");
let mockOS = "android";
Object.defineProperty(RN.Platform, "OS", { configurable: true, get: () => mockOS });
afterAll(() => { if (realOS) Object.defineProperty(RN.Platform, "OS", realOS); });

const { SchedulePickerSheet } = require("../ActionButtons");
type Flow = import("../ActionButtons").CardScheduleFlow;
type Node = import("react-test-renderer").ReactTestInstance;
type Renderer = import("react-test-renderer").ReactTestRenderer;

const mounted: Renderer[] = [];

function flowFor(when: Date, chosen: jest.Mock): Flow {
  return {
    pickerVisible: true,
    pickerMounted: true,
    selectedDate: when,
    selectedTime: when,
    isScheduling: false,
    availabilityCheck: null,
    hasCheckedAvailability: false,
    begin: () => undefined,
    closePicker: () => undefined,
    handleCalendarChosen: chosen,
  };
}

function renderPicker(flow: Flow): Node {
  let renderer: Renderer | null = null;
  TestRenderer.act(() => {
    renderer = TestRenderer.create(React.createElement(SchedulePickerSheet, { flow }));
  });
  const r = renderer as unknown as Renderer;
  mounted.push(r);
  return r.root;
}

function sheetChildren(root: Node): Node[] {
  const sheet = root.findAll((n) => (n.type as unknown) === "GorhomSheet")[0];
  return sheet.children.filter((c): c is Node => typeof c !== "string");
}
function contains(parent: Node, child: Node): boolean {
  return parent === child || parent.findAll((n) => n === child).length > 0;
}
/** The outermost element carrying this testID, per occurrence (react-native-web hosts carry a class, not the style). */
function hostByTestID(root: Node, id: string): Node[] {
  const all = root.findAll((n) => typeof n.type !== "string" && n.props?.testID === id);
  return all.filter((n) => !all.some((o) => o !== n && o.findAll((d) => d === n).length > 0));
}
function tomorrowAt19(): Date {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  d.setHours(19, 0, 0, 0);
  return d;
}

describe("#4832 rework 10: the Schedule picker's Clear and Done are pinned outside the scroll", () => {
  beforeEach(() => { mockOS = "android"; mockInsets.bottom = 48; jest.useFakeTimers(); });
  afterEach(() => {
    const error = jest.spyOn(console, "error").mockImplementation(() => undefined);
    TestRenderer.act(() => { mounted.splice(0).forEach((r) => r.unmount()); });
    error.mockRestore();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it.each([["android", 48], ["ios", 34]] as const)(
    "%s: Done and Clear sit in the sticky footer after the scroll body, clear of the bottom inset",
    (os, inset) => {
      mockOS = os;
      mockInsets.bottom = inset;
      const root = renderPicker(flowFor(tomorrowAt19(), jest.fn()));
      const kids = sheetChildren(root);
      // A direct child whose first host node is the gorhom scroll view.
      const hostOf = (n: Node): Node => (typeof n.type === "string" ? n : n.findAll((d) => typeof d.type === "string")[0] ?? n);
      const scrollAt = kids.findIndex((k) => (hostOf(k).type as unknown) === "SheetScrollView");
      expect(scrollAt).toBeGreaterThanOrEqual(0);
      const scroll = kids[scrollAt];

      const done = hostByTestID(root, "schedule-calendar-done");
      const clear = hostByTestID(root, "schedule-calendar-clear");
      // Exactly one of each: the surface no longer draws its own row too.
      expect(done).toHaveLength(1);
      expect(clear).toHaveLength(1);
      // The calendar body (grid, time list) is in the scroll; the actions are not.
      expect(hostByTestID(scroll, "schedule-calendar").length).toBeGreaterThan(0);
      expect(contains(scroll, done[0])).toBe(false);
      expect(contains(scroll, clear[0])).toBe(false);

      // They live in a direct sibling AFTER the scroll: the pinned footer.
      const footerAt = kids.findIndex((k) => contains(k, done[0]));
      expect(footerAt).toBeGreaterThan(scrollAt);
      expect(contains(kids[footerAt], clear[0])).toBe(true);
      const footer = hostByTestID(kids[footerAt], "schedule-picker-footer")[0];
      const pad = RN.StyleSheet.flatten(footer.props.style) as { paddingBottom?: number };
      expect(pad.paddingBottom ?? 0).toBeGreaterThanOrEqual(inset);
    },
  );

  it("Done in the footer commits the calendar's draft (the real commit, not a stand-in)", () => {
    const chosen = jest.fn();
    const when = tomorrowAt19();
    const root = renderPicker(flowFor(when, chosen));
    const done = hostByTestID(root, "schedule-calendar-done")[0];
    expect(done.props.accessibilityState).toEqual({ disabled: false });
    TestRenderer.act(() => { done.props.onPress(); });
    const ymd = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}-${String(when.getDate()).padStart(2, "0")}`;
    expect(chosen).toHaveBeenCalledTimes(1);
    expect(chosen).toHaveBeenCalledWith({ date: ymd, time: "19:00" });
  });
});
