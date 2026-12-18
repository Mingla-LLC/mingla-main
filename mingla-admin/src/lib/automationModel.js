// Issue #4847 U7 (S23, S25, S31.5 to S31.10) — the pure rules the Automations page uses.
//
// What starts an automation, in words and as filter groups with counts (S23.3);
// its status (On, Off, Draft, Failing: S23.5); where it was made (S23.6); a
// blank card automation for a trigger (S23.7, S31.6); and the sending health
// per kind over the last 30 days (S23.16).

import { CARD_TOKEN_DEFS, tokenMenu } from "./mergeTokens.js";

export const STARTS = Object.freeze([
  { id: "stage_entered", label: "Stage entered" },
  { id: "grade_set", label: "Grade set" },
  { id: "call_outcome", label: "Call outcome" },
  { id: "demo_outcome", label: "Demo outcome" },
  { id: "form_submitted", label: "Form sent" },
  { id: "booking", label: "Booking" },
]);

/** #4847 S8: the starts a person can pick for a card automation (the rest are made elsewhere). */
export const EDITABLE_STARTS = Object.freeze(["stage_entered", "grade_set", "call_outcome", "demo_outcome"]);

/** #4847 S8 (M55): a demo outcome starts an automation (Held and yes, Held and not now, No-show). */
export const DEMO_OUTCOMES = Object.freeze([["yes", "Held and yes"], ["not_now", "Held and not now"], ["no_show", "No-show"]]);

export const OUTCOMES = Object.freeze([
  ["demo_booked", "Demo booked"], ["spoke_follow_up", "Spoke, follow up"], ["call_back", "Call back"],
  ["no_answer", "No answer"], ["not_interested", "Not interested"], ["wrong_number", "Wrong number"],
]);

/**
 * The tokens a card email may use (automation_validate_flow's list). #4847 M44: the shared list (lib/mergeTokens.js);
 * an automation sends as the card's owner, so the sender reads as the owner here. The old names still work.
 */
export const CARD_TOKENS = Object.freeze(tokenMenu(CARD_TOKEN_DEFS.map((d) => (
  d.key === "sender_first_name" ? { ...d, label: "Owner's first name", help: "The card's owner: an automation sends as them." }
    : d.key === "sender_name" ? { ...d, label: "Owner's full name", help: "The card's owner, in full." } : d))));

/** The filter group an automation sits in. System rows are booking reminders. */
export function startsGroup(a) {
  if (a?.system) return "booking";
  // #4847 M43: the call schedule's follow-up emails start on a call outcome (No answer on a round).
  if (a?.trigger?.kind === "call_round") return "call_outcome";
  const k = a?.trigger?.kind || (a?.form_id ? "form_submitted" : "");
  return STARTS.some((s) => s.id === k) ? k : a?.form_id ? "form_submitted" : "booking";
}

/** S23.4: what starts it, in words. */
export function startsWords(a, stageLabel = (p, s) => s) {
  const t = a?.trigger || {};
  if (a?.system) return "A demo is booked";
  if (t.kind === "stage_entered") return `${t.pipeline === "creators" ? "Creators" : "Hosts"} enters ${stageLabel(t.pipeline, t.stage)}`;
  if (t.kind === "grade_set") return `Graded ${t.grade}`;
  if (t.kind === "call_outcome") return `Call outcome: ${(OUTCOMES.find(([id]) => id === t.outcome) || [null, t.outcome])[1]}`;
  if (t.kind === "call_round") return "A call round with no answer (Call schedule)";
  if (t.kind === "demo_outcome") return `Demo outcome: ${(DEMO_OUTCOMES.find(([id]) => id === t.outcome) || [null, t.outcome])[1]}`;
  if (a?.form_id || t.kind === "form_submitted") return "A form is sent";
  return t.kind || "Not set";
}

/** #4847 M28: the two demo steps are Work cards now; their system rows stay as history, named "Retired: …". */
export const RETIRED_SYSTEM_KEYS = Object.freeze(["booking_confirmation", "one_hour_confirmation"]);
export function isRetiredSystem(a) {
  return !!a && (RETIRED_SYSTEM_KEYS.includes(a.system_key) || (!!a.system && /^Retired:/.test(String(a.name || ""))));
}

