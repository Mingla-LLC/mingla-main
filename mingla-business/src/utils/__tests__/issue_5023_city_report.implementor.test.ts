/**
 * #5023 — City report: the decoder and every sentence and point the screens are built from.
 *
 * FAILS-ON-REVERT: let "needs a check" into `countedItems` and U2 goes red; drop the wasChecked
 * rule in the copy and U4 calls an unchecked city clear; accept http links and D2 goes red.
 */
import { describe, expect, jest, test } from "@jest/globals";

const rpc = jest.fn<(name: string, args: unknown) => Promise<{ data: unknown; error: unknown }>>();
jest.mock("../../services/supabase", () => ({
  supabase: { rpc: (name: string, args: unknown) => rpc(name, args) },
}));
jest.mock("../../constants/platformUrl", () => ({ MINGLA_BUSINESS_WEB_URL: "https://host.example" }));

import {
  ARENA, BUSY, DAYTIME, DOUBTFUL, FRIDAY, LOUNGE, MINGLA, NOW, THEATRE, wireDate, wireItem, wireReport,
} from "../../components/cityReport/__tests__/cityReportFixtures";
import {
  CityReportNotAllowedError, decodeCityReport, readCityReport, setCityReportItemHidden,
} from "../../services/cityReportService";
import type { CityReport } from "../../types/cityReport";
import {
  busiestDate, checkedLine, compareDates, countedItems, curveInWords, curveShape, dateRowLine,
  datelessCopy, itemWhen, windowPosition, datesHeadline, datesToPromote, filterOptions, isSameCrowd, lastCheckedLine,
  lateTablesAdvice, nightHeadline, nightHour, openLaterAdvice, partFor, promoteDatesLine,
  dateCheckedLine, reportNotes, summariseDates, tileCopy, timelineItems, venueDayHeadline, weekHeadline, whySentence,
} from "../cityReport";
import { cityReportHref, itemLinks } from "../cityReportLinks";
import { parseCityReportKind } from "../cityReportRoute";

const report = (over: Record<string, unknown> = {}): CityReport => decodeCityReport(wireReport(over));
const only = (events: unknown[], over: Record<string, unknown> = {}, date: Record<string, unknown> = {}): CityReport =>
  report({ dates: [wireDate(FRIDAY, events, date)], ...over });
const headline = (r: CityReport) => nightHeadline(r, r.dates[0], r.self, NOW);

describe("decoder", () => {
  test("D1 reads the whole contract", () => {
    const r = report();
    expect(r.state).toBe("ready");
    expect(r.dates[0].events).toHaveLength(6);
    expect(r.self).toMatchObject({ startTime: "21:00", category: "nightlife" });
    expect(r.sources[2]).toEqual({ name: "Posh", count: 0 });
  });
  test("D2 keeps https links only, and builds the Mingla page from its path", () => {
    const r = only([
      wireItem({ links: [{ name: "Bad", url: "http://example.com" }, { name: "Worse", url: "javascript:alert(1)" }, { name: "Good", url: "https://example.com" }] }),
      MINGLA,
    ]);
    expect(r.dates[0].events[0].links).toEqual([{ name: "Good", url: "https://example.com" }]);
    expect(itemLinks(r.dates[0].events[1])).toEqual([
      { name: "Mingla event page", url: expect.stringMatching(/^https:\/\/.*\/e\/example-brand\/late-set$/) },
    ]);
  });
  test("D3 drops broken rows and never trusts an unknown label", () => {
    const r = only([null, { key: "x" }, wireItem({ confidence: "certain", category: "rodeo", start_time: "25:99" }), wireItem()], {}, { coverage: "later" });
    expect(r.dates[0].events).toHaveLength(1);
    expect(r.dates[0].events[0]).toMatchObject({ confidence: "needs_check", category: null, startTime: null });
    expect(r.dates[0].coverage).toBe("check_failed");
    expect(report({ dates: [wireDate("2027-02-31", []), wireDate("soon", [])] }).dates).toEqual([]);
  });
  test("D4 throws on a shape or a state it does not know", () => {
    expect(() => decodeCityReport(null)).toThrow();
    expect(() => decodeCityReport(wireReport({ state: "maybe" }))).toThrow();
  });
  test("D5 the service sends the contract's arguments and throws on error", async () => {
    rpc.mockResolvedValueOnce({ data: wireReport(), error: null });
    const request = { brandId: "b", offeringId: "o", venueId: null, place: null, dates: null };
    await readCityReport(request);
    expect(rpc).toHaveBeenLastCalledWith("city_report_read", { p_brand_id: "b", p_offering_id: "o", p_venue_id: null, p_place: null, p_dates: null });
    rpc.mockResolvedValueOnce({ data: null, error: { message: "boom" } });
    await expect(readCityReport(request)).rejects.toThrow("boom");
    rpc.mockResolvedValueOnce({ data: null, error: { message: "city_report_not_allowed", code: "42501" } });
    await expect(readCityReport(request)).rejects.toBeInstanceOf(CityReportNotAllowedError);
    rpc.mockResolvedValueOnce({ data: true, error: null });
    await setCityReportItemHidden({ brandId: "b", reportId: "r", itemKey: "w:1", hidden: true });
    expect(rpc).toHaveBeenLastCalledWith("city_report_hide_item", { p_brand_id: "b", p_report_id: "r", p_item_key: "w:1", p_hidden: true });
  });
});

