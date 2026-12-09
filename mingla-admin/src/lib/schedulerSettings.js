// #4820 — Outreach › Booking, the pure part: a scheduler card's editable
// draft, what changed, the checks and words the design names, and the
// teammate status lines. React-free so the tests can run it in plain node.
// The server (admin_scheduler_settings_save) checks every value again and is
// the authority; these checks only put the message on the right field first.

export const SCHEDULER_PATHS = Object.freeze({
  "host-demo": "/schedule",
  "creator-call": "/schedule/creators",
  "local-call": "/schedule/locals",
});
export const schedulerPath = (key) => SCHEDULER_PATHS[key] || `/${key}`;

/** Mon..Sun, as the server's weekday numbers (0 = Sunday). */
export const DAYS = Object.freeze([[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]]);
export const MAX_TEAMMATES = 10;
export const MAX_EXTRA_RECIPIENTS = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** "5:00 AM"; 1440 is "12:00 AM (midnight)". */
export function minuteLabel(m) {
  if (m === 1440) return "12:00 AM (midnight)";
  const h = Math.floor(m / 60) % 24;
  const mm = String(m % 60).padStart(2, "0");
  return `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h < 12 ? "AM" : "PM"}`;
}

/** Select options every `step` minutes from `from` to `to` (inclusive). */
export function minuteOptions(step = 20, from = 0, to = 1440) {
  const out = [];
  for (let m = from; m <= to; m += step) out.push({ value: String(m), label: minuteLabel(m) });
  return out;
}

export const LENGTH_OPTIONS = Object.freeze(
  Array.from({ length: 35 }, (_, i) => 10 + i * 5).map((n) => ({ value: String(n), label: `${n} minutes` })),
);

/** The editable draft of one scheduler card (all strings or booleans, as the inputs hold them). */
export function draftFrom(card) {
  const cap = typeof card?.daily_cap_minutes === "number" ? card.daily_cap_minutes : null;
  const win = card?.booker_window && typeof card.booker_window === "object" ? card.booker_window : null;
  return {
    enabled: card?.enabled !== false,
    days: Array.isArray(card?.weekdays) ? [...card.weekdays].sort((a, b) => a - b) : [],
    from: String(card?.start_minute ?? 300),
    to: String(card?.end_minute ?? 1200),
    tz: card?.time_zone || "America/New_York",
    bookerOn: Boolean(win),
    bookerFrom: String(win?.start_minute ?? 660),
    bookerTo: String(win?.end_minute ?? 1200),
    length: String(card?.duration_minutes ?? 20),
    concurrent: String(card?.max_concurrent_calls ?? 1),
    noticeHours: String(Math.round((card?.min_notice_minutes ?? 720) / 60)),
    lookahead: String(card?.lookahead_days ?? 180),
    openDays: String(card?.max_open_days ?? 120),
    capOn: cap !== null,
    capHours: String(Math.floor((cap ?? 240) / 60)),
    capMinutes: String((cap ?? 240) % 60),
    notifyTo: card?.notify_to || "",
    extras: Array.isArray(card?.notify_extra) ? [...card.notify_extra] : [],
  };
}

const int = (s) => (/^\s*-?\d+\s*$/.test(String(s)) ? Number(s) : NaN);
export const capMinutesOf = (d) => int(d.capHours) * 60 + int(d.capMinutes);

/** The server's settings object for a draft (every editable key). */
export function settingsFrom(d) {
  return {
    enabled: d.enabled,
    weekdays: [...d.days].sort((a, b) => a - b),
    start_minute: int(d.from),
    end_minute: int(d.to),
    time_zone: d.tz,
    booker_window: d.bookerOn ? { start_minute: int(d.bookerFrom), end_minute: int(d.bookerTo) } : null,
    duration_minutes: int(d.length),
    max_concurrent_calls: int(d.concurrent),
    min_notice_minutes: int(d.noticeHours) * 60,
    lookahead_days: int(d.lookahead),
    max_open_days: int(d.openDays),
    daily_cap_minutes: d.capOn ? capMinutesOf(d) : null,
    notify_to: d.notifyTo.trim().toLowerCase(),
    notify_extra: d.extras.map((e) => e.trim().toLowerCase()).filter(Boolean),
  };
}

/** Only the keys whose value differs from the saved card (what Save sends). */
export function changedSettings(card, draft) {
  const before = settingsFrom(draftFrom(card));
  const after = settingsFrom(draft);
  const out = {};
  for (const k of Object.keys(after)) {
    if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) out[k] = after[k];
  }
  return out;
}

/**
 * The design's field messages, in page order. `teammateCount` locks calls at
 * the same time to 1 when there are none. Returns { field: message }.
 */
