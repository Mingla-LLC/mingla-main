// Issue #4931 — Mingla's own alerts on Admin's Push page: the list, the words
// someone is typing, and what is wrong with them before they are saved. The
// server checks the same things again (admin_push_alert_save_v1).
//
// Pure module: no React, no Supabase, so the plain node tests run it.

import { LAGOS, count, dayKey, plural, recorded, weekDays } from "./pushPage.js";

export const ALERT_TITLE_MAX = 65;
export const ALERT_BODY_MAX = 300;
/** Turning off an alert asks first when about this many people a day count on it. */
export const MANY_PEOPLE_A_DAY = 10;

export const SOUNDS = Object.freeze([
  Object.freeze({ id: "sound", label: "Sound" }),
  Object.freeze({ id: "quiet", label: "Quiet" }),
  Object.freeze({ id: "list", label: "List only" }),
]);

/** Which of the three an alert may use. The database refuses the others too. */
export function soundsFor(alert) {
  if (alert.original_sound === "list") return SOUNDS.filter((s) => s.id === "list");
  return alert.always_on ? SOUNDS.filter((s) => s.id !== "list") : SOUNDS;
}

const lowerFirst = (text) => text.slice(0, 1).toLowerCase() + text.slice(1);

/** "9:00 AM on the day, where the event is" or "The moment a ticket sells". */
export function alertGoes(alert) {
  if (!alert.time) return alert.goes;
  return `${alert.time.label}${alert.time.zone === LAGOS ? " in Lagos," : ""} ${lowerFirst(alert.goes)}`;
}

/** Under the word boxes: who keeps their own words. `translated` is the server's list of language codes. */
export function translatedNote(translated) {
  if (!translated?.length) return null;
  const who = translated.length === 1 && translated[0] === "es" ? "Spanish keeps its own."
    : translated.length === 1 ? "The other language keeps its own."
      : `The other ${translated.length} languages keep their own.`;
  return `This changes the English words. ${who}`;
}

/** The sentence under "When it goes". A timed one already shows its time in the box above. */
export function alertGoesNote(alert) {
  if (!alert.time) return `${alert.goes}.`;
  if (alert.time.zone === "event") return alert.goes.includes("where the event is") ? `${alert.goes}.` : `${alert.goes}, where the event is.`;
  return `${alert.goes}. Lagos time.`;
}

// Names that keep their capital inside "Open …".
const NAMES = /^(Mingla|Local|Creator|Till|RSVP|Work|Explore|Discover)/;
/** The preview's button for a built-in alert: "The order" becomes "Open order". */
export function opensButton(opens) {
  const what = opens.replace(/^(The|Their|Your) /, "");
  return `Open ${NAMES.test(what) ? what : lowerFirst(what)}`;
}

const folded = (text) => String(text || "").toLowerCase().replaceAll("’", "'");

/** The groups in the server's order, with only the alerts that fit the filter and the search. */
export function groupAlerts({ groups = [], alerts = [] } = {}, who = "everyone", search = "") {
  const q = folded(search).trim();
  const fits = (a) => (who === "everyone" || a.audience.toLowerCase() === who)
    && (!q || folded([a.name, a.goes, a.group, ...(a.words || []).flatMap((w) => [w.title, w.body])].join(" ")).includes(q));
  return groups.map((name) => ({ name, alerts: alerts.filter((a) => a.group === name && fits(a)) })).filter((g) => g.alerts.length);
}

const share = (part, whole) => (recorded(part) && recorded(whole) && whole > 0 ? `${Math.round((part / whole) * 100)}%` : null);
/** Of the people it went to, whose phone took it. null = nothing recorded. */
export const phoneShare = (alert) => share(alert.phone?.accepted, alert.phone?.people);
export const openedShare = (alert) => share(alert.opened_30d, alert.sent_30d);

// ── Details in the words ─────────────────────────────────────────────────────

/** How many letters apart two names are (the server's own measure). */
export function lettersApart(a, b) {
  let was = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) row.push(Math.min(row[j - 1] + 1, was[j] + 1, was[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)));
    was = row;
  }
  return was[b.length];
}

export function closestDetail(name, details) {
  const near = details
    .map((d) => ({ name: d.name, apart: lettersApart(name.toLowerCase(), d.name.toLowerCase()) }))
    .filter((d) => d.apart <= Math.max(1, Math.floor(d.name.length / 2)))
    .sort((a, b) => a.apart - b.apart || (a.name < b.name ? -1 : 1));
  return near[0]?.name ?? null;
}

/** The first detail these words use that the alert doesn't have, as the server reports it, or null. */
export function unknownDetail({ title, body }, details) {
  const known = new Set(details.map((d) => d.name));
  for (const [field, text] of [["title", title], ["body", body]]) {
    const bad = [...text.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]).filter((name) => !known.has(name)).sort();
    if (/[{}]/.test(text.replace(/\{[^{}]+\}/g, ""))) bad.unshift("");
    if (bad.length) return { field, detail: bad[0], closest: bad[0] ? closestDetail(bad[0], details) : null };
  }
  return null;
}

