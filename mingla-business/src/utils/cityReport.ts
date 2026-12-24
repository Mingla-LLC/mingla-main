/**
 * #5023 — City report: everything the screens say and draw, as pure functions.
 *
 * Rules from contract v1:
 *  - headlines, the curve and the advice use confirmed, one-source and Mingla events, never
 *    "needs a check"; "big" counts only when confirmed or on Mingla
 *  - a time before 3 AM belongs to the night before
 *  - an offering that starts before 5 PM is compared with the day (9 AM to 7 PM)
 *  - "clear" is only ever said about a date that was actually checked
 */
import type {
  CityReport,
  CityReportCategory,
  CityReportDate,
  CityReportItem,
  CityReportSelf,
} from "../types/cityReport";

export type CityReportCopy = { title: string; body: string | null };

// ---- dates and times ----------------------------------------------------

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = [
  "January", "February", "March", "April", "May", "June", "July", "August", "September",
  "October", "November", "December",
];
const DAY_MS = 86_400_000;

const utcDay = (iso: string): Date => new Date(`${iso}T00:00:00Z`);
export const addDays = (iso: string, days: number): string =>
  new Date(utcDay(iso).getTime() + days * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string): number =>
  Math.round((utcDay(to).getTime() - utcDay(from).getTime()) / DAY_MS);

export const weekdayName = (iso: string): string => WEEKDAYS[utcDay(iso).getUTCDay()];
/** "Fri 22 Jan" */
export const shortDate = (iso: string): string =>
  `${weekdayName(iso).slice(0, 3)} ${utcDay(iso).getUTCDate()} ${MONTHS[utcDay(iso).getUTCMonth()].slice(0, 3)}`;
/** "Fri 22" */
export const chipDate = (iso: string): string => `${weekdayName(iso).slice(0, 3)} ${utcDay(iso).getUTCDate()}`;
/** "Saturday 12 June" */
export const longDate = (iso: string): string => `${weekdayName(iso)} ${dayMonth(iso)}`;
/** "1 February" */
export const dayMonth = (iso: string): string =>
  `${utcDay(iso).getUTCDate()} ${MONTHS[utcDay(iso).getUTCMonth()]}`;
const monthName = (iso: string): string => MONTHS[utcDay(iso).getUTCMonth()];

const toHours = (time: string): number => Number(time.slice(0, 2)) + Number(time.slice(3, 5)) / 60;

const clock = (hours: number, keepMinutes: boolean): string => {
  const minutes = Math.round((((hours % 24) + 24) % 24) * 60);
  const hour = Math.floor(minutes / 60) % 24;
  const minute = minutes % 60;
  const shown = keepMinutes || minute !== 0 ? `:${String(minute).padStart(2, "0")}` : "";
  return `${hour % 12 === 0 ? 12 : hour % 12}${shown} ${hour < 12 ? "AM" : "PM"}`;
};
/** "9 PM", "10:30 PM" */
export const shortTime = (time: string): string => clock(toHours(time), false);
/** "9:00 PM" */
export const fullTime = (time: string): string => clock(toHours(time), true);

