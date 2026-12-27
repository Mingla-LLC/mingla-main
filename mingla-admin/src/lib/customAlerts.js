// Issue #4931 — alerts the team builds: the fixed lists the builder offers and
// what it says about them. Nobody types a query: every start and condition is
// one named function on the server, and these ids are its names
// (custom_alerts.starts, .wait, .conditions, .opens, .how_often).
//
// Pure module: no React, no Supabase, so the plain node tests run it.

import { ALERT_TITLE_MAX, wordsProblem } from "./pushAlerts.js";
import { count, plural, recorded } from "./pushPage.js";

export const NAME_MAX = 80;
export const CUSTOM_BODY_MAX = 178;
export const BUTTON_MAX = 24;
/** Turning one on asks first above this many people a day. */
export const TOO_MANY_A_DAY = 50;

const freeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
};
const list = (rows) => rows.map(([id, label]) => ({ id, label }));

const D = {
  host: { name: "host", sample: "Ada" },
  brand: { name: "brand", sample: "Lantern Room" },
  event: { name: "event", sample: "Supper Club" },
  date: { name: "date", sample: "Sat 9 Jan" },
  followers: { name: "followers", sample: "50" },
  name: { name: "name", sample: "Tobi" },
  city: { name: "city", sample: "Lagos" },
  theirHost: { name: "host", sample: "Lantern Room" },
};

export const APPS = freeze([{ id: "host", label: "Hosts" }, { id: "explorer", label: "Explorers" }]);

export const WAITS = freeze(list([["now", "Straight away"], ["1h", "1 hour later"], ["morning", "The next morning"], ["2d", "2 days later"], ["3d", "3 days later"], ["7d", "7 days later"]]));
export const WAITS_BEFORE = freeze(list([["before_1d", "The day before"], ["before_2d", "2 days before"], ["before_3d", "3 days before"], ["before_7d", "7 days before"]]));
export const HOW_OFTEN = freeze(list([["once", "Once per person, ever"], ["each", "Once for each one"], ["weekly", "At most once a week"]]));

// `units` is what one start is, for the count. `overlap` names a built-in
// alert that already covers that moment (push_alerts.id); it warns, never blocks.
const DAILY_COUNT = { alert: "business.daily_count", words: "Hosts already get followers in their Daily count." };
export const STARTS = freeze({
  host: [
    { id: "brand_created", label: "A host creates a brand", unit: ["brand", "brands"], details: [D.host, D.brand],
      conditions: list([["no_event_live", "Has no event live yet"], ["no_bank", "Has no bank account connected"], ["website_unfinished", "Has not finished their website"], ["in_lagos", "Runs events in Lagos"]]) },
    { id: "event_live", label: "An event goes live", unit: ["event", "events"], event: true, details: [D.host, D.brand, D.event, D.date],
      conditions: list([["no_ticket_or_rsvp", "Has no ticket or RSVP yet"], ["no_cover", "Has no cover photo"], ["first_event", "Is their first event"], ["next_7_days", "Is in the next 7 days"]]) },
    { id: "event_coming_up", label: "An event is coming up", unit: ["event date", "event dates"], event: true, before: true, details: [D.host, D.brand, D.event, D.date],
      conditions: list([["under_half_sold", "Is less than half sold"], ["nobody_on_door", "Has nobody on the door team"], ["first_event", "Is their first event"]]),
      overlap: { alert: "business.event_day", words: "Hosts already get Your event is today." } },
    { id: "brand_followed", label: "Someone follows a brand", unit: ["follow", "follows"], details: [D.host, D.brand, D.followers],
      conditions: list([["follower_10_50_100", "Is their 10th, 50th or 100th follower"], ["no_event_live", "Has no event live yet"]]),
      overlap: { ...DAILY_COUNT, unless: "follower_10_50_100" } },
    { id: "no_new_event", label: "A brand has no new event for 30 days", unit: ["brand", "brands"], details: [D.host, D.brand],
      conditions: list([["sold_before", "Has sold a ticket before"], ["followers_20", "Has 20 or more followers"]]) },
  ],
  explorer: [
    { id: "joined", label: "Someone joins Mingla", unit: ["person", "people"], details: [D.name, D.city],
      conditions: list([["no_ticket", "Has no ticket yet"], ["follows_nobody", "Follows nobody yet"], ["in_lagos", "Lives in Lagos"], ["push_on", "Has push on"]]),
      overlap: { alert: "onboarding_incomplete", words: "People who don’t finish signing up already get a nudge." } },
    { id: "saved", label: "Someone saves a plan or event", unit: ["save", "saves"], event: true, savedOnly: true, details: [D.name, D.event],
      conditions: list([["no_ticket_for_it", "Has no ticket for it yet"], ["next_7_days", "It is in the next 7 days"], ["still_has_tickets", "It still has tickets"]]) },
    { id: "got_ticket", label: "Someone gets a ticket", unit: ["order", "orders"], event: true, host: true, details: [D.name, D.event, D.date, D.theirHost],
      conditions: list([["first_ticket", "Is their first ticket"], ["bought_one", "Bought only one ticket"], ["not_following_host", "Does not follow the host"]]),
      overlap: { alert: "buyer_purchase_confirmation", words: "Buyers already get Ticket confirmed at this moment.", wait: "now" } },
    { id: "checked_in", label: "Someone is checked in", unit: ["person", "people"], event: true, host: true, details: [D.name, D.event, D.theirHost],
      conditions: list([["not_following_host", "Does not follow the host"], ["first_event", "Is their first event"]]) },
    { id: "followed_host", label: "Someone follows a host", unit: ["follow", "follows"], host: true, details: [D.name, D.theirHost],
      conditions: list([["no_ticket_from_them", "Has no ticket from them"], ["host_event_live", "That host has an event live"]]) },
  ],
});

