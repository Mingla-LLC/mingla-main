// Issue #4931 — what Admin's Push page shows, worked out from the server's
// answers (admin_push_home_v1, admin_push_schedule_v1, admin_push_sent_v1).
//
// Pure module: no React, no Supabase, so the plain node tests run it.

import { PUSH_BODY_MAX, PUSH_BUTTON_MAX, PUSH_TITLE_MAX, PUSH_TODO_MAX, pushReach, sendsToExplorers, sendsToHosts } from "./pushDestinations.js";
import { checkLaterTime, utcToZonedInputs } from "./scheduleTime.js";

/** The clock the schedule, and every new push, is set in. */
export const LAGOS = "Africa/Lagos";
export const LOCK_SCREEN_MAX = 178;

export const PUSH_TABS = Object.freeze([
  Object.freeze({ id: "schedule", label: "Schedule" }),
  Object.freeze({ id: "automatic", label: "Automatic" }),
  Object.freeze({ id: "sent", label: "Sent" }),
]);
export const WHO = Object.freeze([
  Object.freeze({ id: "everyone", label: "Everyone" }),
  Object.freeze({ id: "hosts", label: "Hosts" }),
  Object.freeze({ id: "explorers", label: "Explorers" }),
  Object.freeze({ id: "team", label: "Team" }),
]);
const AUDIENCE = Object.freeze({ hosts: "Hosts", explorers: "Explorers", both: "Hosts and explorers", creators: "Creators and Locals" });
export const audienceWords = (value) => AUDIENCE[value] || "";

// ── Words and times ──────────────────────────────────────────────────────────

export const count = (n) => Number(n).toLocaleString("en-US");
export const plural = (n, one, many = `${one}s`) => `${count(n)} ${Number(n) === 1 ? one : many}`;
/** Did the server record this number? null means nothing was recorded, never 0. */
export const recorded = (n) => typeof n === "number" && Number.isFinite(n);

function parts(iso, zone, options) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, ...options }).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
}

/** "9:00 AM" on a zone's clock. */
export function clock(iso, zone = LAGOS) {
  const p = parts(iso, zone, { hour: "numeric", minute: "2-digit", hour12: true });
  return p ? `${p.hour}:${p.minute} ${p.dayPeriod}` : "";
}

/** "2026-12-24", the day an instant falls on in a zone. */
export function dayKey(iso, zone = LAGOS) {
  const p = parts(iso, zone, { year: "numeric", month: "2-digit", day: "2-digit" });
  return p ? `${p.year}-${p.month}-${p.day}` : "";
}

/** A day as { key, weekday: "Thu", date: "24", name: "Thu 24 December" }. */
function dayOf(key) {
  const noon = `${key}T12:00:00Z`;
  const p = parts(noon, "UTC", { weekday: "short", day: "numeric", month: "long" });
  return { key, weekday: p.weekday, date: p.day, name: `${p.weekday} ${p.day} ${p.month}`, long: parts(noon, "UTC", { weekday: "long" }).weekday };
}

/** The days of the strip, today first. */
export function weekDays(now, zone = LAGOS, days = 7) {
  const first = Date.parse(`${dayKey(now, zone)}T12:00:00Z`);
  return Array.from({ length: days }, (_, i) => dayOf(new Date(first + i * 86400000).toISOString().slice(0, 10)));
}

/** "Fri 9:00 AM" this week, "8 Jan, 9:00 AM" after it. */
export function shortWhen(iso, now, zone = LAGOS) {
  const day = weekDays(now, zone).find((d) => d.key === dayKey(iso, zone));
  return day ? `${day.weekday} ${clock(iso, zone)}` : sentWhen(iso, zone, now);
}

/** "24 Dec", with the year when it isn't this one. */
export function shortDay(iso, zone = LAGOS, now = new Date().toISOString()) {
  const p = parts(iso, zone, { day: "numeric", month: "short", year: "numeric" });
  if (!p) return "";
  return `${p.day} ${p.month}${p.year === parts(now, zone, { year: "numeric" })?.year ? "" : ` ${p.year}`}`;
}

/** "24 Dec, 7:00 PM". */
export const sentWhen = (iso, zone = LAGOS, now) => (Number.isFinite(Date.parse(iso)) ? `${shortDay(iso, zone, now)}, ${clock(iso, zone)}` : "");

/** The part of a message a lock screen shows: cut at a word, as the server cuts it (tested against it). */
export function lockScreenText(body, max = LOCK_SCREEN_MAX) {
  const text = String(body || "").replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const words = cut.includes(" ") ? cut.slice(0, cut.lastIndexOf(" ")) : text.slice(0, max);
  return words.replace(/[\uD800-\uDBFF]$/, "").trimEnd();
}