/** What to tell the person about it. */
export function unknownDetailWords({ detail, closest }) {
  if (!detail) return "There’s a { or } on its own. Take it out, or finish the detail’s name.";
  return `“${detail}” isn’t a detail this alert has.${closest ? ` Did you mean ${closest}?` : ""}`;
}

/** What is wrong with one outcome's words: { field, message, closest?, detail? } or null. */
export function wordsProblem(words, details, bodyMax = ALERT_BODY_MAX) {
  if (!words.title.trim()) return { field: "title", message: "Add a title" };
  if (!words.body.trim()) return { field: "body", message: "Add a message" };
  if (words.title.trim().length > ALERT_TITLE_MAX) return { field: "title", message: `Keep the title to ${ALERT_TITLE_MAX} characters` };
  if (words.body.trim().length > bodyMax) return { field: "body", message: `Keep the message to ${bodyMax} characters` };
  const bad = unknownDetail(words, details);
  return bad ? { ...bad, message: unknownDetailWords(bad) } : null;
}

/** The words with each detail's sample put in, for the preview. An unknown one stays as typed. */
export function fillSample(text, details) {
  const sample = new Map(details.map((d) => [d.name, d.sample]));
  return text.replace(/\{([^{}]+)\}/g, (all, name) => (sample.has(name) ? sample.get(name) : all));
}

/** Puts {name} in at the cursor. Returns the new text and where the cursor goes. */
export function insertDetail(text, start, end, name) {
  const from = Math.min(start ?? text.length, text.length);
  const to = Math.max(from, Math.min(end ?? from, text.length));
  return { text: `${text.slice(0, from)}{${name}}${text.slice(to)}`, cursor: from + name.length + 2 };
}

// ── The drawer's draft ───────────────────────────────────────────────────────

export const editableWords = (alert) => (alert.words || []).filter((w) => !w.fixed);

export function alertDraft(alert) {
  return {
    words: Object.fromEntries(editableWords(alert).map((w) => [w.variant, { title: w.title, body: w.body }])),
    sound: alert.sound,
    send_time: alert.time?.value ?? null,
  };
}

/** Only what changed, as admin_push_alert_save_v1 takes it. Back to the original is null. */
export function alertChanges(alert, draft) {
  const changes = {};
  const words = {};
  for (const w of editableWords(alert)) {
    const now = draft.words[w.variant];
    if (!now || (now.title === w.title && now.body === w.body)) continue;
    words[w.variant] = now.title === w.original.title && now.body === w.original.body ? null : { title: now.title, body: now.body };
  }
  if (Object.keys(words).length) changes.words = words;
  if (draft.sound !== alert.sound) changes.sound = draft.sound;
  if (alert.time && draft.send_time !== alert.time.value) changes.send_time = draft.send_time;
  return changes;
}

export const hasChanges = (changes) => Object.keys(changes).length > 0;

/** The first outcome whose changed words can't be saved: { variant, field, message, … } or null. */
export function draftProblem(alert, draft) {
  const { words = {} } = alertChanges(alert, draft);
  for (const w of editableWords(alert)) {
    if (!words[w.variant]) continue;
    const problem = wordsProblem(words[w.variant], w.details);
    if (problem) return { variant: w.variant, ...problem };
  }
  return null;
}

/** The server's refusal of one field, in the same shape as draftProblem, or null when it isn't about words. */
export function serverWordsProblem(error, alert) {
  const code = error?.code;
  const raw = error?.raw?.details;
  if (code === "unknown_detail") {
    let said = null;
    try { said = JSON.parse(raw); } catch { said = null; }
    if (!said) return null;
    return { variant: said.variant, field: said.field, detail: said.detail, closest: said.closest, message: unknownDetailWords(said) };
  }
  const field = { title_required: "title", title_too_long: "title", message_required: "body", message_too_long: "body" }[code];
  const variant = editableWords(alert).some((w) => w.variant === raw) ? raw : editableWords(alert)[0]?.variant;
  return field ? { variant, field, message: error.message } : null;
}

// ── Turning one off ──────────────────────────────────────────────────────────

/** Who would have got it, when that is enough people to ask about first. null = just turn it off. */
export function turnOffAsk(alert, schedule) {
  const lines = (schedule?.alerts || []).filter((a) => a.alert_id === alert.id && recorded(a.people) && a.people > 0);
  if (lines.length) {
    const next = lines[0];
    if (next.people < MANY_PEOPLE_A_DAY) return null;
    const days = weekDays(schedule.now, schedule.zone, 7);
    const at = days.findIndex((d) => d.key === dayKey(next.at, schedule.zone));
    const when = at === 0 ? "today" : at === 1 ? "tomorrow" : at > 1 ? `on ${days[at].long}` : "next";
    return `${plural(next.people, "person", "people")} would have got it ${when}.`;
  }
  if (recorded(alert.sent_30d) && alert.sent_30d >= MANY_PEOPLE_A_DAY * 30) return `It went out ${count(alert.sent_30d)} times in the last 30 days.`;
  return null;
}
