import { parseCalendarDate, type CalendarDate } from "./calendarDate";
import type { RangeUnit } from "./rangeRules";

/** Every user-visible string. English defaults; Explorer passes t() values. */
export interface CalendarLabels {
  choose_date: string;
  choose_dates: string;
  choose_date_time: string;
  not_set: string;
  opens_calendar: string;
  previous_month: string;
  next_month: string;
  previous_year: string;
  next_year: string;
  previous_years: string;
  next_years: string;
  done: string;
  clear: string;
  close: string;
  unavailable: string;
  today: string;
  selected: string;
  range_start: string;
  range_end: string;
  in_range: string;
  pick_last_day: string;
  pick_time: string;
  time_heading: string;
  loading: string;
  dialog_title_date: string;
  dialog_title_dates: string;
  dialog_title_date_time: string;
  dialog_title_dob: string;
  /** "{n} night" / "{n} nights" */
  night_one: string;
  night_other: string;
  day_one: string;
  day_other: string;
  /** Joins a date and its time: "Fri 12 Mar 2027 at 19:00" */
  at: string;
  value_not_allowed: string;
}

export const DEFAULT_CALENDAR_LABELS: CalendarLabels = {
  choose_date: "Choose a date",
  choose_dates: "Choose dates",
  choose_date_time: "Choose date and time",
  not_set: "not set",
  opens_calendar: "Opens calendar",
  previous_month: "Previous month",
  next_month: "Next month",
  previous_year: "Previous year",
  next_year: "Next year",
  previous_years: "Previous years",
  next_years: "Next years",
  done: "Done",
  clear: "Clear",
  close: "Close",
  unavailable: "unavailable",
  today: "today",
  selected: "selected",
  range_start: "start",
  range_end: "end",
  in_range: "in range",
  pick_last_day: "pick the last day",
  pick_time: "Pick a time",
  time_heading: "Time",
  loading: "Loading calendar",
  dialog_title_date: "Choose a date",
  dialog_title_dates: "Choose dates",
  dialog_title_date_time: "Choose date and time",
  dialog_title_dob: "Date of birth",
  night_one: "{n} night",
  night_other: "{n} nights",
  day_one: "{n} day",
  day_other: "{n} days",
  at: "at",
  value_not_allowed: "This date is not available",
};

export function mergeLabels(partial: Partial<CalendarLabels> | undefined): CalendarLabels {
  return partial === undefined ? DEFAULT_CALENDAR_LABELS : { ...DEFAULT_CALENDAR_LABELS, ...partial };
}

function utcDate(value: CalendarDate): Date {
  const parts = parseCalendarDate(value);
  if (parts === null) throw new RangeError(`calendar: not a YYYY-MM-DD date: "${value}"`);
  return new Date(Date.UTC(parts.y, parts.m - 1, parts.d));
}

const fmt = (locale: string | undefined, options: Intl.DateTimeFormatOptions, date: Date): string =>
  new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(date);

/** "March 2027" */
export function monthTitle(year: number, month: number, locale?: string): string {
  return fmt(locale, { month: "long", year: "numeric" }, new Date(Date.UTC(year, month - 1, 1)));
}

/** Weekday initials for the grid header, starting on `weekStart`. */
export function weekdayInitials(weekStart: 0 | 1, locale?: string): string[] {
  // 2027-03-07 is a Sunday.
  return Array.from({ length: 7 }, (_, i) =>
    fmt(locale, { weekday: "narrow" }, new Date(Date.UTC(2027, 2, 7 + ((i + weekStart) % 7)))),
  );
}

