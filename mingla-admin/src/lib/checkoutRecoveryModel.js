// #4928 S6 — Admin › Money › Checkout recovery: the page's words and small rules.
// Pure module (no React, no Supabase) so the node tests can hold it to the spec
// (§4.7 and the approved design, Admin section).
import { formatMoneyMinorWhole } from "./moneyFormat";

export const PERIODS = Object.freeze([
  { value: 7, label: "Last 7 days" },
  { value: 30, label: "Last 30 days" },
  { value: 90, label: "Last 90 days" },
]);

/** The start of the last `days` days, as an ISO string (the server ends the period now). */
export function periodStart(days, now = new Date()) {
  const n = PERIODS.some((p) => p.value === Number(days)) ? Number(days) : 7;
  return new Date(now.getTime() - n * 24 * 60 * 60 * 1000).toISOString();
}

export const STAT_LABELS = Object.freeze({
  leftCheckout: "Left checkout",
  couldBeEmailed: "Could be emailed",
  boughtAfterReminder: "Bought after a reminder",
  recovered: "Recovered",
  unsubscribed: "Unsubscribed",
});

export const TABLE_COLUMNS = Object.freeze(["Host · event", "Left checkout", "Has email", "Paid later", "Recovered", "Traffic"]);

export const TRAFFIC_WORDS = Object.freeze({ mingla_ad: "Mingla ad", host_ad: "Host's own", none: "No ad" });

export function trafficWords(traffic) {
  return TRAFFIC_WORDS[traffic] || TRAFFIC_WORDS.none;
}

/** [variant, words] for a person's outcome in the people list. */
export const OUTCOME_BADGES = Object.freeze({
  waiting: ["warning", "Waiting"],
  paid_later: ["success", "Paid later"],
  recovered: ["success", "Recovered"],
  closed: ["default", "Closed"],
});

export function outcomeBadge(outcome) {
  return OUTCOME_BADGES[outcome] || ["default", "Unknown"];
}

/** The host's status chip words (spec §4.5), for a person still waiting. */
export const STATUS_WORDS = Object.freeze({
  waiting: "Not reminded yet",
  reminded: "Reminded",
  stopped: "Reminders stopped",
  unsubscribed: "Unsubscribed",
});

export function stepWords(step) {
  return step === "payment" ? "Payment" : "Your details";
}

/** "1 × VIP seat, 2 × General" from the host row's cartLines. */
export function cartWords(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return "No tickets saved";
  return lines.map((l) => `${Math.max(1, Number(l?.qty) || 1)} × ${l?.label || "Ticket"}`).join(", ");
}

/** "₦137,150" or "₦105,500 · $310" — never one sum across currencies; "—" when nothing came back. */
export function recoveredWords(list) {
  const parts = (Array.isArray(list) ? list : [])
    .filter((x) => x && typeof x.currency === "string" && Number(x.minor) > 0)
    .map((x) => formatMoneyMinorWhole(Number(x.minor), x.currency));
  return parts.length ? parts.join(" · ") : "—";
}

/** One table row's recovered amount in its own currency ("₦0" when nothing came back). */
export function rowRecoveredWords(row) {
  if (!row || typeof row.currency !== "string" || !row.currency) return "—";
  return formatMoneyMinorWhole(Number(row.recoveredMinor) || 0, row.currency);
}

/** The address a Work card opens at in Admin. */
export function workCardHref(card) {
  return card && card.id ? `#/work-board?card=${encodeURIComponent(card.id)}` : null;
}

export const PAGE_COPY = Object.freeze({
  title: "Checkout recovery",
  description: "Every host's unfinished checkouts and what came back. A Work card is made only when Mingla runs the ads.",
  switchLabel: "Checkout recovery",
  switchOnHint: "On: checkouts save as people type, reminders send, and Mingla-run campaigns get Work cards.",
  switchOffHint: "Off: nothing new is saved, no reminder sends and no early checkout signal fires.",
  empty: "Nobody left checkout in this period.",
  emptyOff: "Checkout recovery is off, so nothing new is being saved.",
  peopleHint: "Same list the host sees: no email or phone. A phone shows only on a Mingla-run campaign's Work card.",
  peopleEmpty: "Nobody from this event is on the list any more.",
});

/** Words for the switch's confirm dialog. */
export function switchQuestion(on) {
  return on
    ? { title: "Turn checkout recovery on?", body: "Checkouts start saving as people type, reminder emails send, and Mingla-run campaigns get Work cards. Counsel's sign-off should be on file first.", confirm: "Turn on" }
    : { title: "Turn checkout recovery off?", body: "Nothing new is saved, no reminder sends and no early checkout signal fires, for every host. What already came back stays.", confirm: "Turn off" };
}