describe("the night", () => {
  test("U1 a time before 3 AM belongs to the night before; an early start compares with the day", () => {
    expect(nightHour("01:30")).toBe(25.5);
    expect(nightHour("03:00")).toBe(3);
    expect(partFor("16:59")).toBe("day");
    expect(partFor("17:00")).toBe("evening");
    expect(partFor("00:30")).toBe("evening");
  });
  test("U2 needs-a-check and the host's own events never count", () => {
    const r = only([...BUSY, wireItem({ key: "m:mine", yours: true, confidence: "mingla", source: "mingla" })]);
    expect(countedItems(r.dates[0], "evening").map((i) => i.key)).toEqual(["w:arena", "w:theatre", "w:lounge", "m:1"]);
    expect(countedItems(r.dates[0], "day").map((i) => i.key)).toEqual(["w:day"]);
  });
  test("U3 the curve is the design's: 71 points, a gaussian of start times, you on the line", () => {
    const items = countedItems(only([ARENA, THEATRE]).dates[0], "evening");
    const shape = curveShape(items, "21:00");
    expect(shape.points).toHaveLength(71);
    const density = (x: number): number => [19, 20].reduce((a, t) => a + Math.exp(-((x - t) ** 2) / (2 * 0.42 ** 2)), 0);
    expect(shape.points[10].y).toBeCloseTo(86 - (70 * density(19)) / 3.4, 6);
    expect(shape.self?.x).toBeCloseTo(3 / 7, 6);
    expect(shape.self?.y).toBeCloseTo(86 - (70 * density(21)) / 3.4, 6);
    expect(curveShape([], "13:00")).toMatchObject({ from: 9, to: 19 });
    expect(curveShape([], null).self).toBeNull();
    expect(curveInWords(items, "21:00")).toBe("Other events start: 1 around 7 PM, 1 around 8 PM. You start at 9 PM.");
  });
  test("U4 says clear only when the date was checked", () => {
    expect(headline(only([]))).toEqual({ title: "A clear night so far", body: "We found nothing else on in Raleigh. We look again on Monday." });
    expect(headline(only([], { state: "scan_failed", checked_at: null })).title).toBe("We could not check Raleigh yet");
    expect(headline(only([], {}, { coverage: "check_failed" })).title).toBe("We could not check this date");
    expect(headline(only([], {}, { coverage: "checking" }))).toEqual({
      title: "Checking Friday 22 January", body: "We search a new date once, then share it with every host in the city.",
    });
    expect(headline(only([], { budget_resets_on: "2027-02-01" }, { coverage: "budget_limit" }))).toEqual({
      title: "We cannot check a new date right now",
      body: "You can still see Mingla events for this date. New checks start again on 1 February.",
    });
    expect(headline(only([], {}, { coverage: "daily_limit" })).body).toContain("tomorrow");
    expect(headline(only([], { state: "first_scan" })).title).toBe("You are the first host here");
    expect(headline(only([], { thin: true })).title).toBe("We found little here");
    const far = report({ dates: [wireDate("2027-06-12", [], { coverage: "checked" })] });
    expect(headline(far)).toEqual({
      title: "It is early for this date",
      body: "Most events in June are not announced yet. Monday checks start four weeks before.",
    });
    expect(headline(only([ARENA], { state: "over" })).title).toBe("Report closed");
  });
  test("U5 busy and lighter headlines", () => {
    expect(headline(only(BUSY)).title).toBe("A busy night. Two big shows start before you open.");
    expect(headline(only([ARENA, LOUNGE])).title).toBe("A busy night. One big show starts before you open.");
    expect(headline(only([wireItem({ ...ARENA, start_time: "22:00" })])).title).toBe("A busy night. One big show is on.");
    expect(headline(only([wireItem({ ...ARENA, category: "sports" })])).title).toBe("A busy night. One big event starts before you open.");
    expect(headline(only([LOUNGE, DOUBTFUL])).title).toBe("A lighter night. 1 other event found so far.");
  });
  test("U6 tile lines", () => {
    const say = (r: CityReport) => tileCopy(r, r.dates[0], r.self, NOW);
    expect(say(only(BUSY))).toEqual({ title: "A busy night around you", sub: "4 other events, led by Arena Headliner" });
    expect(say(only([LOUNGE]))).toEqual({ title: "A lighter night around you", sub: "1 other event found so far" });
    expect(say(only([]))).toEqual({ title: "A clear night so far", sub: "We found nothing else on." });
    expect(say(only([DOUBTFUL], { state: "scan_failed" })).title).toBe("We could not check Raleigh yet");
  });
  test("U7 same crowd and the filters", () => {
    const r = only(BUSY);
    expect(isSameCrowd(r.dates[0].events[0], r.self)).toBe(true); // concert and nightlife
    const options = filterOptions(r.dates[0], r.self, "evening");
    expect(options.map((o) => `${o.label} ${o.items.length}`)).toEqual(["Evening 5", "Same crowd 4", "Big draw 2", "Daytime 1"]);
    expect(options[0].items[options[0].items.length - 1].key).toBe("w:doubt");
    expect(filterOptions(r.dates[0], null, "evening").map((o) => o.label)).not.toContain("Same crowd");
  });
  test("U8 advice comes from confirmed shows before you, and stays silent otherwise", () => {
    expect(openLaterAdvice(only(BUSY).dates[0], "21:00")).toBe("Open at 10 PM to catch people leaving the shows.");
    expect(openLaterAdvice(only([DOUBTFUL]).dates[0], "21:00")).toBeNull();
    expect(openLaterAdvice(only([LOUNGE]).dates[0], "21:00")).toBeNull();
    expect(openLaterAdvice(only([ARENA]).dates[0], "22:00")).toBeNull();
    expect(openLaterAdvice(only([ARENA]).dates[0], null)).toBeNull();
    expect(lateTablesAdvice(only(BUSY).dates[0])).toBe("Offer late tables on Friday for people leaving the shows.");
  });
  test("U9 why this event matters", () => {
    const r = only(BUSY);
    const why = (key: string, from = r): string => {
      const item = from.dates[0].events.find((i) => i.key === key);
      if (item === undefined) throw new Error(key);
      return whySentence(item, from.dates[0], from.self);
    };
    expect(why("w:arena", only([ARENA]))).toBe("It is the biggest event we found on this date, and it starts two hours before you open.");
    expect(why("w:theatre")).toBe("It is one of the big draws on this date, and it starts an hour before you open.");
    expect(why("w:lounge")).toBe("It is a late night like yours, and it starts an hour after you open.");
    expect(why("m:1")).toBe("It is a late night like yours, and it starts an hour and a half after you open.");
    expect(why("w:doubt")).toBe("This would share your crowd, but the page we found may be out of date. Check with the venue first.");
    expect(why("w:day")).toContain("in the daytime, before you open");
  });
  test("U10 dates read in the city's own time", () => {
    const r = report();
    expect(checkedLine(r, NOW)).toBe("Checked Monday. Mingla is live");
    expect(checkedLine(r, NOW + 7 * 86_400_000)).toBe("Checked Monday 18 January. Mingla is live");
    expect(lastCheckedLine(r)).toBe("last checked Monday 18 January at 4 AM");
    expect(checkedLine(report({ checked_at: null }), NOW)).toBe("Mingla is live");
  });
  test("U11 stale and thin add a note; the first scan and a closed report do not", () => {
    const stale = only([LOUNGE], { stale: true, thin: true });
    expect(reportNotes(stale, headline(stale)).map((n) => n.title)).toEqual(["Last checked Monday 18 January", "We found little here"]);
    const over = only([], { stale: true, state: "over" });
    expect(reportNotes(over, headline(over))).toEqual([]);
  });
  test("U13 a start after midnight closes the night, and reads as the next calendar day", () => {
    const after = wireItem({ key: "w:after", title: "After Hours", start_time: "00:30" });
    const late = wireItem({ key: "w:late", title: "Late", start_time: "23:59" });
    const date = only([after, late]).dates[0];
    expect(countedItems(date, "evening").map((i) => i.key)).toEqual(["w:late", "w:after"]);
    expect(filterOptions(date, null, "evening")[0].items.map((i) => i.key)).toEqual(["w:late", "w:after"]);
    expect(windowPosition("00:30", "evening")).toBeCloseTo(6.5 / 7, 6);
    expect(itemWhen(countedItems(date, "evening")[1], date)).toBe("Sat 23 Jan, 12:30 AM");
    expect(itemWhen(countedItems(date, "evening")[0], date)).toBe("Fri 22 Jan, 11:59 PM");
  });
  test("U12 an answer without dates still says why", () => {
    expect(datelessCopy(report({ state: "over", dates: [] }))?.title).toBe("Report closed");
    expect(datelessCopy(report({ state: "paused_budget", dates: [] }))?.title).toBe("We cannot check a new city right now");
    expect(datelessCopy(report())).toBeNull();
  });
});