/** "Friday 12 March 2027", spoken for a day cell. */
export function dayA11yLabel(value: CalendarDate, locale?: string): string {
  return fmt(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" }, utcDate(value));
}

/** "Fri 12 Mar 2027" */
export function formatLongDate(value: CalendarDate, locale?: string): string {
  return fmt(locale, { weekday: "short", day: "numeric", month: "short", year: "numeric" }, utcDate(value));
}

function shortDayMonth(value: CalendarDate, locale?: string): string {
  return fmt(locale, { day: "numeric", month: "short" }, utcDate(value));
}

function weekdayShort(value: CalendarDate, locale?: string): string {
  return fmt(locale, { weekday: "short" }, utcDate(value));
}

export function countLabel(n: number, one: string, other: string): string {
  return (n === 1 ? one : other).replace("{n}", String(n));
}

export function lengthLabel(n: number, unit: RangeUnit, labels: CalendarLabels): string {
  return unit === "nights"
    ? countLabel(n, labels.night_one, labels.night_other)
    : countLabel(n, labels.day_one, labels.day_other);
}

/** "Fri 12 – Tue 16 Mar 2027 · 4 nights" (the same-month, same-year compact form). */
export function formatRangeLong(
  start: CalendarDate,
  end: CalendarDate,
  lengthText: string,
  locale?: string,
): string {
  const sameMonthAndYear = start.slice(0, 7) === end.slice(0, 7);
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const startText = sameMonthAndYear
    ? `${weekdayShort(start, locale)} ${fmt(locale, { day: "numeric" }, utcDate(start))}`
    : sameYear
      ? `${weekdayShort(start, locale)} ${shortDayMonth(start, locale)}`
      : formatLongDate(start, locale);
  return `${startText} – ${formatLongDate(end, locale)} · ${lengthText}`;
}

/**
 * "Mar 12 – Mar 16" (en-GB "12 Mar – 16 Mar") readout while a range is being
 * picked: both ends in one format (#4523 S-20 — "12 – Mar 16" mixed a bare day
 * with a month-first date). One day reads once: "Mar 12".
 */
export function formatRangeShort(start: CalendarDate, end: CalendarDate, locale?: string): string {
  if (start === end) return shortDayMonth(start, locale);
  return `${shortDayMonth(start, locale)} – ${shortDayMonth(end, locale)}`;
}

/**
 * "Lagos time (WAT, UTC+1)" for the visible date, so a DST zone prints the
 * right offset. When the runtime lacks the Intl pieces the label falls back to
 * the plain zone id, which is still true.
 */
export function formatTimezoneLabel(timeZone: string, onDate: CalendarDate, locale?: string): string {
  const city = timeZone.split("/").pop()?.replace(/_/g, " ") ?? timeZone;
  try {
    const instant = new Date(utcDate(onDate).getTime() + 12 * 3_600_000);
    // #4523: the offset is DERIVED from the zone's wall clock, never read from
    // a `timeZoneName` part. Hermes on iOS splits "GMT-5" on punctuation, so
    // that part reads a bare "GMT" for every zone and New York printed "UTC+0".
    const minutes = zoneOffsetMinutes(timeZone, instant);
    if (minutes === null) return `${city} time`;
    const offset = formatOffsetMinutes(minutes);
    const abbreviation = new Intl.DateTimeFormat(locale ?? "en-GB", { timeZone, timeZoneName: "short" })
      .formatToParts(instant)
      .find((p) => p.type === "timeZoneName")?.value;
    // ICU has no abbreviation for many zones and answers "GMT+1": that adds
    // nothing next to "UTC+1", so only a real abbreviation (WAT, BST) is shown.
    const real = abbreviation !== undefined && /^[A-Z]{2,5}$/.test(abbreviation) && !/^(GMT|UTC)$/.test(abbreviation);
    return real ? `${city} time (${abbreviation}, ${offset})` : `${city} time (${offset})`;
  } catch {
    // Intl timeZone data unavailable in this runtime: name the zone plainly.
    return timeZone;
  }
}

/**
 * Minutes `timeZone` is ahead of UTC at `instant` (New York in winter -300,
 * Kolkata 330), from the zone's numeric wall clock, which every engine types
 * correctly. Null when the runtime cannot read it.
 */
export function zoneOffsetMinutes(timeZone: string, instant: Date): number | null {
  const at = new Date(Math.floor(instant.getTime() / 60_000) * 60_000);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const plausible = (f: number[]): boolean => f.length === 5 && f.every((n) => Number.isInteger(n));
  let fields: number[] = [];
  try {
    const parts = formatter.formatToParts(at);
    const read = (type: string): number => {
      const value = parts.find((p) => p.type === type)?.value;
      return value !== undefined && /^\d+$/.test(value) ? Number(value) : Number.NaN;
    };
    fields = [read("year"), read("month"), read("day"), read("hour"), read("minute")];
  } catch {
    fields = [];
  }
  if (!plausible(fields)) {
    // A runtime without usable parts: en-US numeric is always M/D/Y, H:M.
    const digits = formatter.format(at).match(/\d+/g);
    if (digits === null || digits.length !== 5) return null;
    const [month, day, year, hour, minute] = digits.map(Number);
    fields = [year, month, day, hour, minute];
  }
  const [year, month, day, hour, minute] = fields;
  const wallAsUtc = Date.UTC(year, month - 1, day, hour % 24, minute);
  const minutes = Math.round((wallAsUtc - at.getTime()) / 60_000);
  return Number.isFinite(minutes) && Math.abs(minutes) <= 18 * 60 ? minutes + 0 : null;
}

function formatOffsetMinutes(minutes: number): string {
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  const hours = Math.floor(abs / 60);
  const rest = abs % 60;
  return rest === 0 ? `UTC${sign}${hours}` : `UTC${sign}${hours}:${String(rest).padStart(2, "0")}`;
}
