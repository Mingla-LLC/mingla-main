// Issue #4847 S8 (M55) — demo outcomes and touches, as Admin shows them (pure; node tests read it).
//
// A demo's outcome is one of three choices (Held and yes, Held and not now, No-show) with an optional note. Every
// outbound call, email and WhatsApp message is one touch; a reply resets the count. At six touches with no reply the
// card's next action suggests Lost; a person confirms or dismisses it (it comes back after a few more touches).

/** The three choices staff pick from, in order, with what each one does. */
export const DEMO_OUTCOME_CHOICES = Object.freeze([
  { id: "yes", label: "Held and yes", help: "The card moves to Demo held and its next action is Send setup request." },
  { id: "not_now", label: "Held and not now", help: "The card moves to Demo held and its next action is a follow-up." },
  { id: "no_show", label: "No-show", help: "The card goes back to Reaching out and its next action is Rebook the demo." },
]);

const OUTCOME_WORDS = Object.freeze({ yes: "Held · yes", not_now: "Held · not now", no_show: "No-show", rescheduled: "Moved" });

/** A demo's outcome in a few words ("Held · yes", "No-show"), "Needs an outcome" once it ended with none, else "". */
export function outcomeWords(demo) {
  if (demo?.outcome) return OUTCOME_WORDS[demo.outcome] || "Outcome set";
  if (demo?.needs_outcome) return "Needs an outcome";
  return "";
}

/** The chip tone: a No-show and a missing outcome are due orange (with words, never colour alone). */
export function outcomeTone(demo) {
  if (demo?.outcome === "no_show" || (!demo?.outcome && demo?.needs_outcome)) return "due";
  return "plain";
}

/** Can staff set this demo's outcome now? Only once it has started and was not cancelled. */
export function canSetOutcome(demo, now = Date.now()) {
  if (!demo?.booking_id || !demo?.call_at) return false;
  if (demo.status === "cancelled" || demo.status === "declined") return false;
  const t = Date.parse(demo.call_at);
  return !Number.isNaN(t) && t <= now;
}

const CHANNEL_WORDS = Object.freeze({ email: "email", whatsapp: "WhatsApp", call: "call", phone: "call", sms: "text", instagram_dm: "Instagram message" });
export function channelWords(channel) {
  return CHANNEL_WORDS[channel] || (channel ? String(channel).replace(/_/g, " ") : "touch");
}

function day(iso, zone) {
  const t = Date.parse(iso || "");
  if (Number.isNaN(t)) return "";
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone || "Africa/Lagos", weekday: "short", day: "numeric", month: "short" }).format(t);
}

/**
 * The card's touch line: "Touches: 4, last email Tue 16 Dec, no reply since Mon 8 Dec". After a reply:
 * "Touches: 0 since their reply on Tue 16 Dec". None yet: "No touches yet".
 */
export function touchLineWords(s, zone = "Africa/Lagos") {
  if (!s || typeof s !== "object") return "";
  const n = Number(s.touches) || 0;
  const total = Number(s.total) || 0;
  if (total === 0) return "No touches yet";
  if (n === 0) return s.last_reply_at ? `Touches: 0 since their reply on ${day(s.last_reply_at, zone)}` : "Touches: 0";
  const parts = [`Touches: ${n}`];
  if (s.last_at) parts.push(`last ${channelWords(s.last_channel)} ${day(s.last_at, zone)}`);
  if (s.no_reply_since) parts.push(`no reply since ${day(s.no_reply_since, zone)}`);
  return parts.join(", ");
}

/** "2 more touches before Mark Lost is suggested" (or "" when it is not close, or already shown). */
export function untilSuggestWords(s) {
  const n = Number(s?.touches) || 0;
  const th = Number(s?.threshold) || 6;
  const left = th - n;
  if (left <= 0 || left > 2) return "";
  return `${left} more ${left === 1 ? "touch" : "touches"} with no reply and Mark Lost is suggested`;
}

/** The suggestion's prefilled reason (the server's words when it sent them). */
export function lostReason(meta) {
  if (meta?.reason) return String(meta.reason);
  const n = Number(meta?.touches) || 6;
  return `No reply after ${n} touches (calls, emails, WhatsApp)`;
}

/** The touch rules form: whole numbers in range, a list of patterns one per line. Returns { patch, problem }. */
export function touchRulesPatch(form, before) {
  const patch = {};
  const lost = Number(form.lost_after);
  const snooze = Number(form.snooze_touches);
  if (!Number.isInteger(lost) || lost < 2 || lost > 30) return { patch: null, problem: "Suggest Lost after 2 to 30 touches." };
  if (!Number.isInteger(snooze) || snooze < 1 || snooze > 20) return { patch: null, problem: "A dismissal snoozes for 1 to 20 more touches." };
  if (lost !== Number(before?.lost_after)) patch.lost_after = lost;
  if (snooze !== Number(before?.snooze_touches)) patch.snooze_touches = snooze;
  const senders = String(form.senders || "").split("\n").map((x) => x.trim()).filter(Boolean);
  if (senders.length > 40) return { patch: null, problem: "At most 40 sender patterns." };
  const old = Array.isArray(before?.auto_reply?.senders) ? before.auto_reply.senders : [];
  if (senders.join("\n") !== old.join("\n")) patch.auto_reply_senders = senders;
  return { patch: Object.keys(patch).length ? patch : null, problem: Object.keys(patch).length ? "" : "Nothing changed." };
}
