/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4832 rework 8 (D2) — the card's Schedule button never opened the date picker
 * on iOS (main too), and on this branch every tap logged `[native-surface]
 * unmounted while presented sheet:…`.
 *
 * The picker lived in ActionButtons, inside the card's sheet. On iOS the card
 * steps aside while a child window is up (one presented window at a time), and
 * stepping aside unmounts the sheet's content: the bar, the picker it had just
 * opened, and the bar's scheduling state. The Schedule flow is now one owner
 * (useCardScheduleFlow) that the card holds, and its picker is the card
 * sheet's SIBLING (SchedulePickerSheet), like the share and browser surfaces.
 *
 * The harness below is the exact shape ExpandedCardModal uses: the root sheet
 * is `visible && !isSchedulePickerOpen` (iOS), the bar is in it, the picker is
 * beside it. Pick a date, and the card is scheduled even though the bar that
 * opened the picker was unmounted the whole time.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON 4738b923e0: there is no card-owned flow; the picker and the
 * scheduling went with the unmounted bar.
 */
import React from "react";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

const mockAddEntry = jest.fn(async () => ({ duration_minutes: 60 }));
let mockCalendarProps: Record<string, any> | null = null;
jest.mock("@mingla/calendar/CalendarField", () => ({
  CalendarEmbed: (p: Record<string, any>) => { mockCalendarProps = p; return null; },
}));
jest.mock("../../../utils/singleCardAvailability", () => ({
  checkSingleCardSchedulingAvailability: () => ({ status: "open", isSafeToSchedule: true, timeLabel: "7pm" }),
  buildSingleCardNotSafeMessage: () => "",
}));
jest.mock("react-i18next", () => {
  const cards = require("../../../i18n/locales/en/cards.json");
  const interpolate = (value: string, o: Record<string, unknown> = {}) =>
    String(value).replace(/{{\s*(\w+)\s*}}/g, (_m: string, k: string) => (k in o ? String(o[k]) : `{{${k}}}`));
  const details = require("../../../i18n/locales/en/expanded_details.json");
  const nested = (obj: Record<string, unknown>, path: string): string | undefined => {
    const v = path.split(".").reduce<unknown>((acc, k) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[k] : undefined), obj);
    return typeof v === "string" ? v : undefined;
  };
  const t = (key: string, o: Record<string, unknown> = {}) => {
    const [ns, leafRaw] = key.includes(":") ? key.split(":") : ["cards", key];
    const leaf = leafRaw;
    if (ns === "expanded_details") return interpolate(nested(details, leaf) ?? (o.defaultValue as string | undefined) ?? key, o);
    const plural = typeof o.count === "number" ? `${leaf}_${o.count === 1 ? "one" : "other"}` : leaf;
    return interpolate(cards[plural] ?? cards[leaf] ?? (o.defaultValue as string | undefined) ?? key, o);
  };
  return { useTranslation: () => ({ t, i18n: { language: "en" } }), initReactI18next: {} };
});
jest.mock("expo-image", () => {
  const R = jest.requireActual("react");
  return { Image: (p: Record<string, unknown>) => R.createElement("ExpoImage", p) };
});
jest.mock("@mingla/offering-rendering", () => {
  const R = jest.requireActual("react");
  return { EventCoverMedia: (p: Record<string, unknown>) => R.createElement("EventCoverMedia", p) };
});
// BaseBottomSheet as RN Modal behaves: children only while visible. It also
// records the invariant #4832 guards: a sheet unmounted while presented.
const mockSheets: Record<string, { visible: boolean }> = {};
const mockUnmountedWhilePresented: string[] = [];
jest.mock("../../ui/BaseBottomSheet", () => {
  const R = jest.requireActual("react");
  return {
    BaseBottomSheet: (p: { children?: React.ReactNode; visible?: boolean; accessibilityLabel?: string; stickyFooter?: React.ReactNode }) => {
      const name = p.accessibilityLabel ?? "sheet";
      mockSheets[name] = { visible: p.visible === true };
      const visibleRef = R.useRef(p.visible === true);
      visibleRef.current = p.visible === true;
      R.useEffect(() => () => { if (visibleRef.current) mockUnmountedWhilePresented.push(name); }, []);
      return p.visible ? R.createElement(R.Fragment, null, p.children, p.stickyFooter) : null;
    },
  };
});
jest.mock("react-native-reanimated", () => {
  const R = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    __esModule: true,
    default: { View: (p: Record<string, unknown>) => R.createElement(View, p) },
    useAnimatedStyle: (fn: () => Record<string, unknown>) => fn(),
    // A visible marker, so a test can tell an animated height from a drawn one.
    withTiming: (v: unknown) => ({ __timing: v }),
  };
});
jest.mock("../../../utils/breadcrumbs", () => ({ breadcrumbs: { add: jest.fn(), tap: jest.fn() } }));
jest.mock("../../../services/currencyService", () => ({ convertBetween: (a: number) => a, getServableRate: () => null }));
jest.mock("../../../services/countryCurrencyService", () => ({ currencySymbolMap: { USD: "$", NGN: "₦" } }));
jest.mock("../../../utils/localeUtils", () => ({ getUserLocale: () => "en-US" }));
jest.mock("../../../services/mixpanelService", () => ({ mixpanelService: new Proxy({}, { get: () => jest.fn() }) }));
jest.mock("../../../services/savedCardsService", () => ({ savedCardsService: {} }));
jest.mock("../../../services/calendarService", () => ({ CalendarService: { addEntryFromSavedCard: (...args: unknown[]) => mockAddEntry(...args) } }));
jest.mock("@/src/services/deviceCalendarService", () => ({ DeviceCalendarService: { createEventFromCard: () => ({}), addEventToDeviceCalendar: async () => "evt" } }), { virtual: true });
jest.mock("../../../store/appStore", () => ({
  useAppStore: (sel?: (s: { user: { id: string } }) => unknown) => (typeof sel === "function" ? sel({ user: { id: "u1" } }) : { user: { id: "u1" } }),
}));
jest.mock("../../../hooks/useCalendarEntries", () => ({ useCalendarEntries: () => ({ data: mockCalendarEntries }) }));
jest.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: jest.fn(), setQueryData: jest.fn() }) }));
jest.mock("@react-native-community/datetimepicker", () => () => null);
jest.mock("expo-haptics", () => ({ impactAsync: jest.fn(), notificationAsync: jest.fn(), ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }));
jest.mock("expo-calendar", () => ({}), { virtual: true });
jest.mock("../../ui/Toast", () => ({ toastManager: { show: jest.fn(), success: jest.fn(), error: jest.fn() } }));

