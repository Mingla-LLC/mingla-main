/**
 * #5023 — the City report tile, screen and wizard card against mocked RPCs, light and dark.
 *
 *   T   tile: busy, lighter, clear, first scan, off/online = nothing, error with retry, dates, venue
 *   S   screen: one night, event sheet with sources, hide and bring back, filters, first scan,
 *       error, offline, no location, closed, dates, compare, venue tabs, wide desktop
 *   W   wizard card: needs a place and a date, waits, asks for three dates at most, never blocks
 *
 * FAILS-ON-REVERT (run): drop the `off` line in tileFace, the https check in openCityReportLink or
 * the wizard wait, and T4, S3 or W2 goes red.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// React Query never polls on a server, and it calls a place without `window` a server.
(globalThis as { window?: unknown }).window ??= globalThis;

type Node = { props: Record<string, unknown>; children: Array<Node | string>; type: unknown };
type Renderer = { root: { findAll: (f: (n: Node) => boolean) => Node[] }; update: (n: React.ReactElement) => void; unmount: () => void };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const TestRenderer = require("react-test-renderer") as {
  create: (node: React.ReactElement) => Renderer;
  act: (fn: () => Promise<void> | void) => Promise<void>;
};
const { act } = TestRenderer;

const rpc = jest.fn<(name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>();
const push = jest.fn();
const openExternal = jest.fn();
let scheme: "light" | "dark" = "dark";
let wide = false;
let online = true;

jest.mock("../../../constants/platformUrl", () => ({ MINGLA_BUSINESS_WEB_URL: "https://host.example" }));
jest.mock("../../../context/AuthContext", () => ({ useAuth: () => ({ isAuthReady: true }) }));
jest.mock("../../../services/supabase", () => ({
  supabase: { rpc: (name: string, args: Record<string, unknown>) => rpc(name, args) },
}));
jest.mock("../../../services/guestFunnelLink", () => ({ openExternal: (url: string) => openExternal(url) }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push }) }));
jest.mock("../../../hooks/useHostTheme", () => {
  const actual = jest.requireActual("../../../hooks/useHostTheme") as typeof import("../../../hooks/useHostTheme");
  return { ...actual, useHostShellTheme: () => (scheme === "light" ? actual.LIGHT_THEME : actual.DARK_THEME) };
});
jest.mock("../../../hooks/useResponsiveLayout", () => ({ useResponsiveLayout: () => ({ isWideDesktop: wide, isWeb: wide }) }));
jest.mock("../../ui/useShareNetworkState", () => ({ useShareNetworkState: () => online }));
jest.mock("../../../wrappers/SmartScrollView", () => {
  const { View } = require("react-native");
  return { ScrollView: ({ children }: { children: React.ReactNode }) => <View testID="scroll">{children}</View> };
});
jest.mock("../../ui/DesktopCanvas", () => {
  const { View } = require("react-native");
  return {
    DesktopColumns: ({ main, aside }: { main: React.ReactNode; aside: React.ReactNode }) => (
      <View testID="columns"><View testID="main">{main}</View><View testID="aside">{aside}</View></View>
    ),
  };
});
jest.mock("../../ui/Icon", () => ({ Icon: () => null }));
jest.mock("../../ui/Skeleton", () => ({ Skeleton: () => null }));
jest.mock("../../ui/Sheet", () => {
  const { View } = require("react-native");
  return {
    Sheet: (props: { visible: boolean; children: React.ReactNode; testID?: string }) =>
      props.visible ? <View testID={props.testID}>{props.children}</View> : null,
  };
});
jest.mock("../../ui/Toast", () => {
  const { Text } = require("react-native");
  return { Toast: (props: { visible: boolean; message: string }) => (props.visible ? <Text testID="toast">{props.message}</Text> : null) };
});
jest.mock("../../venue/insights/CompetitorWatchSection", () => {
  const { Text } = require("react-native");
  return { CompetitorWatchSection: (props: { venueListingId: string }) => <Text>{`watch:${props.venueListingId}`}</Text> };
});
jest.mock("react-native-svg", () => {
  const { View } = require("react-native");
  const Part = (props: { children?: React.ReactNode }) => <View {...props}>{props.children}</View>;
  return { __esModule: true, default: Part, Defs: Part, LinearGradient: Part, RadialGradient: Part, Stop: Part, Path: Part, Rect: Part };
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AccessibilityInfo, Linking, StyleSheet } from "react-native";
import { DARK_THEME, LIGHT_THEME } from "../../../hooks/useHostTheme";
import { cityReportPollInterval } from "../../../hooks/useCityReport";
import { decodeCityReport } from "../../../services/cityReportService";
import { CityReportScreen, type CityReportScreenProps } from "../CityReportScreen";
import { CityReportTile } from "../CityReportTile";
import { openCityReportLink } from "../cityReportParts";
import { CityReportWizardCard, WIZARD_DEBOUNCE_MS } from "../CityReportWizardCard";
import { ARENA, BUSY, DAYTIME, FRIDAY, LOUNGE, MINGLA, NOW, THEATRE, wireDate, wireItem, wireReport } from "./cityReportFixtures";

const textOf = (node: Node | string): string => (typeof node === "string" ? node : node.children.map(textOf).join(" "));
let tree: Renderer | null = null;
let client: QueryClient;
const all = (): string => (tree === null ? "" : textOf(tree.root as unknown as Node));
const byId = (id: string): Node[] => tree?.root.findAll((n) => n.props.testID === id) ?? [];
const pressable = (match: (n: Node) => boolean): Node => {
  const hit = tree?.root.findAll((n) => typeof n.props.onPress === "function" && match(n))[0];
  if (hit === undefined) throw new Error(`nothing to press in: ${all()}`);
  return hit;
};
const press = async (match: string | ((n: Node) => boolean)): Promise<void> => {
  const node = pressable(typeof match === "function" ? match : (n) => n.props.testID === match || n.props.accessibilityLabel === match);
  await act(() => (node.props.onPress as () => void)());
  await settle();
};
/** Every page opened outside Mingla, whichever platform opened it. */
const linking = Linking as unknown as { openURL: unknown };
const openURL = jest.fn(async (_url: string) => true);
const opened = (): unknown[] => [...openExternal.mock.calls, ...openURL.mock.calls].map((call) => (call as unknown[])[0]);
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); jest.advanceTimersByTime(1); });
};
const answer = (over: Record<string, unknown> = {}): void => {
  rpc.mockImplementation(async (name) => ({ data: name === "city_report_read" ? wireReport(over) : true, error: null }));
};
const night = (events: unknown[], over: Record<string, unknown> = {}, date: Record<string, unknown> = {}): void =>
  answer({ dates: [wireDate(FRIDAY, events, date)], ...over });
