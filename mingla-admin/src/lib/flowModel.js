// #4452 §5.1–§5.2 — the automation flow the builder edits: a tree of steps
// (email, team, wait, branch, stage) with Yes / No paths. Pure functions over
// the AutomationFlow JSON the server validates (forms_validate_flow) and the
// sender walks. Ids are minted on add and never reused (F-2).
import { emailKinds } from "../../../supabase/functions/_shared/formsContract.ts";

export const STEP_TYPES = Object.freeze([
  { type: "email", label: "Email to the person", hint: "In the Mingla style" },
  { type: "team", label: "Team alert", hint: "Their answers, reply goes to them" },
  { type: "wait", label: "Wait", hint: "Then send at 10:00 their time" },
  { type: "branch", label: "Branch", hint: "Split on an answer or what they did" },
  { type: "stage", label: "Move in the pipeline", hint: "Needs the pipeline card" },
]);

// #4847 M6 (S23.9, S23.11): a card automation (Automations page) adds the
// "task for the owner" step and can send From the card's main owner. Form
// automations keep STEP_TYPES and FROM_OPTIONS (forms_validate_flow); card
// flows are checked by automation_validate_flow.
export const CARD_STEP_TYPES = Object.freeze([
  ...STEP_TYPES,
  { type: "task", label: "Task for the owner", hint: "Lands in their Next up" },
]);
export const TASK_VERBS = Object.freeze([
  { id: "call", label: "Call" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "ask_again", label: "Ask again" },
  { id: "open", label: "Open the card" },
]);
// #4847 M6 (S23.8): what starts a card automation.
export const TRIGGER_KINDS = Object.freeze([
  { id: "stage_entered", label: "Stage entered" },
  { id: "grade_set", label: "Grade set" },
  { id: "call_outcome", label: "Call outcome" },
]);

export const FROM_OPTIONS = Object.freeze([
  { id: "creators", label: "Mingla Creators" },
  { id: "locals", label: "Mingla Locals" },
  { id: "hosts", label: "Mingla Hosts" },
  { id: "seth", label: "Seth at Mingla" },
]);
export const CARD_FROM_OPTIONS = Object.freeze([
  { id: "owner", label: "The card's owner" },
  ...FROM_OPTIONS,
]);
export const TEAM_TO = Object.freeze([
  { id: "creators_inbox", label: "Creators inbox" },
  { id: "locals_inbox", label: "Locals inbox" },
  { id: "hosts_inbox", label: "Hosts inbox" },
  { id: "owner", label: "The card owner" },
  { id: "seth", label: "Seth" },
]);
export const ACTION_BAR_OPTIONS = Object.freeze([
  { id: "auto", label: "Auto (recommended)" },
  { id: "host", label: "Host" },
  { id: "creator", label: "Creator" },
  { id: "local", label: "Local" },
  { id: "off", label: "None" },
]);
export const BRANCH_ON = Object.freeze([
  { id: "answer", label: "An answer" },
  { id: "booked", label: "They booked a call" },
  { id: "opened_last", label: "They opened the last email" },
  { id: "clicked_last", label: "They clicked the last email" },
  { id: "lead_label", label: "Lead label" },
]);
export const WAIT_UNITS = Object.freeze(["hours", "days", "weeks"]);
export const KIND_COPY = Object.freeze({
  confirmation: ["Confirmation", "Sent to everyone, straight away. No consent needed."],
  follow_up: ["Follow-up", "After a wait, so it is a marketing email: needs consent and carries an unsubscribe link."],
  team_alert: ["Team alert", "To the team inbox; Reply goes to the person."],
});
export const SAVED_TOAST = "Saved. People already in the flow keep the emails they were sent; new steps apply from their next step.";
export const STOP_RULES = Object.freeze([
  { id: "booked", label: "Book a call", locked: false },
  // #4847 M6 (S23.17): a reply logged on the card (email, WhatsApp, Instagram or a call) stops it.
  { id: "replied", label: "Reply (email, WhatsApp, Instagram or a call)", locked: false },
  { id: "unsub", label: "Unsubscribe", locked: true, always: true },
  { id: "stage", label: "Move past New in the pipeline", locked: false },
]);

/** A short random id: lower-case letters and digits, unique in `taken`. */
export function mintId(type, taken) {
  const used = new Set(taken);
  for (let i = 0; i < 50; i += 1) {
    const id = `${type.slice(0, 2)}${Math.random().toString(36).slice(2, 8)}`;
    if (/^[a-z0-9_-]{2,40}$/.test(id) && !used.has(id)) return id;
  }
  return `${type.slice(0, 2)}${Date.now().toString(36)}`;
}

