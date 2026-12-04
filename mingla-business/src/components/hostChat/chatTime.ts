/**
 * #4734 — the one time format for every Host chat (never a raw
 * toLocaleString()). Pure: no React, no platform. Local time, 24-hour.
 *
 *   message time:   "14:05" · "Yesterday 14:05" · "Mon 14:05" · "3 Nov" · "3 Nov 2025"
 *   day separator:  "Today" · "Yesterday" · "Mon" · "Mon 3 Nov" · "Mon 3 Nov 2025"
 *
 * Weekday and month names follow `language` (Intl); "Today" and "Yesterday"
 * follow `words` and fall back to English.
 */

export interface ChatTimeWords {
  today: string;
  yesterday: string;
}

const ENGLISH_WORDS: ChatTimeWords = { today: "Today", yesterday: "Yesterday" };

function startOfDay(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

/** Whole calendar days from `at` to `now` (0 = today, 1 = yesterday). */
function dayDiff(at: Date, now: Date): number {
  return Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000);
}

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : at;
}

function hhmm(at: Date): string {
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

function part(at: Date, language: string, options: Intl.DateTimeFormatOptions, fallback: string): string {
  try {
    return new Intl.DateTimeFormat(language, options).format(at);
  } catch {
    return fallback;
  }
}

const EN_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const EN_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function weekday(at: Date, language: string): string {
  return part(at, language, { weekday: "short" }, EN_DAYS[at.getDay()]);
}

function dayMonth(at: Date, language: string): string {
  return `${at.getDate()} ${part(at, language, { month: "short" }, EN_MONTHS[at.getMonth()])}`;
}

/** The time shown with a message. */
export function chatTimeLabel(
  iso: string | null | undefined,
  now: Date = new Date(),
  language = "en",
  words: ChatTimeWords = ENGLISH_WORDS,
): string {
  const at = parse(iso);
  if (at === null) return "";
  const diff = dayDiff(at, now);
  if (diff <= 0) return hhmm(at);
  if (diff === 1) return `${words.yesterday} ${hhmm(at)}`;
  if (diff < 7) return `${weekday(at, language)} ${hhmm(at)}`;
  return at.getFullYear() === now.getFullYear()
    ? dayMonth(at, language)
    : `${dayMonth(at, language)} ${at.getFullYear()}`;
}

/** The label on a day separator. */
export function chatDayLabel(
  iso: string | null | undefined,
  now: Date = new Date(),
  language = "en",
  words: ChatTimeWords = ENGLISH_WORDS,
): string {
  const at = parse(iso);
  if (at === null) return "";
  const diff = dayDiff(at, now);
  if (diff <= 0) return words.today;
  if (diff === 1) return words.yesterday;
  if (diff < 7) return weekday(at, language);
  const base = `${weekday(at, language)} ${dayMonth(at, language)}`;
  return at.getFullYear() === now.getFullYear() ? base : `${base} ${at.getFullYear()}`;
}

/** Same local calendar day? Used to start a new group on a new day. */
export function chatDayKey(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`;
}