// ── The address: #/push?tab=sent&who=hosts&day=2026-12-25 ────────────────────

export function readPushQuery(search) {
  const params = new URLSearchParams(search || "");
  const pick = (list, value) => (list.some((x) => x.id === value) ? value : list[0].id);
  const day = params.get("day") || "";
  return {
    tab: pick(PUSH_TABS, params.get("tab")),
    who: pick(WHO, params.get("who")),
    day: /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "",
  };
}

export function writePushQuery({ tab, who, day }) {
  const params = new URLSearchParams();
  if (tab && tab !== PUSH_TABS[0].id) params.set("tab", tab);
  if (who && who !== WHO[0].id) params.set("who", who);
  if (day && tab === PUSH_TABS[0].id) params.set("day", day);
  return params.toString();
}

// ── Strip ────────────────────────────────────────────────────────────────────

const PROBLEM = Object.freeze({
  failed: (x) => `“${x.title}” did not go out`,
  late: (x) => `“${x.title}” is late and has not gone out`,
  push_failed: (x) => `“${x.title}” missed some phones`,
  needs_fixing: (x) => `“${x.title}” paused itself`,
  settings_unread: (x) => x.title,
});

/** Under the alerts that wait for their settings: since when, and what becomes of them. Nobody has to do anything. */
function waitingNote(x, now) {
  const since = dayKey(x.at) === dayKey(now) ? clock(x.at) : sentWhen(x.at, LAGOS, now);
  // Not true while whether a person may get them cannot be read.
  const emails = x.emails_held ? "" : "Emails and texts are not held. ";
  const rest = Number(x.count) === 1
    ? `It goes out by itself once the settings can be read. ${emails}If its moment passes first, as with “Starts in 2 hours”, it is dropped.`
    : `They go out by themselves once the settings can be read. ${emails}Any whose moment passes first, as with “Starts in 2 hours”, are dropped.`;
  return `${since ? `Since ${since}. ` : ""}${rest}`;
}

/** Everything that needs someone, the server's list first, then pushes that will run late. One with a `note` has nothing to open. */
export function attentionItems(home, schedule, now = new Date().toISOString()) {
  const listed = (home?.attention || []).map((x) => ({
    key: `${x.kind}:${x.id}:${x.problem}`,
    kind: x.kind,
    id: x.id,
    problem: x.problem,
    at: x.at,
    words: (PROBLEM[x.problem] || PROBLEM.failed)(x),
    ...(x.problem === "settings_unread" ? { note: waitingNote(x, now) } : {}),
  }));
  const late = (schedule?.pushes || []).filter((p) => p.late).map((p) => ({
    key: `push:${p.id}:runs_late`,
    kind: "push",
    id: p.id,
    problem: "runs_late",
    at: p.scheduled_for,
    words: `The ${clock(p.scheduled_for, schedule.zone)} push on ${dayOf(dayKey(p.scheduled_for, schedule.zone)).long} runs late`,
  }));
  return [...listed, ...late];
}

/** The four boxes. A read that failed says so; it is never a 0. */
export function stripView(home, now, zone = LAGOS) {
  const last = home?.last_push;
  return {
    next: home.next_push ? shortWhen(home.next_push.scheduled_for, now, zone) : "None yet",
    week: plural(home.pushes_7d, "push", "pushes"),
    last: !last ? "None yet" : recorded(last.reached) ? `${count(last.reached)} of ${count(last.people)}` : "No count yet",
  };
}

// ── Schedule ─────────────────────────────────────────────────────────────────

// A push for creators and Locals goes to people in the Explorer app, so it is under Explorers, as in Sent.
const matchesWho = (audience, who) => who === "everyone" || (audience === "both" ? who === "hosts" || who === "explorers" : audience === "creators" ? who === "explorers" : String(audience).toLowerCase() === who);

/** The day a push belongs to: today while it is going out, else the day it was set for. */
function pushDay(push, schedule) {
  const today = dayKey(schedule.now, schedule.zone);
  const day = dayKey(push.status === "sending" ? schedule.now : push.scheduled_for, schedule.zone);
  return day < today ? today : day;
}

const minutes = (label, at, zone) => {
  const m = /^(\d+):(\d+) (AM|PM)$/.exec(label || "") || /^(\d+):(\d+) (AM|PM)$/.exec(clock(at, zone));
  return m ? (Number(m[1]) % 12 + (m[3] === "PM" ? 12 : 0)) * 60 + Number(m[2]) : 0;
};

/** Joins the seven days with every push that has a time after them, so none is out of reach. */
export function withLater(schedule, pushes) {
  const shown = new Set(schedule.pushes.map((p) => p.id));
  const later = pushes.filter((p) => p.status === "scheduled" && !shown.has(p.id));
  const failed = pushes.filter((p) => p.status === "failed");
  return { ...schedule, failed, later: later.sort((a, b) => Date.parse(a.scheduled_for) - Date.parse(b.scheduled_for)) };
}