/** Every step id in the tree (F-2 is checked against all of them). */
export function allIds(steps) {
  const out = [];
  const walk = (list) => (list || []).forEach((s) => {
    out.push(s.id);
    if (s.type === "branch") { walk(s.yes); walk(s.no); }
  });
  walk(steps);
  return out;
}

/** Defaults for a new step (the composer's opening line, 2 days at 10:00, …). */
export function newStep(type, flow, ctx = {}) {
  const id = mintId(type, allIds(flow.steps));
  switch (type) {
    case "email":
      return {
        id, type, name: "New email", to: "person", from: ctx.from || "creators", reply_to: "team",
        subject: "Hi {first_name}", doc: [{ id: `${id}b`, type: "rich_text", html: "<p>Hi {first_name},</p><p>Write your note here.</p>" }],
        show_answers: false, action_bar: "auto",
      };
    case "team":
      return { id, type, name: "Team alert", to: ctx.teamTo || "creators_inbox", include_answers: true };
    case "wait":
      return { id, type, n: 2, unit: "days", at10: true, skip_weekends: false };
    case "branch":
      return { id, type, cond: { on: "booked", op: "is", value: "yes" }, yes: [], no: [] };
    case "stage":
      return { id, type, stage: ctx.firstStage || "" };
    case "task":
      return { id, type, name: "Task", title: "Call them", verb: "call", due_hours: 24 };
    default:
      throw new Error(`unknown step type ${type}`);
  }
}

/**
 * Insert `step` into the list addressed by `path` ([] = top level; [branchId, "yes"|"no"]
 * for a branch path) at `index`.
 */
export function insertStep(flow, path, index, step) {
  const put = (list) => {
    const next = list.slice();
    next.splice(Math.max(0, Math.min(index, next.length)), 0, step);
    return next;
  };
  if (!path.length) return { ...flow, steps: put(flow.steps || []) };
  const [branchId, side] = path;
  return { ...flow, steps: mapTree(flow.steps || [], (s) => (s.id === branchId && s.type === "branch" ? { ...s, [side]: put(s[side] || []) } : s)) };
}

/** Remove a step (a branch goes with both its paths). */
export function removeStep(flow, id) {
  const drop = (list) => (list || []).filter((s) => s.id !== id).map((s) => (s.type === "branch" ? { ...s, yes: drop(s.yes), no: drop(s.no) } : s));
  return { ...flow, steps: drop(flow.steps) };
}

export function updateStep(flow, id, patch) {
  return { ...flow, steps: mapTree(flow.steps || [], (s) => (s.id === id ? { ...s, ...patch, id: s.id, type: s.type } : s)) };
}

export function findStep(steps, id) {
  for (const s of steps || []) {
    if (s.id === id) return s;
    if (s.type === "branch") {
      const hit = findStep(s.yes, id) || findStep(s.no, id);
      if (hit) return hit;
    }
  }
  return null;
}

function mapTree(list, fn) {
  return list.map((s) => {
    const m = fn(s);
    return m.type === "branch" ? { ...m, yes: mapTree(m.yes || [], fn), no: mapTree(m.no || [], fn) } : m;
  });
}

/** The kind of every email (F-6): confirmation before any wait on its path, else follow-up. */
export function kindsOf(flow) {
  return emailKinds({ v: 1, steps: flow?.steps || [] });
}

/** Every email step in path order (for "Send me a test": one test per step, in order). */
export function emailSteps(flow) {
  const out = [];
  const walk = (list) => (list || []).forEach((s) => {
    if (s.type === "email") out.push(s);
    if (s.type === "branch") { walk(s.yes); walk(s.no); }
  });
  walk(flow?.steps);
  return out;
}

/** A card's title (design aTitle). */
export function stepTitle(s, fields = []) {
  if (s.type === "email" || s.type === "team") return s.name || (s.type === "team" ? "Team alert" : "Email");
  if (s.type === "wait") return `Wait ${s.n} ${s.n === 1 ? s.unit.replace(/s$/, "") : s.unit}`;
  if (s.type === "stage") return "Move in the pipeline";
  if (s.type === "task") return s.title || s.name || "Task for the owner";
  if (s.type === "branch") {
    const c = s.cond || {};
    if (c.on === "answer") {
      const f = fields.find((x) => x.key === c.field_key);
      return `${f?.label || "An answer"} ${c.op === "is_not" ? "is not" : c.op === "contains" ? "includes" : "is"} ${c.value || "…"}?`;
    }
    if (c.on === "lead_label") return `Lead label is ${c.value || "…"}?`;
    return `${(BRANCH_ON.find((b) => b.id === c.on)?.label || "Branch")}?`;
  }
  return s.type;
}