jest.mock("../../../../../packages/card-identity/phone.mjs", () => ({
  dialablePhone: (phone: string | null) => (phone ? { tel: phone, display: phone } : null),
}));
jest.mock("../../InAppBrowserProvider", () => ({ useOpenInMingla: () => jest.fn() }));
jest.mock("../../../hooks/useIsPlaceOpen", () => ({ useIsPlaceOpen: () => null }));

import * as fs from "fs";
import * as path from "path";

let mockCalendarEntries: unknown[] = [];

const actionButtons = require("../ActionButtons");
const ActionButtons = actionButtons.default;
const { SchedulePickerSheet, useCardScheduleFlow } = actionButtons;

type Node = import("react-test-renderer").ReactTestInstance;
const CARD = { id: "p1", title: "Lantern Room", category: "Restaurant", images: [], image: "" };

/** ExpandedCardModal's shape (iOS): the root sheet steps aside while the picker is up. */
function CardShape({ onScheduleSuccess }: { onScheduleSuccess: () => void }): React.ReactElement {
  const flow = useCardScheduleFlow();
  const isSchedulePickerOpen = flow.pickerVisible;
  const { BaseBottomSheet } = require("../../ui/BaseBottomSheet");
  return React.createElement(React.Fragment, null,
    React.createElement(BaseBottomSheet, { visible: !isSchedulePickerOpen, accessibilityLabel: "card" },
      React.createElement(ActionButtons, {
        variant: "pinned", card: CARD, onSave: () => undefined, onShare: () => undefined, shareLabel: "Share", reserve: null,
        scheduleFlow: flow, onScheduleSuccess,
      })),
    React.createElement(SchedulePickerSheet, { flow }));
}