/** How many pushes and timed alerts each day has, for the bars. */
export function dayCounts(schedule) {
  const out = {};
  const add = (key, field) => { (out[key] ||= { pushes: 0, alerts: 0 })[field] += 1; };
  for (const p of schedule?.pushes || []) add(pushDay(p, schedule), "pushes");
  for (const a of schedule?.alerts || []) add(dayKey(a.at, schedule.zone), "alerts");
  return out;
}

/** One day in the order it happens: pushes already going out, then by the time shown. */
export function dayAgenda(schedule, day, who = "everyone") {
  if (!schedule) return [];
  const pushes = schedule.pushes.filter((p) => pushDay(p, schedule) === day && matchesWho(p.audience, who)).map((push) => ({
    kind: push.status === "sending" ? "sending" : "push",
    key: `push:${push.id}`,
    push,
    order: push.status === "sending" ? -1 : minutes(null, push.scheduled_for, schedule.zone),
  }));
  const alerts = schedule.alerts.filter((a) => dayKey(a.at, schedule.zone) === day && matchesWho(a.audience, who)).map((alert) => ({
    kind: "alert",
    key: `alert:${alert.alert_id}:${day}`,
    alert,
    order: minutes(alert.time, alert.at, schedule.zone),
  }));
  return [...pushes, ...alerts].sort((a, b) => a.order - b.order || (a.kind === "alert") - (b.kind === "alert"));
}

/** "Explorers · 1,479 people · waits for the 2:00 PM push". */
export function pushSub(push, schedule) {
  const before = push.waits_for && schedule.pushes.find((p) => p.id === push.waits_for.id);
  return [
    audienceWords(push.audience),
    recorded(push.people) ? plural(push.people, "person", "people") : null,
    before ? `waits for the ${clock(before.scheduled_for || before.starts_at, schedule.zone)} push` : null,
  ].filter(Boolean).join(" · ");
}

// Who the three Lagos-time alerts are for: only known when they run.
const STILL = Object.freeze({
  "stripe.kyc_stall_reminder": "Only hosts who still need it",
  "business.site_plan_reminder": "Only hosts who still need it",
  re_engagement: "Explorers who have been away",
});

export function alertSub(alert) {
  if (!alert.events) return STILL[alert.alert_id] || "Only people who still need it";
  return `${plural(alert.events.length, "event")} · up to ${plural(alert.people, "person", "people")}`;
}

/** The small word under an alert's time: whose clock it is. */
export const alertClock = (alert) => (alert.zone === null ? "event time" : alert.zone === LAGOS ? "Lagos" : String(alert.zone).split("/").pop().replaceAll("_", " "));
export const alertTime = (alert) => (/^\d/.test(alert.time) && !/before/.test(alert.time) ? alert.time : "Before doors");

/** How far a push that is going out has got: { done, total, percent } or null when it can't be counted. */
export function sendingProgress(push) {
  const total = push.audience_count ?? push.people;
  if (!recorded(total) || total <= 0) return null;
  const waiting = recorded(push.waiting) ? push.waiting : null;
  if (waiting === null) return null;
  const done = Math.max(0, total - waiting);
  return { done, total, percent: Math.round((done / total) * 100) };
}

// ── Sent ─────────────────────────────────────────────────────────────────────

/** "24 Dec, 7:00 PM · Hosts · was an announcement, emailed too". */
export function sentSub(row, now) {
  const more = [
    row.was_announcement ? "was an announcement" : null,
    recorded(row.emailed) && row.emailed > 0 ? "emailed too" : null,
    row.stopped_at ? "stopped before everyone had it" : null,
  ].filter(Boolean).join(", ");
  return [sentWhen(row.sent_at, LAGOS, now), audienceWords(row.audience), more].filter(Boolean).join(" · ");
}

export const orNoCount = (n) => (recorded(n) ? count(n) : "No count yet");

/** The same three numbers in one line, for a narrow screen. */
export function sentLine(row) {
  const said = [
    recorded(row.in_list) ? `${count(row.in_list)} in their list` : null,
    recorded(row.on_phone) ? `${count(row.on_phone)} on a phone` : null,
    recorded(row.opened) ? `${count(row.opened)} opened` : null,
  ].filter(Boolean);
  return said.length ? said.join(", ") : "No count yet";
}

/** Joins a page of 50 to what is already shown, without repeating a row. */
export function addSentPage(shown, page) {
  const seen = new Set(shown.map((r) => r.id));
  return [...shown, ...page.filter((r) => !seen.has(r.id))];
}

// ── New push ─────────────────────────────────────────────────────────────────