const mount = async (node: React.ReactElement): Promise<void> => {
  await act(() => {
    tree = TestRenderer.create(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  });
  await settle();
};
const tile = (kind: "event" | "rsvp" | "experience" | "venue" = "event") => mount(<CityReportTile kind={kind} id="offer" brandId="brand" />);
const onBack = jest.fn();
const onEditTime = jest.fn();
const onPromote = jest.fn();
const screen = (over: Partial<CityReportScreenProps> = {}) =>
  mount(<CityReportScreen kind="event" id="offer" brandId="brand" onBack={onBack} onEditTime={onEditTime} onPromote={onPromote} {...over} />);

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ["setImmediate", "nextTick", "queueMicrotask", "performance"] });
  jest.clearAllMocks();
  linking.openURL = openURL;
  (AccessibilityInfo as unknown as { announceForAccessibility: unknown }).announceForAccessibility = jest.fn();
  scheme = "dark"; wide = false; online = true;
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 1, gcTime: Infinity } } });
  answer();
});
afterEach(async () => {
  await act(() => tree?.unmount());
  tree = null;
  client.clear();
  jest.useRealTimers();
});

describe("tile", () => {
  test("T1 a busy night: the answer, the curve in words, and the way in", async () => {
    await tile();
    expect(all()).toContain("A busy night around you");
    expect(all()).toContain("4 other events, led by Arena Headliner");
    expect(all()).toContain("You, 9 PM");
    const button = byId("city-report-tile").find((n) => n.props.accessibilityRole === "button");
    expect(button?.props.accessibilityLabel).toContain("Other events start: 1 around 7 PM, 1 around 8 PM, 2 around 10 PM. You start at 9 PM.");
    await press("city-report-tile");
    expect(push).toHaveBeenCalledWith("/city-report/event/offer?brand=brand");
  });
  test("T2 lighter and clear", async () => {
    night([LOUNGE]);
    await tile("rsvp");
    expect(all()).toContain("A lighter night around you");
    await act(() => tree?.unmount());
    client.clear();
    night([]);
    await tile();
    expect(all()).toContain("A clear night so far");
    expect(all()).toContain("We found nothing else on.");
  });
  test("T3 a first scan never says clear", async () => {
    night([MINGLA], { state: "first_scan", checked_at: null });
    await tile();
    expect(all()).toContain("You are the first host here");
    expect(all()).toContain("1 event on Mingla so far.");
  });
  test.each(["off", "online", "no_location"])("T4 %s renders nothing", async (state) => {
    // Dates on purpose: the state alone must keep the tile away.
    answer({ state });
    await tile();
    expect(all().trim()).toBe("");
    expect(byId("city-report-tile")).toHaveLength(0);
  });
  test("T5 a failed read says so and offers a retry; a refused one stays quiet", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    await tile();
    for (let i = 0; i < 4; i += 1) { await act(() => { jest.advanceTimersByTime(50); }); await settle(); }
    expect(all()).toContain("We could not load your City report.");
    expect(all()).not.toContain("clear");
    night([LOUNGE]);
    await press("city-report-tile-retry");
    expect(all()).toContain("A lighter night around you");
    await act(() => tree?.unmount());
    client.clear();
    rpc.mockResolvedValue({ data: null, error: { message: "no", code: "42501" } });
    await tile();
    expect(all().trim()).toBe("");
  });
  test("T6 an experience names its busiest date and opens the comparison", async () => {
    answer({ dates: [wireDate("2027-01-29", [LOUNGE]), wireDate(FRIDAY, BUSY)] });
    await tile("experience");
    expect(all()).toContain("Fri 22 Jan is your busiest date");
    await press("city-report-tile");
    expect(push).toHaveBeenCalledWith("/city-report/experience/offer?brand=brand&view=dates");
  });
  test("T7 a venue leads with the week", async () => {
    answer({ self: null, dates: [wireDate("2027-01-21", [], { start_time: null }), wireDate(FRIDAY, BUSY, { start_time: null })] });
    await tile("venue");
    expect(all()).toContain("Checked Monday. Mingla is live");
    expect(all()).toContain("Friday is the big night this week");
    expect(rpc).toHaveBeenCalledWith("city_report_read", expect.objectContaining({ p_offering_id: null, p_venue_id: "offer" }));
  });
  test("T8 light and dark paint from their own theme", async () => {
    for (const [name, theme] of [["light", LIGHT_THEME], ["dark", DARK_THEME]] as const) {
      scheme = name;
      await tile();
      const painted = byId("city-report-tile").map((n) => {
        const style = typeof n.props.style === "function" ? (n.props.style as (s: object) => object)({ pressed: false }) : n.props.style;
        return (StyleSheet.flatten(style as object) as { backgroundColor?: string } | undefined)?.backgroundColor;
      });
      expect(painted).toContain(theme.field);
      await act(() => tree?.unmount());
    }
    expect(LIGHT_THEME.field).not.toBe(DARK_THEME.field);
  });
});