describe("#4832 rework 8 (D2): Schedule opens the date picker from an opened card", () => {
  beforeEach(() => {
    for (const k of Object.keys(mockSheets)) delete mockSheets[k];
    mockUnmountedWhilePresented.length = 0;
    mockCalendarProps = null;
    mockAddEntry.mockClear();
    mockCalendarEntries = [];
  });

  it("tap Schedule: the card steps aside, the picker opens beside it and stays up; picking a date schedules and closes", async () => {
    const onScheduleSuccess = jest.fn();
    let root: import("react-test-renderer").ReactTestRenderer | null = null;
    TestRenderer.act(() => { root = TestRenderer.create(React.createElement(CardShape, { onScheduleSuccess })); });
    const r = root as unknown as import("react-test-renderer").ReactTestRenderer;
    const schedule = r.root.find((n: Node) => n.props?.logId === "schedule" && typeof n.props?.onPress === "function");
    TestRenderer.act(() => { schedule.props.onPress(); });

    // The bar (inside the card's sheet) is gone; the picker is up, beside it.
    expect(mockSheets.card.visible).toBe(false);
    expect(r.root.findAll((n: Node) => n.props?.logId === "schedule")).toHaveLength(0);
    const picker = Object.keys(mockSheets).find((name) => name !== "card");
    expect(picker).toBeDefined();
    expect(mockSheets[picker as string].visible).toBe(true);
    expect(mockCalendarProps).not.toBeNull();
    expect(mockUnmountedWhilePresented).toEqual([]);

    // Pick tomorrow 19:00: the picker closes, the card comes back, the entry is written.
    const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
    const ymd = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, "0")}-${String(tomorrow.getDate()).padStart(2, "0")}`;
    await TestRenderer.act(async () => { (mockCalendarProps as Record<string, any>).onChange({ date: ymd, time: "19:00" }); });
    expect(mockSheets.card.visible).toBe(true);
    expect(mockAddEntry).toHaveBeenCalledTimes(1);
    expect(onScheduleSuccess).toHaveBeenCalledTimes(1);
    expect(mockUnmountedWhilePresented).toEqual([]);
    TestRenderer.act(() => r.unmount());
  });

  it("Cancel closes the picker and brings the card back; Schedule opens it again", () => {
    let root: import("react-test-renderer").ReactTestRenderer | null = null;
    TestRenderer.act(() => { root = TestRenderer.create(React.createElement(CardShape, { onScheduleSuccess: () => undefined })); });
    const r = root as unknown as import("react-test-renderer").ReactTestRenderer;
    const tapSchedule = () => r.root.find((n: Node) => n.props?.logId === "schedule" && typeof n.props?.onPress === "function").props.onPress();
    TestRenderer.act(() => { tapSchedule(); });
    expect(mockSheets.card.visible).toBe(false);
    TestRenderer.act(() => { (mockCalendarProps as Record<string, any>).onCancel(); });
    expect(mockSheets.card.visible).toBe(true);
    TestRenderer.act(() => { tapSchedule(); });
    expect(mockSheets.card.visible).toBe(false);
    expect(mockUnmountedWhilePresented).toEqual([]);
    TestRenderer.act(() => r.unmount());
  });

  it("ExpandedCardModal owns the flow, gives it to both bars, and draws the picker beside its root sheet", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "../../ExpandedCardModal.tsx"), "utf8");
    expect(src).toMatch(/const scheduleFlow = useCardScheduleFlow\(\);/);
    expect(src).toMatch(/const isSchedulePickerOpen = Platform\.OS === 'ios' && scheduleFlow\.pickerVisible;/);
    expect((src.match(/scheduleFlow=\{scheduleFlow\}/g) ?? []).length).toBe(2);
    const rootClose = src.indexOf("</BaseBottomSheet>\n\n      {/* ORCH-1072");
    const picker = src.indexOf("<SchedulePickerSheet flow={scheduleFlow} />");
    expect(rootClose).toBeGreaterThan(-1);
    expect(picker).toBeGreaterThan(rootClose);
    expect(src).not.toMatch(/onSchedulePickerModalVisibilityChange/);
  });
});