export function blankPush() {
  return { id: null, revision: null, audience: "hosts", importance: "news", title: "", body: "", todo: "", button: "", explorerTarget: "explore", hostTarget: "home", alsoEmail: true, when: "schedule", later: { date: "", time: "", zone: LAGOS } };
}

/** A saved push in the form. A draft has no time, so it opens on Schedule with an empty time. */
export function formFromPush(push) {
  const zone = push.timezone && push.timezone !== "UTC" ? push.timezone : LAGOS;
  return {
    id: push.id, revision: push.revision, audience: push.audience, importance: push.importance || "news", title: push.title || "", body: push.body || "",
    todo: push.todo || "", button: push.button || "", explorerTarget: push.explorer_target, hostTarget: push.host_target, alsoEmail: push.also_email === true,
    when: "schedule", later: push.scheduled_for ? { ...utcToZonedInputs(push.scheduled_for, zone), zone } : { date: "", time: "", zone },
  };
}

/** What admin_push_save_v1 takes. `scheduledFor` null saves a draft. */
export function pushPayload(form, scheduledFor) {
  return {
    title: form.title.trim(), body: form.body.trim(), audience: form.audience, importance: form.importance, todo: form.todo.trim() || null, button: form.button.trim() || null,
    also_email: form.alsoEmail && sendsToHosts(form.audience), explorer_target: form.explorerTarget, host_target: form.hostTarget, scheduled_for: scheduledFor, timezone: form.later.zone,
  };
}

/** The unsaved words "Test to me" sends: nothing about when, and never an email. */
export function pushTestPayload(form) {
  const { title, body, audience, importance, todo, button, explorer_target, host_target } = pushPayload(form, null);
  return { title, body, audience, importance, todo, button, explorer_target, host_target };
}

/** A push as it was, for putting a cancelled one back. */
export const pushAgain = (push) => ({ ...pushPayload(formFromPush(push), push.scheduled_for), also_email: push.also_email, timezone: push.timezone });

export const sameForm = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** What stops this push being saved, in words, or null. */
export function pushProblem(form) {
  if (!form.title.trim() || !form.body.trim()) return "Add a title and a message first";
  if (form.title.trim().length > PUSH_TITLE_MAX) return `Keep the title to ${PUSH_TITLE_MAX} characters`;
  if (form.body.trim().length > PUSH_BODY_MAX) return `Keep the message to ${count(PUSH_BODY_MAX)} characters`;
  if (form.todo.trim().length > PUSH_TODO_MAX) return `Keep what they need to do to ${PUSH_TODO_MAX} characters`;
  if (form.button.trim().length > PUSH_BUTTON_MAX) return `Keep the button to ${PUSH_BUTTON_MAX} characters`;
  return null;
}

/** The moment a scheduled push goes: { at } or { problem }. */
export function pushTime(form, nowMs = Date.now()) {
  const check = checkLaterTime(form.later, nowMs);
  return check.ok ? { at: check.at.toISOString() } : { problem: check.message };
}

/** Under "Who gets it". No count yet says so; it never says 0. */
export function reachWords(audience, counts) {
  if (audience === "both") return "Everyone, in the app they use. Hosts get both.";
  const { people } = pushReach(audience, counts);
  if (audience === "creators") return people === null ? "Creators and Locals. No count yet" : `Creators and Locals, ${plural(people, "person", "people")}`;
  const app = audience === "hosts" ? "the Host app" : "the Explorer app";
  return people === null ? `Everyone in ${app}` : `${plural(people, "person", "people")} in ${app}`;
}

/** Words about creators in a push to every explorer: say so, and name the choice that reaches only them. Never stops a send. */
export function creatorsHint({ audience, title, body }) {
  if (audience !== "explorers" && audience !== "both") return null;
  return /\bcreators?\b/i.test(`${title} ${body}`) ? "This goes to every explorer. For creators only, choose Creators and Locals." : null;
}

/** "Everyone has it in about ten minutes." from the live counts and the server's pace. */
export function speedWords(audience, counts, pace) {
  const { minutes: n } = pushReach(audience, counts, pace);
  if (n === null) return "";
  if (n < 5) return "Everyone has it in a few minutes.";
  if (n <= 50) {
    const round = Math.ceil(n / 5) * 5;
    return `Everyone has it in about ${round === 5 ? "five" : round === 10 ? "ten" : round} minutes.`;
  }
  const hours = Math.max(1, Math.round(n / 60));
  return `It takes about ${["", "an hour", "two hours", "three hours", "four hours", "five hours"][hours] || `${hours} hours`} to reach everyone at today’s speed.`;
}

/** Which apps the previews show, the Host app first. */
export function previewApps(audience) {
  return [sendsToHosts(audience) ? "host" : null, sendsToExplorers(audience) ? "explorer" : null].filter(Boolean);
}