/** The calendar date and hour of an instant in the report's city. */
export const zonedMoment = (
  iso: string,
  timezone: string | null,
): { date: string; time: string } => {
  const at = new Date(iso);
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone ?? undefined,
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(at);
    const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
    const date = `${part("year")}-${part("month")}-${part("day")}`;
    const time = `${part("hour")}:${part("minute")}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{2}:\d{2}$/.test(time)) return { date, time };
  } catch {
    // An unknown time zone name: the UTC reading below is still a true instant.
  }
  return { date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 16) };
};

export const todayIn = (timezone: string | null, nowMs: number): string =>
  zonedMoment(new Date(nowMs).toISOString(), timezone).date;

/** "Monday" within the last week, "Monday 11 January" before that. */
const checkedDay = (report: CityReport, nowMs: number): string | null => {
  if (report.checkedAt === null) return null;
  const day = zonedMoment(report.checkedAt, report.timezone).date;
  const age = daysBetween(day, todayIn(report.timezone, nowMs));
  if (age === 0) return "today";
  return age > 0 && age < 7 ? weekdayName(day) : longDate(day);
};

/** "Checked Monday. Mingla is live" */
export const checkedLine = (report: CityReport, nowMs: number): string => {
  const day = checkedDay(report, nowMs);
  return day === null ? "Mingla is live" : `Checked ${day}. Mingla is live`;
};

/** The same line for one date: a date outside the Monday scan never claims Monday's check. */
export const dateCheckedLine = (report: CityReport, date: CityReportDate, nowMs: number): string =>
  date.coverage === "weekly" ? checkedLine(report, nowMs)
    : date.coverage === "checked" ? "Checked once for this date. Mingla is live" : "Mingla is live";

/** "last checked Monday 18 January at 4 AM" */
export const lastCheckedLine = (report: CityReport): string | null => {
  if (report.checkedAt === null) return null;
  const at = zonedMoment(report.checkedAt, report.timezone);
  return `last checked ${longDate(at.date)} at ${shortTime(at.time)}`;
};

// ---- the night ----------------------------------------------------------

export type CityReportPart = "evening" | "day";
export const WINDOWS: Record<CityReportPart, { from: number; to: number }> = {
  evening: { from: 18, to: 25 },
  day: { from: 9, to: 19 },
};

/** Hours on the night's own clock: 1 AM is 25, because it belongs to the night before. */
export const nightHour = (time: string): number => {
  const hours = toHours(time);
  return hours < 3 ? hours + 24 : hours;
};

/** An offering that starts before 5 PM is compared with the day, not the evening. */
export const partFor = (selfTime: string | null): CityReportPart =>
  selfTime !== null && nightHour(selfTime) < 17 ? "day" : "evening";

export const isInPart = (item: CityReportItem, part: CityReportPart): boolean => {
  if (part === "evening") return !item.daytime;
  return item.daytime || (item.startTime !== null && nightHour(item.startTime) < WINDOWS.day.to);
};

const counts = (item: CityReportItem): boolean => item.confidence !== "needs_check" && !item.yours;
/** The events the headline, the curve, the timeline and the advice may use. */
export const countedItems = (date: CityReportDate, part: CityReportPart): CityReportItem[] =>
  date.events.filter((item) => counts(item) && isInPart(item, part)).sort(byTime);

export const isBigDraw = (item: CityReportItem): boolean =>
  item.big && !item.yours && (item.confidence === "confirmed" || item.confidence === "mingla");

const crowd = (category: CityReportCategory): CityReportCategory =>
  category === "concert" ? "nightlife" : category;
/** The hour-by-hour card stays readable on a packed night: big draws first, then the earliest, in time order. */
export const TIMELINE_MAX = 6;
export const timelineItems = (timed: readonly CityReportItem[]): CityReportItem[] =>
  [...timed].sort((a, b) => Number(isBigDraw(b)) - Number(isBigDraw(a)) || byTime(a, b)).slice(0, TIMELINE_MAX).sort(byTime);

export const isSameCrowd = (item: CityReportItem, self: CityReportSelf | null): boolean =>
  !item.yours && item.category !== null && self?.category != null &&
  crowd(item.category) === crowd(self.category);

const byTime = (a: CityReportItem, b: CityReportItem): number =>
  (a.startTime === null ? 99 : nightHour(a.startTime)) - (b.startTime === null ? 99 : nightHour(b.startTime)) ||
  a.title.localeCompare(b.title);
/** Time order, with everything that needs a check at the end. */
export const listOrder = (a: CityReportItem, b: CityReportItem): number =>
  Number(a.confidence === "needs_check") - Number(b.confidence === "needs_check") || byTime(a, b);

export type CityReportFilter = "main" | "same" | "big" | "other";
export interface CityReportFilterOption {
  key: CityReportFilter;
  label: string;
  items: CityReportItem[];
}
/** Evening · Same crowd · Big draw · Daytime. Same crowd needs a host category to compare with. */
export const filterOptions = (
  date: CityReportDate,
  self: CityReportSelf | null,
  part: CityReportPart,
): CityReportFilterOption[] => {
  const all = [...date.events].sort(listOrder);
  const options: CityReportFilterOption[] = [
    { key: "main", label: part === "evening" ? "Evening" : "Daytime", items: all.filter((i) => isInPart(i, part)) },
  ];
  if (self?.category != null) {
    options.push({ key: "same", label: "Same crowd", items: all.filter((i) => isSameCrowd(i, self)) });
  }
  options.push({ key: "big", label: "Big draw", items: all.filter(isBigDraw) });
  options.push({
    key: "other",
    label: part === "evening" ? "Daytime" : "Evening",
    items: all.filter((i) => !isInPart(i, part)),
  });
  return options;
};

// ---- the curve ----------------------------------------------------------

const CURVE_STEPS = 70;
const CURVE_SIGMA = 0.42;
export const CURVE_HEIGHT = 92;

export interface CityReportCurveShape {
  /** x is 0 to 1 across the window, y is 0 to 92 from the top. */
  points: { x: number; y: number }[];
  self: { x: number; y: number } | null;
  from: number;
  to: number;
}

export const curveShape = (
  items: readonly CityReportItem[],
  selfTime: string | null,
): CityReportCurveShape => {
  const { from, to } = WINDOWS[partFor(selfTime)];
  const starts = items.flatMap((item) => (item.startTime === null ? [] : [nightHour(item.startTime)]));
  const density = (x: number): number =>
    starts.reduce((sum, start) => sum + Math.exp(-((x - start) ** 2) / (2 * CURVE_SIGMA ** 2)), 0);
  const xs = Array.from({ length: CURVE_STEPS + 1 }, (_, i) => from + ((to - from) * i) / CURVE_STEPS);
  const max = Math.max(3.4, ...xs.map(density));
  const y = (x: number): number => 86 - (70 * density(x)) / max;
  const selfAt = selfTime === null ? null : Math.min(to, Math.max(from, nightHour(selfTime)));
  return {
    points: xs.map((x) => ({ x: (x - from) / (to - from), y: y(x) })),
    self: selfAt === null ? null : { x: (selfAt - from) / (to - from), y: y(selfAt) },
    from,
    to,
  };
};

export const curvePath = (points: readonly { x: number; y: number }[], width: number): string =>
  `M${points.map((p) => `${(p.x * width).toFixed(2)},${p.y.toFixed(1)}`).join(" L")}`;

/** Where a start time sits across the window, 0 to 1. */
export const windowPosition = (time: string, part: CityReportPart): number => {
  const { from, to } = WINDOWS[part];
  return Math.min(1, Math.max(0, (nightHour(time) - from) / (to - from)));
};
export const axisLabels = (part: CityReportPart): [string, string, string] => {
  const { from, to } = WINDOWS[part];
  return [clock(from, false), clock((from + to) / 2, false), clock(to, false)];
};

/** The curve in words, for anyone who cannot see it. */
export const curveInWords = (items: readonly CityReportItem[], selfTime: string | null): string => {
  const timed = items.filter((item) => item.startTime !== null);
  const you = selfTime === null ? "" : ` You start at ${shortTime(selfTime)}.`;
  if (timed.length === 0) return `No other start times found.${you}`;
  const hours = new Map<number, number>();
  timed.forEach((item) => {
    const hour = Math.floor(nightHour(item.startTime as string));
    hours.set(hour, (hours.get(hour) ?? 0) + 1);
  });
  const words = [...hours.entries()]
    .sort(([a], [b]) => a - b)
    .map(([hour, n]) => `${n} around ${clock(hour, false)}`);
  return `Other events start: ${words.join(", ")}.${you}`;
};

// ---- copy ---------------------------------------------------------------

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const inWords = (n: number): string => NUMBER_WORDS[n] ?? String(n);
const capital = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1);

const wasChecked = (report: CityReport, date: CityReportDate): boolean =>
  report.state !== "first_scan" && report.state !== "scan_failed" && report.state !== "paused_budget" &&
  (date.coverage === "weekly" || date.coverage === "checked");

const limitBody = (report: CityReport, date: CityReportDate): string => {
  const again =
    date.coverage === "daily_limit"
      ? "New checks start again tomorrow."
      : report.budgetResetsOn !== null
        ? `New checks start again on ${dayMonth(report.budgetResetsOn)}.`
        : "New checks start again next month.";
  return `You can still see Mingla events for this date. ${again}`;
};

/** What to say about a date we have not (fully) checked, or null when it was checked. */
const uncheckedCopy = (report: CityReport, date: CityReportDate): CityReportCopy | null => {
  if (report.state === "first_scan") {
    return {
      title: "You are the first host here",
      body: "We are checking the city now. This should take a couple of minutes, and you can leave this page.",
    };
  }
  if (date.coverage === "checking") {
    return {
      title: `Checking ${longDate(date.date)}`,
      body: "We search a new date once, then share it with every host in the city.",
    };
  }
  if (report.state === "paused_budget" || date.coverage === "budget_limit" || date.coverage === "daily_limit") {
    return { title: "We cannot check a new date right now", body: limitBody(report, date) };
  }
  if (report.state === "scan_failed") {
    return {
      title: `We could not check ${report.city ?? "your city"} yet`,
      body: "Our last check did not finish. Mingla events are up to date.",
    };
  }
  if (date.coverage === "check_failed") {
    return {
      title: "We could not check this date",
      body: "The check did not finish. Mingla events are up to date.",
    };
  }
  return null;
};

const emptyCopy = (
  report: CityReport,
  date: CityReportDate,
  part: CityReportPart,
  nowMs: number,
): CityReportCopy => {
  const unchecked = uncheckedCopy(report, date);
  if (unchecked !== null) return unchecked;
  if (daysBetween(todayIn(report.timezone, nowMs), date.date) > 28) {
    return {
      title: "It is early for this date",
      body: `Most events in ${monthName(date.date)} are not announced yet. Monday checks start four weeks before.`,
    };
  }
  if (report.thin) return { title: "We found little here", body: thinBody(report) };
  const where = report.city === null ? "" : ` in ${report.city}`;
  return {
    title: part === "evening" ? "A clear night so far" : "A clear day so far",
    body: `We found nothing else on${where}. We look again on Monday.`,
  };
};

const thinBody = (report: CityReport): string =>
  `Few events in ${report.city ?? "this city"} are listed online, so this may not be the full picture.`;

const SHOWS: readonly (CityReportCategory | null)[] = ["concert", "comedy", "theatre", "nightlife"];
/** "show" only when they all are shows; a match or a festival is an "event". */
const showWord = (items: readonly CityReportItem[]): string =>
  items.every((item) => SHOWS.includes(item.category)) ? "show" : "event";
const word = (part: CityReportPart): string => (part === "evening" ? "night" : "day");

/** An answer that carries no dates at all: a past listing, or a new city we may not open today. */
export const datelessCopy = (report: CityReport): CityReportCopy | null => {
  if (report.dates.length > 0) return null;
  if (report.state === "over") {
    return { title: "Report closed", body: "This date has passed, so the report no longer updates." };
  }
  if (report.state === "paused_budget") {
    return {
      title: "We cannot check a new city right now",
      body:
        report.budgetResetsOn === null
          ? "New checks start again tomorrow."
          : `New checks start again on ${dayMonth(report.budgetResetsOn)}.`,
    };
  }
  return null;
};

/** The report screen's answer for one date. */
export const nightHeadline = (
  report: CityReport,
  date: CityReportDate,
  self: CityReportSelf | null,
  nowMs: number,
): CityReportCopy => {
  const start = date.startTime ?? self?.startTime ?? null;
  const part = partFor(start);
  if (report.state === "over") {
    return { title: "Report closed", body: `This is what was on that ${word(part)}. It no longer updates.` };
  }
  if (report.state === "first_scan") return emptyCopy(report, date, part, nowMs);
  const items = countedItems(date, part);
  if (items.length === 0) return emptyCopy(report, date, part, nowMs);
  const big = items.filter(isBigDraw);
  const body = uncheckedCopy(report, date)?.body ?? null;
  if (big.length === 0) {
    return { title: `A lighter ${word(part)}. ${plural(items.length, "other event")} found so far.`, body };
  }
  const before =
    start === null ? [] : big.filter((i) => i.startTime !== null && nightHour(i.startTime) < nightHour(start));
  const shown = before.length > 0 ? before : big;
  const one = shown.length === 1;
  const shows = `${capital(inWords(shown.length))} big ${showWord(shown)}${one ? "" : "s"}`;
  const when = before.length > 0 ? `${one ? "starts" : "start"} before you open` : `${one ? "is" : "are"} on`;
  return { title: `A busy ${word(part)}. ${shows} ${when}.`, body };
};

/** Extra notes above the evidence that the headline has not already said. */
export const reportNotes = (report: CityReport, headline: CityReportCopy): CityReportCopy[] => {
  const notes: CityReportCopy[] = [];
  if (report.state === "over" || report.state === "first_scan") return notes;
  if (report.stale && report.checkedAt !== null) {
    notes.push({
      title: `Last checked ${longDate(zonedMoment(report.checkedAt, report.timezone).date)}`,
      body: "This week's check did not finish, so this list may be out of date. Mingla events are up to date.",
    });
  }
  if (report.thin && headline.title !== "We found little here") {
    notes.push({ title: "We found little here", body: thinBody(report) });
  }
  return notes;
};

export const offlineNote = (report: CityReport): CityReportCopy => ({
  title: "You are offline",
  body:
    report.checkedAt === null
      ? "Showing the report you last opened."
      : `Showing the report you last opened, checked ${longDate(zonedMoment(report.checkedAt, report.timezone).date)}.`,
});

/** The tile's two lines for one date. */
export const tileCopy = (
  report: CityReport,
  date: CityReportDate,
  self: CityReportSelf | null,
  nowMs: number,
): { title: string; sub: string } => {
  const part = partFor(date.startTime ?? self?.startTime ?? null);
  if (report.state === "over") {
    return { title: "Report closed", sub: `See what was on that ${word(part)}.` };
  }
  const items = countedItems(date, part);
  const unchecked = uncheckedCopy(report, date);
  if (report.state === "first_scan" && unchecked !== null) {
    return {
      title: unchecked.title,
      sub:
        items.length === 0
          ? "We are checking the city now."
          : `We are checking the city now. ${plural(items.length, "event")} on Mingla so far.`,
    };
  }
  if (items.length === 0) {
    if (unchecked !== null) return { title: unchecked.title, sub: unchecked.body ?? "" };
    const empty = emptyCopy(report, date, part, nowMs);
    return empty.title.startsWith("A clear")
      ? { title: empty.title, sub: "We found nothing else on." }
      : { title: empty.title, sub: empty.body ?? "" };
  }
  const lead = items.find(isBigDraw);
  return lead === undefined
    ? { title: `A lighter ${word(part)} around you`, sub: `${plural(items.length, "other event")} found so far` }
    : { title: `A busy ${word(part)} around you`, sub: `${plural(items.length, "other event")}, led by ${lead.title}` };
};

// ---- several dates ------------------------------------------------------

export interface DateSummary {
  date: CityReportDate;
  items: CityReportItem[];
  checked: boolean;
  /** Busiest = 1. */
  share: number;
}

export const summariseDates = (report: CityReport, self: CityReportSelf | null): DateSummary[] => {
  const rows = report.dates.map((date) => ({
    date,
    items: countedItems(date, partFor(date.startTime ?? self?.startTime ?? null)),
    checked: wasChecked(report, date),
  }));
  const max = Math.max(1, ...rows.map((row) => row.items.length));
  return rows.map((row) => ({ ...row, share: row.items.length / max }));
};

/** The one date with the most on, or null when nothing stands out. */
export const busiestDate = (rows: readonly DateSummary[]): DateSummary | null => {
  const max = Math.max(0, ...rows.map((row) => row.items.length));
  const top = rows.filter((row) => row.items.length === max);
  if (max === 0) return null;
  return top.length === 1 ? top[0] : (top.length < rows.length && top.find((row) => row.items.some(isBigDraw))) || null;
};

const allChecked = (rows: readonly DateSummary[]): boolean => rows.every((row) => row.checked);

export const datesHeadline = (rows: readonly DateSummary[]): string => {
  const top = busiestDate(rows);
  if (top === null) {
    if (rows.some((row) => row.items.length > 0)) return "Your dates look much the same so far.";
    return allChecked(rows) ? "Every date looks clear so far." : "We are still building this comparison.";
  }
  const lead = `${shortDate(top.date.date)} is the busiest.`;
  const others = rows.filter((row) => row !== top);
  if (others.length === 0) return lead;
  const sizes = new Set(others.map((row) => row.items.length));
  const subject = others.length === 1 ? "The other" : "The others";
  if (sizes.size === 1 && sizes.has(0) && allChecked(others)) {
    return `${lead} ${subject} ${others.length === 1 ? "looks" : "look"} clear so far.`;
  }
  if (sizes.size === 1 && sizes.has(1)) {
    return others.length === 1 ? `${lead} The other has one event.` : `${lead} The others have one event each.`;
  }
  return `${lead} ${subject} ${others.length === 1 ? "is" : "are"} lighter so far.`;
};

export const dateRowLine = (row: DateSummary): string => {
  if (row.items.length === 1) {
    const only = row.items[0];
    return only.startTime === null ? only.title : `${only.title}, ${fullTime(only.startTime)}`;
  }
  if (row.items.length > 1) {
    return plural(row.items.length, partFor(row.date.startTime) === "day" ? "daytime event" : "evening event");
  }
  if (row.date.coverage === "checking") return "Checking now";
  return row.checked ? "Nothing found so far" : "Not checked yet";
};

/** Up to two quieter dates worth promoting first. Only dates we actually checked. */
export const datesToPromote = (rows: readonly DateSummary[]): string[] => {
  const top = busiestDate(rows);
  if (top === null) return [];
  const quieter = rows.filter((row) => row !== top && row.checked && row.items.length < top.items.length);
  const least = Math.min(...quieter.map((row) => row.items.length));
  return quieter.filter((row) => row.items.length === least).slice(0, 2).map((row) => row.date.date);
};
export const promoteDatesLine = (dates: readonly string[]): string => {
  const names =
    dates.length === 2 && dates[0].slice(0, 7) === dates[1].slice(0, 7)
      ? `${chipDate(dates[0])} and ${shortDate(dates[1])}`
      : dates.map(shortDate).join(" and ");
  return `Put your promotion behind ${names} first.`;
};

/** The dates to compare a single date with: the same weekday a week either side, never the past. */
export const compareDates = (picked: readonly string[], today: string): string[] => {
  const own = [...new Set(picked)].filter((date) => date >= today).sort().slice(0, 3);
  if (own.length === 0) return [];
  const extra = [addDays(own[0], 7), addDays(own[0], -7)].filter((date) => date >= today && !own.includes(date));
  return [...own, ...extra].slice(0, 3).sort();
};

// ---- advice -------------------------------------------------------------

/** "Open at 10 PM to catch people leaving the shows." Null when nothing honest can be suggested. */
export const openLaterAdvice = (date: CityReportDate, selfTime: string | null): string | null => {
  if (selfTime === null || partFor(selfTime) === "day") return null;
  const start = nightHour(selfTime);
  const before = countedItems(date, "evening").filter(
    (item) => isBigDraw(item) && item.startTime !== null && nightHour(item.startTime) < start,
  );
  if (before.length === 0) return null;
  // A show runs about two hours, and doors after 11 PM are too late to suggest.
  const out = Math.ceil(Math.max(...before.map((item) => nightHour(item.startTime as string)))) + 2;
  if (out <= start || out - start > 1.5 || out > 23) return null;
  return `Open at ${clock(out, false)} to catch people leaving the ${showWord(before)}${before.length === 1 ? "" : "s"}.`;
};
export const lateTablesAdvice = (date: CityReportDate): string | null => {
  const shows = countedItems(date, "evening").filter(isBigDraw);
  return shows.length === 0
    ? null
    : `Offer late tables on ${weekdayName(date.date)} for people leaving the ${showWord(shows)}${shows.length === 1 ? "" : "s"}.`;
};

const gapWords = (hours: number): string => {
  const minutes = Math.round(Math.abs(hours) * 60);
  if (minutes < 60) return plural(minutes, "minute");
  const whole = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const base = whole === 1 ? "an hour" : `${inWords(whole)} hours`;
  if (rest === 0) return base;
  if (rest === 30) return whole === 1 ? "an hour and a half" : `${inWords(whole)} and a half hours`;
  return `about ${Math.round(minutes / 60) === 1 ? "an hour" : `${inWords(Math.round(minutes / 60))} hours`}`;
};

const startsRelative = (item: CityReportItem, selfTime: string | null): string => {
  if (item.startTime === null) return "no start time is listed";
  if (selfTime === null) return `it starts at ${shortTime(item.startTime)}`;
  const gap = nightHour(item.startTime) - nightHour(selfTime);
  if (gap === 0) return "it starts when you open";
  return `it starts ${gapWords(gap)} ${gap < 0 ? "before" : "after"} you open`;
};

const CROWD_NOUN: Record<CityReportCategory, string> = {
  nightlife: "a late night",
  concert: "a live music night",
  comedy: "a comedy night",
  theatre: "a theatre show",
  festival: "a festival",
  food: "a food event",
  sports: "a sports event",
  arts: "an arts event",
  business: "a business event",
  community: "a community event",
  family: "a family event",
  wellness: "a wellness event",
  other: "an event",
};
const CATEGORY_LABEL: Record<CityReportCategory, string> = {
  nightlife: "Nightlife",
  concert: "Concert",
  comedy: "Comedy",
  theatre: "Theatre",
  festival: "Festival",
  food: "Food and drink",
  sports: "Sports",
  arts: "Arts",
  business: "Business",
  community: "Community",
  family: "Family",
  wellness: "Wellness",
  other: "Other",
};
export const categoryLabel = (category: CityReportCategory | null): string =>
  category === null ? "Not listed" : CATEGORY_LABEL[category];

/** One sentence on why this event matters, from what we know and nothing more. */
export const whySentence = (
  item: CityReportItem,
  date: CityReportDate,
  self: CityReportSelf | null,
): string => {
  const start = date.startTime ?? self?.startTime ?? null;
  const same = isSameCrowd(item, self);
  if (item.yours) return "This one is yours.";
  if (item.confidence === "needs_check") {
    return same
      ? "This would share your crowd, but the page we found may be out of date. Check with the venue first."
      : "The page we found may be out of date. Check with the venue first.";
  }
  if (item.daytime && partFor(start) === "evening") {
    return start === null
      ? "It is on in the daytime. It can bring people out for the day."
      : "It is on in the daytime, before you open. It can bring people out for the day.";
  }
  const relative = startsRelative(item, start);
  const join = item.startTime === null ? "but" : "and";
  if (isBigDraw(item)) {
    const only = countedItems(date, partFor(start)).filter(isBigDraw).length === 1;
    return `${only ? "It is the biggest event we found on this date" : "It is one of the big draws on this date"}, ${join} ${relative}.`;
  }
  const noun = item.category === null ? "an event" : CROWD_NOUN[item.category];
  if (same) {
    return item.category === self?.category
      ? `It is ${noun} like yours, ${join} ${relative}.`
      : `It is ${noun} that shares your crowd, ${join} ${relative}.`;
  }
  return `It is ${noun}, ${join} ${relative}.`;
};

export const itemWhere = (item: CityReportItem, city: string | null): string =>
  item.addressHidden
    ? `Address hidden by host${city === null ? "" : `, ${city}`}`
    : (item.venue ?? "Not listed");
export const itemTime = (item: CityReportItem): string =>
  item.startTime !== null ? fullTime(item.startTime) : item.daytime ? "Daytime" : "Time not listed";
export const itemWhen = (item: CityReportItem, date: CityReportDate): string =>
  item.startTime !== null
    ? // Listed under the evening before, but 12:30 AM is already the next calendar day.
      `${shortDate(nightHour(item.startTime) >= 24 ? addDays(date.date, 1) : date.date)}, ${fullTime(item.startTime)}`
    : `${shortDate(date.date)}, ${item.daytime ? "daytime" : "time not listed"}`;

// ---- a venue's week -----------------------------------------------------

export const weekHeadline = (report: CityReport): { title: string; sub: string; date: string | null } => {
  const rows = summariseDates(report, null);
  const where = report.city === null ? "" : ` in ${report.city}`;
  const total = rows.reduce((sum, row) => sum + row.items.length, 0);
  if (report.state === "first_scan") {
    return {
      title: "You are the first host here",
      sub: total === 0 ? "We are checking the city now." : `We are checking the city now. ${plural(total, "event")} on Mingla so far.`,
      date: null,
    };
  }
  if (total === 0) {
    const waiting = rows.find((row) => !row.checked);
    const copy = waiting === undefined ? null : uncheckedCopy(report, waiting.date);
    if (copy !== null) return { title: copy.title, sub: copy.body ?? "", date: null };
    if (report.thin) return { title: "We found little here", sub: thinBody(report), date: null };
    return { title: "A quiet week so far", sub: `We found nothing else on${where}.`, date: null };
  }
  const top = busiestDate(rows);
  if (top === null) {
    return { title: "No single big night this week", sub: `${plural(total, "evening event")} found so far.`, date: null };
  }
  const big = top.items.find(isBigDraw);
  const led = big === undefined ? "" : `, including ${big.title}${big.venue === null ? "" : ` at ${big.venue}`}`;
  return {
    title: `${weekdayName(top.date.date)} is the big night this week`,
    sub: `${plural(top.items.length, "evening event")} found${led}.`,
    date: top.date.date,
  };
};

export const venueDayHeadline = (report: CityReport, date: CityReportDate, nowMs: number): CityReportCopy => {
  const items = countedItems(date, "evening");
  if (items.length === 0) {
    const unchecked = uncheckedCopy(report, date);
    if (unchecked !== null) return unchecked;
    const day = checkedDay(report, nowMs);
    return {
      title: "Nothing found this evening",
      body: day === null ? "We look again on Monday." : `We checked ${day === "today" ? "today" : `on ${day}`} and will look again next Monday.`,
    };
  }
  const big = items.find(isBigDraw);
  const name = weekdayName(date.date);
  return {
    title:
      big === undefined
        ? `A lighter ${name}. ${plural(items.length, "evening event")} found so far.`
        : `A busy ${name}, led by ${big.title}${big.venue === null ? "" : ` at ${big.venue}`}`,
    body: uncheckedCopy(report, date)?.body ?? null,
  };
};