// `needs`: only offered where the start is about an event or a host.
export const OPENS = freeze({
  host: [{ id: "create_event", label: "Create an event" }, { id: "event", label: "The event", needs: "event" }, { id: "brand", label: "The brand" }, { id: "payments", label: "Payments" }, { id: "website", label: "Website" },
    { id: "discounts", label: "Discounts" }, { id: "followers", label: "Followers" }, { id: "community", label: "Help & Support" }, { id: "home", label: "Home" }],
  explorer: [{ id: "explore", label: "Explore" }, { id: "event", label: "The event", needs: "event" }, { id: "host", label: "The host", needs: "host" }, { id: "tickets", label: "Their tickets" },
    { id: "likes", label: "Likes" }, { id: "discover", label: "Discover" }, { id: "profile", label: "Profile" }],
});

export const startOf = (a) => STARTS[a.app].find((s) => s.id === a.starts) || STARTS[a.app][0];
export const waitsFor = (a) => (startOf(a).before ? WAITS_BEFORE : WAITS);
export const opensFor = (a) => OPENS[a.app].filter((o) => !o.needs || startOf(a)[o.needs]);
const labelIn = (rows, id) => rows.find((r) => r.id === id)?.label || "";

export function blankAlert(app = "host") {
  return { id: null, revision: null, name: "", app, starts: STARTS[app][0].id, wait: "now", conditions: [], title: "", body: "", button: "", opens: OPENS[app][0].id, how_often: "once", sound: "quiet" };
}

/** Changing who or the start clears what belonged to the old one, so nothing left over is ever saved. */
export function withStart(alert, app, starts = STARTS[app][0].id) {
  const next = { ...alert, app, starts, conditions: [] };
  if (!waitsFor(next).some((w) => w.id === next.wait)) next.wait = waitsFor(next)[0].id;
  if (!opensFor(next).some((o) => o.id === next.opens)) next.opens = opensFor(next)[0].id;
  return next;
}

export const IDEAS = freeze([
  { name: "No event after 3 days", app: "host", starts: "brand_created", wait: "3d", conditions: ["no_event_live"], title: "{brand} is ready for its first event", body: "It takes about five minutes, and Ari can help you write it.", button: "Create an event", opens: "create_event", how_often: "once" },
  { name: "Live, but nobody yet", app: "host", starts: "event_live", wait: "2d", conditions: ["no_ticket_or_rsvp"], title: "Get {event} moving", body: "Nobody has a ticket yet. Share your link with ten people who would come.", button: "Share your event", opens: "event", how_often: "each" },
  { name: "Joined, no ticket yet", app: "explorer", starts: "joined", wait: "3d", conditions: ["no_ticket"], title: "Your first night out is waiting", body: "See what’s on near you this week.", button: "See what’s on", opens: "explore", how_often: "once" },
  { name: "Went, but not following", app: "explorer", starts: "checked_in", wait: "morning", conditions: ["not_following_host"], title: "How was {event}?", body: "Follow {host} and hear about the next one first.", button: "Follow them", opens: "host", how_often: "each" },
]);
export const fromIdea = (idea) => ({ ...blankAlert(idea.app), ...idea, conditions: [...idea.conditions] });