export function draftErrors(d, teammateCount = 0) {
  const e = {};
  const len = int(d.length);
  if (!d.days.length) e.days = "Choose at least one day.";
  const from = int(d.from);
  const to = int(d.to);
  if (!(to > from) || to - from < len) e.to = `End after the start, with room for one ${Number.isFinite(len) ? len : 20}-minute call.`;
  if (!d.tz) e.tz = "Choose a time zone from the list.";
  if (d.bookerOn && !(int(d.bookerTo) > int(d.bookerFrom))) e.bookerTo = "End after the start.";
  if (!(len >= 10 && len <= 180 && len % 5 === 0)) e.length = "Use a length from 10 to 180 minutes, in steps of 5.";
  const c = int(d.concurrent);
  if (!(Number.isInteger(c) && c >= 1 && c <= 5) || (teammateCount === 0 && c > 1)) e.concurrent = "Use a whole number from 1 to 5.";
  const n = int(d.noticeHours);
  if (!(n >= 0 && n <= 168)) e.noticeHours = "Use 0 to 168 hours.";
  const la = int(d.lookahead);
  if (!(la >= 1 && la <= 180)) e.lookahead = "Use 1 to 180 days.";
  const od = int(d.openDays);
  if (!(od >= 1 && od <= 120)) e.openDays = "Use 1 to 120 days.";
  if (d.capOn) {
    const cap = capMinutesOf(d);
    if (!(cap >= 10 && cap <= 1440)) e.cap = `At least ${Number.isFinite(len) ? len : 20} minutes, the length of one call.`;
    else if (cap < len) e.length = "This length doesn’t fit the daily cap. Shorten the call or raise the cap.";
  }
  const to1 = d.notifyTo.trim().toLowerCase();
  if (!EMAIL_RE.test(to1) || to1.length > 254) e.notifyTo = "Check this email address.";
  d.extras.forEach((raw, i) => {
    const v = raw.trim().toLowerCase();
    if (!v) return;
    if (!EMAIL_RE.test(v) || v.length > 254) e[`extra${i}`] = "Check this email address.";
    else if (!v.endsWith("@usemingla.com")) e[`extra${i}`] = "Use a @usemingla.com address.";
    else if (v === to1 || d.extras.slice(0, i).some((x) => x.trim().toLowerCase() === v)) e[`extra${i}`] = "Already added.";
  });
  return e;
}

/** A server field (22023 DETAIL) → the draft field that shows it. */
export const SERVER_FIELD = Object.freeze({
  weekdays: "days", start_minute: "from", end_minute: "to", time_zone: "tz", booker_window: "bookerTo",
  duration_minutes: "length", max_concurrent_calls: "concurrent", min_notice_minutes: "noticeHours",
  lookahead_days: "lookahead", max_open_days: "openDays", daily_cap_minutes: "cap", notify_to: "notifyTo",
  notify_extra: "extra0", enabled: "enabled",
});

const tzName = (tz) => (tz || "").split("/").pop().replace(/_/g, " ");

/** "Mon–Fri, 5:00 AM – 8:00 PM, New York time." */
export function hoursSummary(d) {
  const picked = DAYS.filter(([n]) => d.days.includes(n)).map(([, l]) => l);
  if (!picked.length) return "No days chosen.";
  const weekdaysOnly = picked.length === 5 && !d.days.includes(0) && !d.days.includes(6);
  return `${weekdaysOnly ? "Mon–Fri" : picked.join(", ")}, ${minuteLabel(int(d.from))} – ${minuteLabel(int(d.to))}, ${tzName(d.tz)} time.`;
}

/** "Up to 4 hours of calls a day (12 calls of 20 minutes)." */
export function capLine(minutes, length) {
  const n = Math.floor(minutes / length);
  const h = Math.floor(minutes / 60);
  const r = minutes % 60;
  const t = [h ? `${h} ${h === 1 ? "hour" : "hours"}` : "", r ? `${r} minutes` : ""].filter(Boolean).join(" ") || "0 minutes";
  return `Up to ${t} of calls a day (${n} ${n === 1 ? "call" : "calls"} of ${length} minutes).`;
}

const fmtWhen = (iso) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso));

/** "Last changed by Ada, 8 Dec 2026, 2:05 pm" / "by you, just now" / "No changes recorded yet." */
export function lastChangedLine(card, justSaved = false) {
  if (justSaved) return "Last changed by you, just now";
  const lc = card?.last_change;
  if (!lc || !lc.at) return "No changes recorded yet.";
  return `Last changed by ${lc.by_me ? "you" : lc.name || "a teammate"}, ${fmtWhen(lc.at)}`;
}

/** The status chip of one teammate row: { variant, label, time, fix }. */
export function teammateStatus(t, { checking = false, probeFailed = false, now = Date.now() } = {}) {
  if (checking) return { variant: "default", label: "Checking…", time: "", fix: "" };
  if (probeFailed) return { variant: "warning", label: "Couldn’t check", time: "", fix: "Google didn’t answer. Check again in a minute." };
  const at = t?.last_checked_at ? Date.parse(t.last_checked_at) : NaN;
  if (t?.readable === true) {
    const mins = Number.isFinite(at) ? Math.max(0, Math.round((now - at) / 60000)) : null;
    const time = mins === null ? "" : mins < 1 ? "Checked just now" : mins < 60 ? `Checked ${mins} min ago` : `Checked ${fmtWhen(t.last_checked_at)}`;
    return { variant: "success", label: "Can read", time, fix: "" };
  }
  if (t?.readable === false) {
    const sameDay = Number.isFinite(at) && new Date(at).toDateString() === new Date(now).toDateString();
    const clock = Number.isFinite(at) ? new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(at)) : "";
    const name = t.name || "This teammate";
    return {
      variant: "error",
      label: "Can’t read",
      time: Number.isFinite(at) ? (sameDay ? `Seen today, ${clock}` : `Seen ${fmtWhen(t.last_checked_at)}`) : "",
      fix: `Not counted until fixed: ${name} isn’t offered or given calls. Share ${name}’s calendar with the connected Google account, then check again.`,
    };
  }
  return { variant: "draft", label: "Not checked", time: "", fix: "" };
}

/** Every teammate on the card is unreadable (the card shows its error banner). */
export const allTeammatesUnreadable = (card) =>
  Array.isArray(card?.teammates) && card.teammates.length > 0 && card.teammates.every((t) => t.readable === false);