describe("several dates", () => {
  const four = report({
    dates: [wireDate("2027-01-02", [LOUNGE]), wireDate("2027-01-08", [LOUNGE]), wireDate("2027-01-09", [THEATRE]), wireDate(FRIDAY, BUSY)],
  });
  test("S1 names the busiest, and what to promote first", () => {
    const rows = summariseDates(four, four.self);
    expect(busiestDate(rows)?.date.date).toBe(FRIDAY);
    expect(datesHeadline(rows)).toBe("Fri 22 Jan is the busiest. The others have one event each.");
    expect(rows.map(dateRowLine)).toEqual(["Late Lounge, 10:00 PM", "Late Lounge, 10:00 PM", "Comedy Star, 8:00 PM", "4 evening events"]);
    expect(promoteDatesLine(datesToPromote(rows))).toBe("Put your promotion behind Sat 2 and Fri 8 Jan first.");
  });
  test("S2 never calls an unchecked date clear or worth promoting", () => {
    const r = report({ dates: [wireDate("2027-01-08", [], { coverage: "check_failed" }), wireDate(FRIDAY, BUSY)] });
    const rows = summariseDates(r, r.self);
    expect(datesHeadline(rows)).toBe("Fri 22 Jan is the busiest. The other is lighter so far.");
    expect(dateRowLine(rows[0])).toBe("Not checked yet");
    expect(datesToPromote(rows)).toEqual([]);
  });
  test("S3 compares at most three dates and never asks about the past", () => {
    expect(compareDates([FRIDAY], "2027-01-01")).toEqual(["2027-01-15", FRIDAY, "2027-01-29"]);
    expect(compareDates([FRIDAY], "2027-01-20")).toEqual([FRIDAY, "2027-01-29"]);
    expect(compareDates(["2027-02-01", "2027-02-02", "2027-02-03", "2027-02-04"], "2027-01-20")).toHaveLength(3);
    expect(compareDates(["2026-01-01"], "2027-01-20")).toEqual([]);
  });
  test("S4 a venue's week", () => {
    const week = report({ self: null, dates: [wireDate("2027-01-21", [DAYTIME], { start_time: null }), wireDate(FRIDAY, BUSY, { start_time: null })] });
    expect(weekHeadline(week)).toEqual({
      title: "Friday is the big night this week",
      sub: "4 evening events found, including Arena Headliner at Example Arena.",
      date: FRIDAY,
    });
    expect(venueDayHeadline(week, week.dates[0], NOW)).toEqual({ title: "Nothing found this evening", body: "We checked on Monday and will look again next Monday." });
    expect(venueDayHeadline(week, week.dates[1], NOW).title).toBe("A busy Friday, led by Arena Headliner at Example Arena");
    expect(weekHeadline(report({ self: null, dates: [wireDate(FRIDAY, [])] })).title).toBe("A quiet week so far");
  });
});