/** A saved alert in the builder, and a copy of one (which starts as a draft). */
export function formFromAlert(alert) {
  const keep = blankAlert(alert.app);
  return Object.fromEntries(Object.keys(keep).map((key) => [key, key === "button" ? alert.button || "" : key === "conditions" ? [...alert.conditions] : alert[key] ?? keep[key]]));
}
export const copyOf = (form) => ({ ...form, id: null, revision: null, name: `Copy of ${form.name}`.slice(0, NAME_MAX) });

export function alertPayload(form) {
  return { name: form.name.trim(), app: form.app, starts: form.starts, wait: form.wait, conditions: form.conditions, title: form.title.trim(), body: form.body.trim(), button: form.button.trim() || null, opens: form.opens, how_often: form.how_often, sound: form.sound };
}
/** What the count depends on (opening the event leaves out saved places). The same rule, the same key: nothing is counted twice. */
export const ruleOf = (form) => ({ app: form.app, starts: form.starts, wait: form.wait, conditions: form.conditions, how_often: form.how_often, opens: form.opens });

const lowerFirst = (text) => text.slice(0, 1).toLowerCase() + text.slice(1);

/** "A host creates a brand, 3 days later. Only if: has no event live yet". */
export function sayAlert(alert) {
  const start = startOf(alert);
  const wait = alert.wait === "now" ? "" : `, ${lowerFirst(labelIn(waitsFor(alert), alert.wait))}`;
  const only = alert.conditions.map((id) => lowerFirst(labelIn(start.conditions, id))).filter(Boolean);
  return `${start.label}${wait}${only.length ? `. Only if: ${only.join(", ")}` : ""}`;
}

/** What stops it being saved: { field, message, detail?, closest? } or null. */
export function builderProblem(form) {
  if (!form.name.trim()) return { field: "name", message: "Name this alert" };
  return wordsProblem(form, startOf(form).details, CUSTOM_BODY_MAX);
}

/** The built-in alert this one would sit next to, or null. */
export function overlapOf(form) {
  const overlap = startOf(form).overlap;
  if (!overlap || (overlap.wait && overlap.wait !== form.wait) || (overlap.unless && form.conditions.includes(overlap.unless))) return null;
  return overlap;
}

/** Saves of places and ideas have no event, so an event condition leaves them out. */
export function savedEventsOnly(form) {
  return Boolean(startOf(form).savedOnly) && (form.conditions.length > 0 || form.opens === "event");
}

/** The box beside the builder. `counted` is admin_custom_alert_count_v1's answer. */
export function estimateView(form, counted) {
  const [one, many] = startOf(form).unit;
  if (!counted || !recorded(counted.fits)) {
    return { lead: "Last 30 days", number: "Couldn’t count this one", note: counted && recorded(counted.happened) ? `It started ${plural(counted.happened, "time")}. You can still turn it on.` : "You can still turn it on." };
  }
  return {
    lead: "Last 30 days, it would have gone to",
    number: `${counted.fits > 0 ? "About " : ""}${plural(counted.fits, one, many)}`,
    note: recorded(counted.reached) ? `Out of ${count(counted.reached)} that reached the wait.` : `Out of ${count(counted.happened)}.`,
  };
}
export const reachesTooMany = (counted) => recorded(counted?.people_per_day) && counted.people_per_day > TOO_MANY_A_DAY;

/** What a save would do to the people already in the wait, or null. Changing words never does. */
export function dropsTheWait(saved, form) {
  if (!saved || saved.state !== "on" || !(saved.waiting > 0)) return null;
  const rule = (a) => JSON.stringify([a.app, a.starts, a.wait, [...a.conditions].sort()]);
  return rule(saved) === rule(form) ? null : saved.waiting;
}

const PAUSED = Object.freeze({
  opens_moved: "the screen it opens has moved",
  starts_moved: "what starts it has changed",
  condition_moved: "one of its conditions has changed",
  kept_failing: "it kept failing",
});
/** The line under its name: why it isn't sending, or null when it is. */
export function pausedWords(alert) {
  if (alert.state === "needs_fixing") return `Paused: ${PAUSED[alert.paused_reason] || "it stopped working"}`;
  if (alert.state === "draft") return "Draft, not sending";
  return null;
}

export { ALERT_TITLE_MAX as TITLE_MAX };
