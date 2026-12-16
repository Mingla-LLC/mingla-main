/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * #4882 — the Schedule button on a Likes tile opens ProposeDateTimeModal, an
 * older sheet than the card's own Schedule picker. It picked the day on the
 * shared calendar's single-date mode (zone in the bottom corner, the date line
 * against the edge) and the time on the phone's own clock dial. It now uses
 * the same picker as the card:
 *   - "Pick a Date" shows the shared date + time mode, inset from the panel
 *     edge; Done commits day and time together.
 *   - "Today" and "This Weekend" show the same four-column time grid with the
 *     zone on its "Time" heading; one tap picks the time.
 *   - No OS DateTimePicker is left in the sheet.
 *   - The times lie flat in the sheet's own scroll (half-hourly): a nested
 *     list inside a scrolling sheet never got the drag on Android (phone check).
 *   - "Today" offers only times still ahead; past the last slot it says so.
 *
 * Runs under app-mobile/jest.issue2774.render.cjs (`--maxWorkers=2` locally).
 * FAILS ON e41dbceb95: the calendar is mode "single", there is no time grid,
 * and the sheet still renders <DateTimePicker>.
 */
import React from "react";

const TestRenderer =
  // @ts-expect-error react-test-renderer ships without declarations here.
  require("react-test-renderer") as typeof import("react-test-renderer");

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });

let mockCalendarProps: Record<string, any> | null = null;
jest.mock("@mingla/calendar/CalendarField", () => ({
  CalendarEmbed: (p: Record<string, any>) => { mockCalendarProps = p; return null; },
}));
jest.mock("../../ui/BaseBottomSheet", () => {
  const R = jest.requireActual("react");
  return {
    BaseBottomSheet: (p: { children?: unknown; stickyFooter?: unknown }) =>
      R.createElement(R.Fragment, null, p.children, p.stickyFooter),
  };
});
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../TrackedTouchableOpacity", () => {
  const R = jest.requireActual("react");
  const { TouchableOpacity } = jest.requireActual("react-native");
  return { TrackedTouchableOpacity: (p: Record<string, unknown>) => R.createElement(TouchableOpacity, p) };
});
jest.mock("../../../hooks/useIsPlaceOpen", () => ({ useIsPlaceOpen: () => null }));
jest.mock("../../../utils/singleCardAvailability", () => ({
  checkSingleCardSchedulingAvailability: () => ({ isSafeToSchedule: true }),
  buildSingleCardNotSafeMessage: () => "",
}));
jest.mock("react-i18next", () => {
  const activity = require("../../../i18n/locales/en/activity.json");
  const nested = (obj: Record<string, unknown>, path: string): string | undefined => {
    const v = path.split(".").reduce<unknown>((acc, k) => (acc && typeof acc === "object" ? (acc as Record<string, unknown>)[k] : undefined), obj);
    return typeof v === "string" ? v : undefined;
  };
  const t = (key: string, o: Record<string, unknown> = {}) => {
    const [ns, leaf] = key.includes(":") ? key.split(":") : ["common", key];
    if (ns === "activity") return nested(activity, leaf) ?? key;
    return (o.defaultValue as string | undefined) ?? key;
  };
  return { useTranslation: () => ({ t, i18n: { language: "en" } }), initReactI18next: {} };
});

const ProposeDateTimeModal = require("../ProposeDateTimeModal").default as typeof import("../ProposeDateTimeModal").default;
const { firstOpenSlotToday } = require("../ProposeDateTimeModal") as typeof import("../ProposeDateTimeModal");
const { futureDateTimeBounds } = require("../../calendar/explorerInlineCalendar") as typeof import("../../calendar/explorerInlineCalendar");
const { Text, TouchableOpacity } = require("react-native");

const card = { id: "frankies", title: "Frankie's of Raleigh", openingHours: null };

function mount() {
  let root: ReturnType<typeof TestRenderer.create> | null = null;
  TestRenderer.act(() => {
    root = TestRenderer.create(
      <ProposeDateTimeModal visible onClose={() => undefined} card={card} onProposeDateTime={() => undefined} />,
    );
  });
  return root as unknown as ReturnType<typeof TestRenderer.create>;
}

const textOf = (node: any): string =>
  node.findAllByType(Text).map((n: any) => [].concat(n.props.children).join("")).join(" ");

function press(root: any, label: string) {
  const btn = root.root.findAll((n: any) => n.type === TouchableOpacity && textOf(n).trim() === label)[0];
  if (!btn) throw new Error(`no button "${label}"`);
  TestRenderer.act(() => btn.props.onPress());
}

beforeEach(() => { mockCalendarProps = null; });
afterEach(() => { jest.useRealTimers(); });

/** Pin the clock to a local time today (fake timers also fake Date). */
function at(h: number, m: number, sec = 0) {
  jest.useFakeTimers({ now: new Date(2026, 11, 14, h, m, sec, 0), doNotFake: ["nextTick", "setImmediate"] });
}

const slotIds = (grid: any): string[] =>
  grid.findAll((n: any) => typeof n.props.testID === "string" && /-slot-\d\d:\d\d$/.test(n.props.testID) && typeof n.props.onPress === "function")
    .map((n: any) => n.props.testID.slice(-5));

