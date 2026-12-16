/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4882 — two Explorer bugs left over from #4832.
 *
 * 1. Rescheduling a plan opened from the Calendar added a SECOND plan. The
 *    Calendar opens a plan's card under the calendar ENTRY's id
 *    (CalendarTab `source.id = entry.id`), so Schedule did not see the card as
 *    scheduled and inserted a new entry keyed on that id; the unique pending
 *    index is keyed on card_id, so it never caught it. Schedule from the
 *    Calendar now moves the entry it was opened from (updateEntry), and never
 *    inserts.
 * 2. Share stayed "busy" for screen readers after a share. The Share buttons
 *    set `accessibilityState` to `undefined` when not busy; Android keeps the
 *    last native busy flag when the prop is removed. The state is now always
 *    an explicit `{ disabled, busy }`.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON 8006f182fe: test 1 sees addEntryFromSavedCard called and
 * updateEntry never called; test 3 finds `: undefined` accessibility states.
 */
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
const mockUpdateEntry = jest.fn(async (_id: string, _u: string, updates: { scheduled_at: string }) => ({ id: "entry-1", scheduled_at: updates.scheduled_at, duration_minutes: 90, device_calendar_event_id: "dev-1" }));
const mockUpdateDeviceEvent = jest.fn(async () => undefined);
jest.mock("../../../services/calendarService", () => ({ CalendarService: { addEntryFromSavedCard: (...args: unknown[]) => mockAddEntry(...args), updateEntry: (...args: unknown[]) => (mockUpdateEntry as any)(...args) } }));
jest.mock("@/src/services/deviceCalendarService", () => ({ DeviceCalendarService: { createEventFromCard: () => ({}), addEventToDeviceCalendar: async () => "evt", updateEventOnDeviceCalendar: (...args: unknown[]) => (mockUpdateDeviceEvent as any)(...args) } }), { virtual: true });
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
const CARD_FROM_CALENDAR = { id: "entry-1", title: "Lantern Room", category: "Restaurant", images: [], image: "" };
const CARD = { id: "p1", title: "Lantern Room", category: "Restaurant", images: [], image: "" };

/** ExpandedCardModal's shape (iOS): the root sheet steps aside while the picker is up. */
function CardShape({ onScheduleSuccess, card = CARD }: { onScheduleSuccess: () => void; card?: typeof CARD }): React.ReactElement {
  const flow = useCardScheduleFlow();
  const isSchedulePickerOpen = flow.pickerVisible;
  const { BaseBottomSheet } = require("../../ui/BaseBottomSheet");
  return React.createElement(React.Fragment, null,
    React.createElement(BaseBottomSheet, { visible: !isSchedulePickerOpen, accessibilityLabel: "card" },
      React.createElement(ActionButtons, {
        variant: "pinned", card, isSaved: true, onSave: () => undefined, onShare: () => undefined, shareLabel: "Share", reserve: null,
        scheduleFlow: flow, onScheduleSuccess,
      })),
    React.createElement(SchedulePickerSheet, { flow }));
}