/** S23.5: On, Off, Draft or Failing. Failing wins: its last run errored. #4847 M28: Retired. */
export function statusOf(a) {
  if (isRetiredSystem(a)) return "Retired";
  if (a?.failing_since) return "Failing";
  if (a?.system) return "On";
  if (a?.status === "draft" || (!a?.live_version && !a?.on)) return "Draft";
  return a?.on ? "On" : "Off";
}

/** S23.6: where it was made. */
export function madeIn(a) {
  if (a?.system) return "System";
  if (a?.form_id || a?.origin === "form") return "Forms";
  if (a?.origin === "grading") return "Grading";
  return "Pipeline";
}

/** S23.3: the count per group, every group listed even at 0. */
export function startsCounts(list) {
  const counts = Object.fromEntries(STARTS.map((s) => [s.id, 0]));
  for (const a of list || []) counts[startsGroup(a)] = (counts[startsGroup(a)] || 0) + 1;
  return counts;
}

/** S31.6: a blank card automation that starts on `kind`. */
export function blankAutomation(kind = "stage_entered", at = null) {
  // #4847 P9: "Automations for this stage" on a Pipeline column starts it on that stage.
  const pipeline = at?.pipeline === "creators" ? "creators" : "hosts";
  const trigger = kind === "grade_set" ? { kind, grade: "A" }
    : kind === "call_outcome" ? { kind, outcome: "spoke_follow_up" }
    : kind === "demo_outcome" ? { kind, pipeline: "hosts", outcome: "no_show" }
    : { kind: "stage_entered", pipeline: at?.stage ? pipeline : "hosts", stage: at?.stage || "contacted" };
  return { id: null, name: "", origin: kind === "grade_set" ? "grading" : "pipeline", trigger, filters: {}, stops: { booked: true, replied: true, unsub: true, stage: true }, flow: { v: 1, steps: [] }, draft_rev: 0 };
}

/** S23.16: sent, skipped, stopped and waiting per kind, last 30 days. */
export function sendsHealth(rows, now = Date.now()) {
  const since = now - 30 * 86_400_000;
  const out = {};
  for (const r of rows || []) {
    const at = Date.parse(r.sent_at || r.due_at || "") || now;
    if (at < since) continue;
    const kind = r.kind === "booking_reminder" ? "Booking reminders" : "Automation emails";
    const bucket = (out[kind] ||= { sent: 0, skipped: 0, stopped: 0, waiting: 0, held: 0 });
    const s = String(r.status || "");
    if (s === "sent") bucket.sent += 1;
    else if (s === "skipped") bucket.skipped += 1;
    else if (s === "cancelled" || s === "stopped") bucket.stopped += 1;
    else if (s === "held") bucket.held += 1;
    else bucket.waiting += 1;
  }
  return out;
}

/** The email steps of a flow, in order (branches walked). */
export function emailStepsOf(flow) {
  const out = [];
  const walk = (list) => (list || []).forEach((s) => { if (s.type === "email") out.push(s); if (s.type === "branch") { walk(s.yes); walk(s.no); } });
  walk(flow?.steps);
  return out;
}

/** #4847 P9: the automations that start when a card enters one stage (a Pipeline column's menu). */
export function startsOnStage(list, pipeline, stage) {
  const p = pipeline === "creators" ? "creators" : "hosts";
  return (list || []).filter((a) => !a?.system && a?.trigger?.kind === "stage_entered" && (a.trigger.pipeline === "creators" ? "creators" : "hosts") === p && a.trigger.stage === stage);
}

/**
 * #4847 M43: the call schedule's follow-up emails (one automation, six emails: round 1 to 6). They ship as a draft
 * that is not live; publishing is the approval and switches them on.
 */
export function isRoundEmails(a) {
  return a?.trigger?.kind === "call_round";
}
/** Its state in words: waiting for approval, on (with the version), or off. */
export function roundEmailsState(a) {
  if (!a) return { key: "missing", words: "Not set up" };
  const live = a.live_version != null && (a.on ?? a.enabled) && a.status !== "draft";
  if (a.live_version == null || a.status === "draft") return { key: "waiting", words: "Waiting for approval" };
  if (live) return { key: "on", words: `On · v${a.live_version}` };
  return { key: "off", words: `Off · v${a.live_version}` };
}
