/**
 * Recurrence-rule helpers — preset → display label, expansion to dates,
 * RFC 5545 RRULE string emitter, weekday helpers.
 *
 * Per Cycle 4 spec §3.4. Used by Cycle 4 wizard validators (CreatorStep2When,
 * draftEventValidation) AND Cycle 9 publish flow (liveEventStore conversion).
 */

import type {
  RecurrenceRule,
  Weekday,
  SetPos,
} from "../store/draftEventStore";

const WEEKDAY_ORDER: ReadonlyArray<Weekday> = [
  "SU", "MO", "TU", "WE", "TH", "FR", "SA",
] as const;

const WEEKDAY_LONG: Record<Weekday, string> = {
  MO: "Monday",
  TU: "Tuesday",
  WE: "Wednesday",
  TH: "Thursday",
  FR: "Friday",
  SA: "Saturday",
  SU: "Sunday",
};

const SETPOS_LABEL: Record<SetPos, string> = {
  1: "1st",
  2: "2nd",
  3: "3rd",
  4: "4th",
  [-1]: "last",
};

const ORDINAL_DOM = (n: number): string => {
  if (n >= 11 && n <= 13) return `${n}th`;
  const last = n % 10;
  if (last === 1) return `${n}st`;
  if (last === 2) return `${n}nd`;
  if (last === 3) return `${n}rd`;
  return `${n}th`;
};

const parseIso = (iso: string): Date => {
  const parts = iso.split("-");
  if (parts.length !== 3) return new Date(iso);
  return new Date(
    Number(parts[0]),
    Number(parts[1]) - 1,
    Number(parts[2]),
    0, 0, 0, 0,
  );
};

const toIso = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
};

/** Returns the weekday code (MO/TU/...) for an ISO YYYY-MM-DD date. */
export const weekdayOfIso = (iso: string): Weekday => {
  const d = parseIso(iso);
  const idx = d.getDay(); // 0=Sunday..6=Saturday
  return WEEKDAY_ORDER[idx];
};

/**
 * issue #3315 — which week of its month an ISO date falls in, in the SetPos
 * vocabulary the monthly-by-weekday expander below matches: 1–4, and -1
 * ("last") for a fifth occurrence (days 29–31).
 */
export const setPosOfIso = (iso: string): SetPos => {
  const week = Math.ceil(parseIso(iso).getDate() / 7);
  return week >= 5 ? -1 : (week as 1 | 2 | 3 | 4);
};

/** issue #3315 — the day of month a monthly-by-date rule takes (1–28). */
export const monthDayOfIso = (iso: string): number =>
  Math.min(28, parseIso(iso).getDate());

/** The rule fields that describe WHICH day repeats. */
export type RecurrenceDayField = "byDay" | "byMonthDay" | "bySetPos";

/**
 * issue #3315 — keep a repeat pattern on its first date when the organiser has
 * not chosen the day themselves.
 *
 * Switching to Recurring before picking a date seeds "every Monday" (and the
 * 1st week for monthly-by-weekday). Picking a Tuesday then left the pattern on
 * Monday — "starts Tuesday, repeats every Monday" — and nothing said so.
 *
 * Each day field moves to `nextDate` only while it is still FOLLOWING the date:
 *   - the organiser has not picked it this session (`explicit`), AND
 *   - it equals what `previousDate` implied, or — with no previous date — it is
 *     still the seed the wizard wrote ("MO", week 1; any day of month, since
 *     that seed comes from today's date).
 * A day the organiser chose on purpose is NEVER overwritten: it keeps the
 * `recurrence.dayMismatch` validation instead (D-FOR-CYCLE4-5).
 *
 * Returns the SAME rule object when nothing moves, so callers can skip the write.
 */
export const followFirstDate = (
  rule: RecurrenceRule,
  previousDate: string | null,
  nextDate: string,
  explicit: ReadonlySet<RecurrenceDayField>,
): RecurrenceRule => {
  const next: Pick<RecurrenceRule, RecurrenceDayField> = {
    byDay: weekdayOfIso(nextDate),
    byMonthDay: monthDayOfIso(nextDate),
    bySetPos: setPosOfIso(nextDate),
  };
  const previous: Pick<RecurrenceRule, RecurrenceDayField> | null =
    previousDate === null
      ? null
      : {
          byDay: weekdayOfIso(previousDate),
          byMonthDay: monthDayOfIso(previousDate),
          bySetPos: setPosOfIso(previousDate),
        };
  const noDateSeed: Pick<RecurrenceRule, RecurrenceDayField> = {
    byDay: "MO",
    byMonthDay: rule.byMonthDay,
    bySetPos: 1,
  };
  const follows = (field: RecurrenceDayField): boolean => {
    const current = rule[field];
    if (current === undefined || explicit.has(field)) return false;
    const reference = previous ?? noDateSeed;
    return current === reference[field];
  };

  const patch: Partial<Pick<RecurrenceRule, RecurrenceDayField>> = {};
  if (follows("byDay") && rule.byDay !== next.byDay) patch.byDay = next.byDay;
  if (follows("byMonthDay") && rule.byMonthDay !== next.byMonthDay) {
    patch.byMonthDay = next.byMonthDay;
  }
  if (follows("bySetPos") && rule.bySetPos !== next.bySetPos) {
    patch.bySetPos = next.bySetPos;
  }
  return Object.keys(patch).length === 0 ? rule : { ...rule, ...patch };
};

/** Long human label for a weekday code. Used in error messages. */
export const formatWeekdayLong = (w: Weekday): string => WEEKDAY_LONG[w];