test("T1 a packed night shows six bars: the big draws, then the earliest, in time order", () => {
  const many = Array.from({ length: 9 }, (_, i) => wireItem({ key: `w:n${i}`, title: `Night ${i}`, start_time: `${18 + Math.floor(i / 2)}:${i % 2 ? "30" : "00"}` }));
  const late = wireItem({ key: "w:late", title: "Midnight Headliner", start_time: "00:30", big: true, confidence: "confirmed" });
  const shown = timelineItems(countedItems(only([...many, late]).dates[0], "evening"));
  expect(shown.map((item) => item.title)).toEqual(["Night 0", "Night 1", "Night 2", "Night 3", "Night 4", "Midnight Headliner"]);
});
test("T2 a date outside the Monday scan never claims Monday's check", () => {
  const line = (coverage: string) => { const r = only(BUSY, {}, { coverage }); return dateCheckedLine(r, r.dates[0], NOW); };
  expect(line("weekly")).toBe("Checked Monday. Mingla is live");
  expect(line("checked")).toBe("Checked once for this date. Mingla is live");
  expect(line("budget_limit")).toBe("Mingla is live");
});

test("R1 the route carries the brand, and refuses a kind it does not know", () => {
  expect(cityReportHref({ kind: "rsvp", id: "a b", brandId: "c", view: "dates" })).toBe("/city-report/rsvp/a%20b?brand=c&view=dates");
  expect(parseCityReportKind("trip")).toBeNull();
});