describe("screen", () => {
  test("S1 the answer, the night, what to do, then the evidence", async () => {
    await screen();
    const text = all();
    for (const line of [
      "Fri 22 Jan in Raleigh. Checked Monday. Mingla is live",
      "A busy night. Two big shows start before you open.",
      "The night, hour by hour", "Bars fade where no end time is listed.",
      "Open at 10 PM to catch people leaving the shows.", "See if another date is quieter.",
      "New this week", "First seen on Monday",
      "Evening 5", "Same crowd 4", "Big draw 2", "Daytime 1",
      "Needs a check", "On Mingla", "Address hidden by host, Raleigh",
    ]) expect(text).toContain(line);
    expect(textOf(byId("city-report-timeline")[0])).not.toContain("Old Listing");
    await press("city-report-edit-time");
    expect(onEditTime).toHaveBeenCalledTimes(1);
  });
  test("S2 no edit rights: the advice stays, the button goes", async () => {
    await screen({ onEditTime: undefined });
    expect(all()).toContain("Open at 10 PM");
    expect(byId("city-report-edit-time")).toHaveLength(0);
  });
  test("S3 one event, its evidence, and what we checked", async () => {
    await screen();
    await press("city-report-row-w:arena");
    const sheet = textOf(byId("city-report-event-sheet")[0]);
    expect(sheet).toContain("it starts two hours before you open");
    expect(sheet).toContain("From $83");
    expect(sheet).toContain("Where we saw it");
    await press("Open Example Tickets, outside Mingla");
    expect(opened()).toEqual(["https://example.com/night"]);
    openCityReportLink({ name: "Not secure", url: "http://example.com/night" });
    openCityReportLink({ name: "Script", url: "javascript:alert(1)" });
    expect(opened()).toHaveLength(1);
    await press("city-report-event-close");
    expect(all()).not.toContain("Where we saw it");
    await press("city-report-sources");
    const sources = textOf(byId("city-report-sources-sheet")[0]);
    expect(sources).toContain("last checked Monday 18 January at 4 AM");
    expect(sources).toContain("Nothing for this date");
    expect(sources).toContain("1 event, live");
  });
  test("S4 hide, then bring back", async () => {
    let hidden = false;
    rpc.mockImplementation(async (name, args) => {
      if (name === "city_report_hide_item") { hidden = args.p_hidden === true; return { data: true, error: null }; }
      return {
        data: wireReport({
          dates: [wireDate(FRIDAY, hidden ? [LOUNGE] : [ARENA, LOUNGE])],
          hidden: hidden ? [{ key: "w:arena", title: "Arena Headliner" }] : [],
        }),
        error: null,
      };
    });
    await screen();
    await press("city-report-row-w:arena");
    await press("city-report-hide");
    expect(rpc).toHaveBeenCalledWith("city_report_hide_item", {
      p_brand_id: "brand", p_report_id: "50230000-0000-4000-8000-000000000001", p_item_key: "w:arena", p_hidden: true,
    });
    expect(all()).toContain("Hidden from your report");
    expect(all()).toContain("A lighter night. 1 other event found so far.");
    expect(all()).toContain("Bring back 1 hidden event");
    await press("city-report-bring-back");
    expect(all()).toContain("Arena Headliner");
    expect(byId("city-report-bring-back")).toHaveLength(0);
  });
  test("S5 a hide that fails says so and keeps the event", async () => {
    rpc.mockImplementation(async (name) => name === "city_report_read"
      ? { data: wireReport(), error: null } : { data: null, error: { message: "down" } });
    await screen();
    await press("city-report-row-w:arena");
    await press("city-report-hide");
    expect(all()).toContain("Couldn't hide this event. Try again.");
    expect(all()).toContain("Where we saw it");
  });
  test("S6 filters", async () => {
    night([LOUNGE]);
    await screen();
    await press("Big draw 0");
    expect(all()).toContain("Nothing found in this group.");
  });
  test("S7 first scan shows Mingla now and polls for the rest", async () => {
    night([MINGLA], { state: "first_scan", checked_at: null });
    await screen();
    expect(all()).toContain("You are the first host here");
    expect(all()).toContain("On Mingla that night");
    expect(all()).toContain("Checking other sites");
    const reads = rpc.mock.calls.length;
    night([LOUNGE]);
    await act(() => { jest.advanceTimersByTime(5_100); });
    await settle();
    expect(rpc.mock.calls.length).toBe(reads + 1);
    expect(all()).toContain("A lighter night");
    const checking = decodeCityReport(wireReport({ state: "first_scan" }));
    expect(cityReportPollInterval(checking, 0, 179_999)).toBe(5_000);
    expect(cityReportPollInterval(checking, 0, 180_000)).toBe(false);
    expect(cityReportPollInterval(decodeCityReport(wireReport()), 0, 1)).toBe(false);
  });
  test("S8 a failed read, no location, a closed report", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "down" } });
    await screen();
    for (let i = 0; i < 4; i += 1) { await act(() => { jest.advanceTimersByTime(50); }); await settle(); }
    expect(all()).toContain("We could not load your City report");
    await act(() => tree?.unmount());
    client.clear();
    const add = jest.fn();
    answer({ state: "no_location", dates: [] });
    await screen({ onAddLocation: add });
    expect(all()).toContain("Add a location to see your city");
    await press("city-report-add-location");
    expect(add).toHaveBeenCalled();
    await act(() => tree?.unmount());
    client.clear();
    answer({ state: "over", dates: [] });
    await screen();
    expect(all()).toContain("Report closed");
  });
  test("S9 offline keeps the last report and says how old it is", async () => {
    online = false;
    await screen();
    expect(all()).toContain("You are offline");
    expect(all()).toContain("Showing the report you last opened, checked Monday 18 January.");
  });
  test("S10 stale, thin and a limit each say so", async () => {
    night([MINGLA], { stale: true, thin: true, budget_resets_on: "2027-02-01" }, { coverage: "budget_limit" });
    await screen();
    expect(all()).toContain("This week's check did not finish");
    expect(all()).toContain("Few events in Raleigh are listed online");
    expect(all()).toContain("New checks start again on 1 February.");
  });
  test("S11 the dates of an experience, then one night, then back", async () => {
    answer({ dates: [wireDate(FRIDAY, BUSY), wireDate("2027-01-29", [LOUNGE]), wireDate("2027-01-30", [LOUNGE])] });
    await screen({ kind: "experience", initialView: "dates" });
    expect(all()).toContain("Your next 3 dates in Raleigh");
    expect(all()).toContain("Fri 22 Jan is the busiest. The others have one event each.");
    expect(all()).toContain("Put your promotion behind Fri 29 and Sat 30 Jan first.");
    await press("city-report-promote");
    expect(onPromote).toHaveBeenCalled();
    await press("city-report-date-2027-01-29");
    expect(all()).toContain("A lighter night. 1 other event found so far.");
    await press("city-report-back");
    expect(all()).toContain("Your next 3 dates in Raleigh");
    await press("city-report-back");
    expect(onBack).toHaveBeenCalled();
  });
  test("S12 Compare asks for the same weekday either side, never the past, three at most", async () => {
    await screen();
    await press("city-report-compare");
    expect(rpc).toHaveBeenLastCalledWith("city_report_read", expect.objectContaining({ p_dates: [FRIDAY, "2027-01-29"] }));
    expect(all()).toContain("Other dates in Raleigh");
    await press("city-report-back");
    expect(all()).toContain("A busy night.");
    expect(onBack).not.toHaveBeenCalled();
  });
  test("S13 a venue: the week, a quiet day, and the venues it already watches", async () => {
    answer({ self: null, dates: [wireDate("2027-01-21", [DAYTIME], { start_time: null }), wireDate(FRIDAY, BUSY, { start_time: null })] });
    await screen({ kind: "venue" });
    expect(all()).toContain("A busy Friday, led by Arena Headliner at Example Arena");
    expect(all()).toContain("Offer late tables on Friday for people leaving the shows.");
    expect(all()).toContain("Set hours");
    expect(all()).not.toContain("Same crowd");
    await press("city-report-day-2027-01-21");
    expect(all()).toContain("Nothing found this evening");
    expect(all()).toContain("In the daytime");
    await press("Venues you watch");
    await settle();
    expect(all()).toContain("watch:offer");
  });
  test("S14 wide desktop puts moves, the event and the sources beside the list", async () => {
    wide = true;
    await screen();
    const aside = textOf(byId("aside")[0]);
    expect(aside).toContain("Worth doing");
    expect(aside).toContain("Arena Headliner");
    expect(aside).toContain("What we checked");
    expect(aside).not.toContain("See if another date is quieter.");
    await press("city-report-row-w:theatre");
    expect(textOf(byId("aside")[0])).toContain("Comedy Star");
    expect(byId("city-report-event-sheet")).toHaveLength(0);
  });
});