/** A card's sub-line (design aSub): who it goes to and what it needs. */
export function stepSub(s, kinds) {
  if (s.type === "email") return kinds[s.id] === "follow_up" ? "To the person · follow-up, needs consent" : "To the person · confirmation";
  if (s.type === "team") return `To ${TEAM_TO.find((t) => t.id === s.to)?.label || "the team"} · reply goes to the person`;
  if (s.type === "wait") return `${s.at10 ? "Then at 10:00 in their time zone" : "Then at the same time of day"}${s.skip_weekends ? " · skips weekends" : ""}`;
  if (s.type === "branch") return "Yes and No each get their own steps";
  if (s.type === "stage") return s.stage ? `To ${s.stage}` : "Pick a stage";
  if (s.type === "task") return `In the owner's Next up${s.due_hours ? `, due in ${s.due_hours} h` : ""}`;
  return "";
}

/** "214 sent · 92% opened · 41% clicked" from admin_automation_get's per-step stats. */
export function stepStats(stats) {
  if (!stats || !stats.sent) return null;
  const pct = (n) => `${Math.round((100 * n) / stats.sent)}%`;
  return `${stats.sent} sent · ${pct(stats.opened || 0)} opened · ${pct(stats.clicked || 0)} clicked`;
}

/** A wait in words for the editor's line: "Then send at 10:00 in their time zone". */
export function totalWaitDays(steps) {
  let max = 0;
  const walk = (list, d) => {
    let days = d;
    for (const s of list || []) {
      if (s.type === "wait") days += s.unit === "hours" ? s.n / 24 : s.unit === "weeks" ? s.n * 7 : s.n;
      if (s.type === "branch") { walk(s.yes, days); walk(s.no, days); }
    }
    max = Math.max(max, days);
  };
  walk(steps, 0);
  return max;
}

/** The stops object the server stores (unsub always on; #4847: replied on unless turned off). */
export function normalizeStops(stops) {
  return { booked: stops?.booked !== false, replied: stops?.replied !== false, unsub: true, stage: stops?.stage !== false };
}

/** The design's sample person for previews and "Send me this email" (§5.7). */
export const SAMPLE_VALUES = Object.freeze({
  first_name: "Ada", name: "Ada Okafor", page: "/creators", spot: "after the steps",
  utm_source: "meta", utm_campaign: "creators-lagos-nov", form_name: "Creators: join the program",
});

// ── #4847 P7: branch steps in the card builder ─────────────────────────────
/** What a card automation can branch on (automation_validate_flow, forms_branch_true). */
export const CARD_BRANCH_ON = Object.freeze([
  Object.freeze({ id: "replied", label: "They replied since it started" }),
  Object.freeze({ id: "booked", label: "A demo was booked since it started" }),
  Object.freeze({ id: "uploads_done", label: "All five setup items are uploaded" }),
  Object.freeze({ id: "grade", label: "The card's grade is" }),
  Object.freeze({ id: "opened_last", label: "They opened the last email" }),
  Object.freeze({ id: "clicked_last", label: "They clicked the last email" }),
]);
/** Branches nest at most three deep (F-1). */
export const CARD_BRANCH_MAX_DEPTH = 3;

/** A card branch's question, as a line ("They replied since it started?", "Not: the card's grade is A?"). */
export function cardBranchLine(cond) {
  const c = cond || {};
  const on = CARD_BRANCH_ON.find((b) => b.id === c.on)?.label || "Branch";
  const what = c.on === "grade" ? `${on} ${c.value || "…"}` : on;
  return `${c.op === "is_not" ? "Not: " : ""}${what}?`;
}

/** A new card branch: Yes and No each start empty. */
export function newCardBranch(flow) {
  return { id: mintId("branch", allIds(flow.steps)), type: "branch", cond: { on: "replied", op: "is" }, yes: [], no: [] };
}

/** Move a step up or down inside the list it is in (top level or a branch path). */
export function moveStepInList(flow, id, by) {
  const shift = (list) => {
    const i = list.findIndex((s) => s.id === id);
    if (i < 0) return list.map((s) => (s.type === "branch" ? { ...s, yes: shift(s.yes || []), no: shift(s.no || []) } : s));
    const j = i + by;
    if (j < 0 || j >= list.length) return list;
    const next = list.slice();
    const [x] = next.splice(i, 1);
    next.splice(j, 0, x);
    return next;
  };
  return { ...flow, steps: shift(flow.steps || []) };
}