/** "1st", "2nd", "last" — for monthly_dow display. */
export const formatSetPos = (p: SetPos): string => SETPOS_LABEL[p];

/** "1st", "15th" — for monthly_dom display. */
export const formatDayOfMonth = (n: number): string => ORDINAL_DOM(n);

/**
 * Display label per preset. Examples:
 *   daily               → "Every day"
 *   weekly + MO         → "Every Monday"
 *   biweekly + MO       → "Every other Monday"
 *   monthly_dom + 15    → "Monthly on the 15th"
 *   monthly_dow + 1·MO  → "Monthly on the 1st Monday"
 *
 * `firstDate` is unused for label purposes today but reserved for future
 * "starting {date}" suffixing.
 */
export const formatRecurrenceLabel = (
  rule: RecurrenceRule,
  _firstDate: string,
): string => {
  switch (rule.preset) {
    case "daily":
      return "Every day";
    case "weekly":
      return rule.byDay !== undefined
        ? `Every ${formatWeekdayLong(rule.byDay)}`
        : "Weekly";
    case "biweekly":
      return rule.byDay !== undefined
        ? `Every other ${formatWeekdayLong(rule.byDay)}`
        : "Every 2 weeks";
    case "monthly_dom":
      return rule.byMonthDay !== undefined
        ? `Monthly on the ${formatDayOfMonth(rule.byMonthDay)}`
        : "Monthly (by day)";
    case "monthly_dow":
      return rule.byDay !== undefined && rule.bySetPos !== undefined
        ? `Monthly on the ${formatSetPos(rule.bySetPos)} ${formatWeekdayLong(rule.byDay)}`
        : "Monthly (by weekday)";
  }
};

/**
 * Termination summary. "4 occurrences" or "Until 31 Aug 2026".
 */
export const formatTermination = (rule: RecurrenceRule): string => {
  if (rule.termination.kind === "count") {
    const n = rule.termination.count;
    return n === 1 ? "1 occurrence" : `${n} occurrences`;
  }
  // META-ORCH-1059 — open-ended recurrence.
  if (rule.termination.kind === "never") {
    return "Never ends";
  }
  const d = parseIso(rule.termination.until);
  return `Until ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
};

const matchesPreset = (
  date: Date,
  rule: RecurrenceRule,
  firstDate: Date,
): boolean => {
  switch (rule.preset) {
    case "daily":
      return true;
    case "weekly":
    case "biweekly": {
      if (rule.byDay === undefined) return false;
      const targetDow = WEEKDAY_ORDER.indexOf(rule.byDay);
      if (date.getDay() !== targetDow) return false;
      if (rule.preset === "weekly") return true;
      // biweekly: only every other week from firstDate.
      const diffDays = Math.round(
        (date.getTime() - firstDate.getTime()) / (1000 * 60 * 60 * 24),
      );
      const weeks = Math.round(diffDays / 7);
      return weeks % 2 === 0;
    }
    case "monthly_dom": {
      if (rule.byMonthDay === undefined) return false;
      return date.getDate() === rule.byMonthDay;
    }
    case "monthly_dow": {
      if (rule.byDay === undefined || rule.bySetPos === undefined) return false;
      const targetDow = WEEKDAY_ORDER.indexOf(rule.byDay);
      if (date.getDay() !== targetDow) return false;
      // Find which occurrence of this weekday in the month this is.
      const dayOfMonth = date.getDate();
      const occurrenceIdx = Math.ceil(dayOfMonth / 7); // 1..5
      if (rule.bySetPos === -1) {
        // Last occurrence of this weekday in the month.
        const next = new Date(date);
        next.setDate(date.getDate() + 7);
        return next.getMonth() !== date.getMonth();
      }
      return occurrenceIdx === rule.bySetPos;
    }
  }
};

const HARD_CAP = 52;

/**
 * Expand a recurrence rule starting from firstDate to a Date[]. Capped
 * at 52 occurrences (matches recurrence.count max).
 *
 * The first emitted date IS firstDate (assumed to satisfy the rule —
 * validator enforces this with the `recurrence.dayMismatch` check).
 *
 * issue #3281 (bundle 5) — `cap` lifts the 52 for a caller that must see
 * every date the server's walk can reach (issue_3313_recurrence_occurrences:
 * the same day test, the count/until terminations and the same five-year
 * safety); the termination still ends the walk.
 */
export const expandRecurrenceToDates = (
  rule: RecurrenceRule,
  firstDate: string,
  cap: number = HARD_CAP,
): Date[] => {
  const start = parseIso(firstDate);
  const out: Date[] = [];

  // Termination caps
  const maxCount =
    rule.termination.kind === "count"
      ? Math.min(rule.termination.count, cap)
      : cap;
  const untilDate =
    rule.termination.kind === "until"
      ? parseIso(rule.termination.until)
      : null;

  // Walk forward day-by-day (cheap on bounded sets) checking match.
  // Always emit firstDate as occurrence 1 (validator already guarantees match).
  out.push(new Date(start));
  if (out.length >= maxCount) return out;

  // For daily: just emit consecutive days. For others: walk forward
  // testing each calendar day.
  const cursor = new Date(start);
  // Safety: prevent runaway loop even with bad input — cap at 5 years of days.
  let safety = 365 * 5;
  while (safety-- > 0 && out.length < maxCount) {
    cursor.setDate(cursor.getDate() + 1);
    if (untilDate !== null && cursor > untilDate) break;
    if (matchesPreset(cursor, rule, start)) {
      out.push(new Date(cursor));
    }
  }
  return out;
};

// Suppress unused import warning for symbols only used as types.
void toIso;