describe("wizard card", () => {
  const place = { city: "Raleigh", countryCode: null, lat: 35.78, lng: -78.64, timezone: "America/New_York" };
  const single = (date: string | null) => ({ whenMode: "single" as const, date, recurrenceRule: null, multiDates: null });
  const card = (over: Partial<React.ComponentProps<typeof CityReportWizardCard>> = {}) => (
    <CityReportWizardCard brandId="brand" place={place} schedule={single(FRIDAY)} startTime="21:00" {...over} />
  );
  const wait = async (ms: number): Promise<void> => { await act(() => { jest.advanceTimersByTime(ms); }); await settle(); };
  const reads = (): unknown[][] => rpc.mock.calls.filter(([name]) => name === "city_report_read");

  test("W1 nothing without a place or a date", async () => {
    await mount(<>{card({ place: { ...place, lat: null } })}{card({ schedule: single(null) })}{card({ schedule: single("2026-01-01") })}</>);
    await wait(WIZARD_DEBOUNCE_MS * 2);
    expect(reads()).toHaveLength(0);
    expect(all().trim()).toBe("");
  });
  test("W2 waits, then asks once, for the last thing the host chose", async () => {
    answer({ self: null, dates: [wireDate(FRIDAY, [ARENA, THEATRE], { start_time: null }), wireDate("2027-01-29", [wireItem()], { start_time: null })] });
    await mount(card({ schedule: single("2027-02-05") }));
    await wait(WIZARD_DEBOUNCE_MS - 100);
    await act(() => tree?.update(<QueryClientProvider client={client}>{card()}</QueryClientProvider>));
    await wait(WIZARD_DEBOUNCE_MS - 100);
    expect(reads()).toHaveLength(0);
    await wait(200);
    expect(reads()).toEqual([["city_report_read", {
      p_brand_id: "brand", p_offering_id: null, p_venue_id: null,
      p_place: { city: "Raleigh", country_code: null, lat: 35.78, lng: -78.64, timezone: "America/New_York" },
      p_dates: [FRIDAY, "2027-01-29"],
    }]]);
    expect(all()).toContain("A busy night. Two big shows start before you open.");
    expect(all()).toContain("Tap a date to compare");
    await press("city-report-wizard-2027-01-29");
    expect(all()).toContain("A lighter night. 1 other event found so far.");
  });
  test("W3 off shows nothing", async () => {
    answer({ state: "off", dates: [], self: null });
    await mount(card());
    await wait(WIZARD_DEBOUNCE_MS + 10);
    expect(reads()).toHaveLength(1);
    expect(all().trim()).toBe("");
  });
});