function tomorrowYmd(): string {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

describe("#4882: Schedule from a Calendar plan moves it; Share never stays busy", () => {
  beforeEach(() => {
    for (const k of Object.keys(mockSheets)) delete mockSheets[k];
    mockUnmountedWhilePresented.length = 0;
    mockCalendarProps = null;
    mockAddEntry.mockClear();
    mockUpdateEntry.mockClear();
    mockUpdateDeviceEvent.mockClear();
    mockCalendarEntries = [];
  });

  it("a card opened from the Calendar (id = entry id): Schedule moves that entry and adds no second plan", async () => {
    mockCalendarEntries = [
      { id: "entry-1", card_id: "p1", card_data: { id: "p1" }, status: "pending", archived_at: null, scheduled_at: "2026-12-14T19:00:00Z" },
    ];
    const onScheduleSuccess = jest.fn();
    let root: import("react-test-renderer").ReactTestRenderer | null = null;
    TestRenderer.act(() => { root = TestRenderer.create(React.createElement(CardShape, { onScheduleSuccess, card: CARD_FROM_CALENDAR })); });
    const r = root as unknown as import("react-test-renderer").ReactTestRenderer;
    const schedule = r.root.find((n: Node) => n.props?.logId === "schedule" && typeof n.props?.onPress === "function");
    TestRenderer.act(() => { schedule.props.onPress(); });
    await TestRenderer.act(async () => { (mockCalendarProps as Record<string, any>).onChange({ date: tomorrowYmd(), time: "19:00" }); });

    expect(mockAddEntry).not.toHaveBeenCalled();
    expect(mockUpdateEntry).toHaveBeenCalledTimes(1);
    const [entryId, userId, updates] = mockUpdateEntry.mock.calls[0] as unknown as [string, string, { scheduled_at: string }];
    expect(entryId).toBe("entry-1");
    expect(userId).toBe("u1");
    expect(new Date(updates.scheduled_at).getHours()).toBe(19);
    // The device calendar event moves with it rather than a second one being added.
    expect(mockUpdateDeviceEvent).toHaveBeenCalledTimes(1);
    expect((mockUpdateDeviceEvent.mock.calls[0] as unknown[])[0]).toBe("dev-1");
    expect(onScheduleSuccess).toHaveBeenCalledTimes(1);
    TestRenderer.act(() => r.unmount());
  });

  it("a deck or saved card (not opened from the Calendar) still adds a new plan", async () => {
    let root: import("react-test-renderer").ReactTestRenderer | null = null;
    TestRenderer.act(() => { root = TestRenderer.create(React.createElement(CardShape, { onScheduleSuccess: () => undefined })); });
    const r = root as unknown as import("react-test-renderer").ReactTestRenderer;
    const schedule = r.root.find((n: Node) => n.props?.logId === "schedule" && typeof n.props?.onPress === "function");
    TestRenderer.act(() => { schedule.props.onPress(); });
    await TestRenderer.act(async () => { (mockCalendarProps as Record<string, any>).onChange({ date: tomorrowYmd(), time: "19:00" }); });
    expect(mockAddEntry).toHaveBeenCalledTimes(1);
    expect(mockUpdateEntry).not.toHaveBeenCalled();
    TestRenderer.act(() => r.unmount());
  });

  it("every Share button sends an explicit accessibility state, never undefined, so Android clears busy", () => {
    const files = [
      "../ActionButtons.tsx",
      "../../deckCardPlate.tsx",
      "../EventDetailLayout.tsx",
    ];
    for (const rel of files) {
      const src = fs.readFileSync(path.resolve(__dirname, rel), "utf8");
      expect(src).not.toMatch(/accessibilityState=\{shareBusy \?[^}]*\} : undefined\}/);
      expect(src).toMatch(/accessibilityState=\{\{ disabled: shareBusy, busy: shareBusy \}\}/);
    }
  });

  it("after a share ends, the Share button reports busy: false (not a missing state)", () => {
    const render = (shareBusy: boolean) => React.createElement(ActionButtons, {
      variant: "pinned", card: CARD, onSave: () => undefined, onShare: () => undefined, shareLabel: "Share", reserve: null, shareBusy,
    });
    let root: import("react-test-renderer").ReactTestRenderer | null = null;
    TestRenderer.act(() => { root = TestRenderer.create(render(true)); });
    const r = root as unknown as import("react-test-renderer").ReactTestRenderer;
    const share = () => r.root.find((n: Node) => n.props?.logId === "share" && typeof n.props?.onPress === "function");
    expect(share().props.accessibilityState).toEqual({ disabled: true, busy: true });
    TestRenderer.act(() => { r.update(render(false)); });
    expect(share().props.accessibilityState).toEqual({ disabled: false, busy: false });
    TestRenderer.act(() => r.unmount());
  });

  it("#4523: the schedule picker never offers a time that has passed today", () => {
    jest.useFakeTimers({ now: new Date(2026, 11, 15, 13, 7, 0, 0), doNotFake: ["nextTick", "setImmediate"] });
    try {
      let root: import("react-test-renderer").ReactTestRenderer | null = null;
      TestRenderer.act(() => { root = TestRenderer.create(React.createElement(CardShape, { onScheduleSuccess: () => undefined })); });
      const r = root as unknown as import("react-test-renderer").ReactTestRenderer;
      const schedule = r.root.find((n: Node) => n.props?.logId === "schedule" && typeof n.props?.onPress === "function");
      TestRenderer.act(() => { schedule.props.onPress(); });
      const props = mockCalendarProps as Record<string, any>;
      expect(props.min).toBe("2026-12-15");
      expect(props.minTime).toBe("13:15");
      TestRenderer.act(() => r.unmount());
    } finally {
      jest.useRealTimers();
    }
  });
});