test("Pick a Date opens the shared date + time picker, inset from the panel edge", () => {
  const root = mount();
  press(root, "Pick a Date");
  expect(mockCalendarProps?.mode).toBe("datetime");
  expect(mockCalendarProps?.timeStepMinutes).toBe(30);
  // The sheet scrolls as a whole; a nested time list never gets the drag on Android.
  expect(mockCalendarProps?.timeListScrolls).toBe(false);
  const body = root.root.findByProps({ testID: "propose-date-picker-body" });
  const style = Object.assign({}, ...[].concat(body.props.style));
  expect(style.paddingHorizontal).toBeGreaterThanOrEqual(14);
});

test("Done on the date + time picker sets both, and the summary names them", () => {
  const root = mount();
  press(root, "Pick a Date");
  TestRenderer.act(() => mockCalendarProps!.onChange({ date: "2026-12-17", time: "19:30" }));
  expect(root.root.findAllByProps({ testID: "propose-date-inline-picker" })).toHaveLength(0);
  expect(textOf(root.root)).toContain("Dec 17 at 7:30 PM");
});

test("Today shows the four-column time grid with the zone on its heading; one tap picks", () => {
  at(10, 5);
  const root = mount();
  press(root, "Today");
  const grid = root.root.findByProps({ testID: "propose-time-grid" });
  expect(textOf(grid)).toMatch(/Time/);
  expect(grid.findAllByProps({ testID: "propose-time-grid-tz" }).length).toBeGreaterThan(0);
  expect(grid.findAll((n: any) => n.type === require("react-native").ScrollView)).toHaveLength(0);
  const slot = grid.findAll((n: any) => n.props.testID === "propose-time-grid-slot-18:30" && typeof n.props.onPress === "function")[0];
  TestRenderer.act(() => slot.props.onPress());
  expect(root.root.findAllByProps({ testID: "propose-time-inline-picker" })).toHaveLength(0);
  expect(textOf(root.root)).toContain("Today at 6:30 PM");
});

test("the first open slot today rounds up to the step and never goes back", () => {
  expect(firstOpenSlotToday(new Date(2026, 11, 14, 18, 41), 30)).toBe("19:00");
  expect(firstOpenSlotToday(new Date(2026, 11, 14, 18, 30, 0), 30)).toBe("18:30");
  expect(firstOpenSlotToday(new Date(2026, 11, 14, 18, 30, 1), 30)).toBe("19:00");
  expect(firstOpenSlotToday(new Date(2026, 11, 14, 0, 0, 0), 30)).toBe("00:00");
  expect(firstOpenSlotToday(new Date(2026, 11, 14, 23, 31), 30)).toBe("24:00");
});

test("Today hides times that have already passed", () => {
  at(18, 41);
  const root = mount();
  press(root, "Today");
  const slots = slotIds(root.root.findByProps({ testID: "propose-time-grid" }));
  expect(slots[0]).toBe("19:00");
  expect(slots).not.toContain("18:30");
  expect(slots).not.toContain("00:00");
  expect(slots[slots.length - 1]).toBe("23:30");
});

test("late at night Today says no times are left instead of an empty grid", () => {
  at(23, 45);
  const root = mount();
  press(root, "Today");
  const grid = root.root.findByProps({ testID: "propose-time-grid" });
  expect(slotIds(grid)).toHaveLength(0);
  expect(textOf(grid)).toContain("No times left today. Pick a date instead.");
});

test("This Weekend still offers the whole day (the day is never today)", () => {
  at(18, 41);
  const root = mount();
  press(root, "This Weekend");
  const day = root.root.findAll((n: any) => n.type === TouchableOpacity && /Saturday|Sat/.test(textOf(n)))[0];
  if (!day) throw new Error("no Saturday button");
  TestRenderer.act(() => day.props.onPress());
  const slots = slotIds(root.root.findByProps({ testID: "propose-time-grid" }));
  expect(slots[0]).toBe("00:00");
});

test("no OS DateTimePicker is left in the sheet", () => {
  const fs = require("fs");
  const path = require("path");
  const src = fs.readFileSync(path.join(__dirname, "../ProposeDateTimeModal.tsx"), "utf8");
  expect(src).not.toMatch(/<DateTimePicker\b/);
  expect(src).not.toMatch(/@react-native-community\/datetimepicker/);
});

// #4523: Pick a Date with today selected offered 00:00 at 1:10 PM (iOS live check, 15 Dec 2026).
test("Pick a Date on today offers only the times still ahead", () => {
  at(13, 10);
  const root = mount();
  press(root, "Pick a Date");
  expect(mockCalendarProps?.min).toBe("2026-12-14");
  expect(mockCalendarProps?.minTime).toBe("13:30");
});

test("after today's last slot, Pick a Date starts tomorrow with every time open", () => {
  at(23, 45);
  const root = mount();
  press(root, "Pick a Date");
  expect(mockCalendarProps?.min).toBe("2026-12-15");
  expect(mockCalendarProps?.minTime).toBeUndefined();
});

test("futureDateTimeBounds rolls over month and year ends", () => {
  expect(futureDateTimeBounds(new Date(2026, 11, 31, 23, 59), 15)).toEqual({ min: "2027-01-01", minTime: undefined });
  expect(futureDateTimeBounds(new Date(2026, 11, 31, 9, 0, 0), 15)).toEqual({ min: "2026-12-31", minTime: "09:00" });
});
