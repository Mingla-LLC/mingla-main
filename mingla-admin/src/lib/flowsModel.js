// #4847 S4 — Admin › Outreach › Flows. Pure model (no React, no Supabase): the
// tabs and their addresses, where the old Forms, Grading and Booking addresses
// go, the six starts, editing a flow's steps and its Route, the words for the
// server's checks, the Responses filters and who may open which tab.
//
// The server owns every rule. `flows_definition_problems` (M51/M52) runs on
// every draft write and every publish; what is here only keeps the editor from
// offering a move the server would refuse (Otherwise last and undeletable, a
// Route that cannot set a stage, the score never shown) and words the server's
// codes in plain language.
import { canOpenPage } from "./access.js";

// ── Tabs and addresses ──────────────────────────────────────────────────────
export const FLOWS_TABS = Object.freeze([
  { id: "flows", label: "All flows" },
  { id: "responses", label: "Responses" },
  { id: "host-types", label: "Host types" },
  { id: "question-sets", label: "Question sets" },
  { id: "calendars", label: "Calendars" },
  { id: "pages", label: "Pages" },
  { id: "results", label: "Results" },
]);

export const FLOW_BUILDER_TABS = Object.freeze([
  { id: "build", label: "Build" },
  { id: "design", label: "Design" },
  { id: "where", label: "Where it shows" },
  { id: "ads", label: "Ads and tracking" },
  { id: "preview", label: "Preview" },
  { id: "publish", label: "Publish" },
  { id: "results", label: "Results" },
  { id: "history", label: "History" },
]);

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** #/flows[/<id>][?tab=..&status=..&side=..] -> { id, tab, params }. */
export function flowsRoute(hash) {
  const m = new RegExp(`^#/flows(?:/(${UUID}))?(?:\\?(.*))?$`, "i").exec(String(hash || ""));
  if (!m) return { id: null, tab: null, params: new URLSearchParams() };
  const params = new URLSearchParams(m[2] || "");
  const tab = params.get("tab");
  const allowed = (m[1] ? FLOW_BUILDER_TABS : FLOWS_TABS).map((t) => t.id);
  return { id: m[1] ? m[1].toLowerCase() : null, tab: allowed.includes(tab) ? tab : null, params };
}

export function flowsHash(id, tab, extra = {}) {
  const q = new URLSearchParams();
  if (tab) q.set("tab", tab);
  for (const [k, v] of Object.entries(extra)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return `#/flows${id ? `/${id}` : ""}${s ? `?${s}` : ""}`;
}

// ── Old addresses ───────────────────────────────────────────────────────────
// Forms builder tabs -> the Flows builder tab that holds them now.
const FORM_TAB_TO_BUILDER = Object.freeze({
  fields: "build", automations: "build", routing: "build", aftersend: "build", ownpage: "where",
  design: "design", where: "where", publish: "publish", results: "results",
});
const GRADING_TAB_TO_FLOWS = Object.freeze({
  icps: { tab: "host-types" },
  rubrics: { tab: "question-sets" },
  bank: { tab: "question-sets", extra: { view: "bank" } },
  ungraded: { tab: "question-sets", extra: { view: "ungraded" } },
  doors: { tab: "results", extra: { view: "doors" } },
  outcomes: { tab: "results", extra: { view: "outcomes" } },
  unfinished: { tab: "responses", extra: { status: "unfinished" } },
});

function parseOld(hash) {
  const raw = String(hash || "");
  const at = raw.indexOf("?");
  const path = at >= 0 ? raw.slice(0, at) : raw;
  let params;
  try { params = new URLSearchParams(at >= 0 ? raw.slice(at + 1) : ""); } catch { params = new URLSearchParams(); }
  return { path, params };
}
function carry(params, drop, base) {
  const out = new URLSearchParams(base);
  for (const [k, v] of params) if (!drop.includes(k) && !out.has(k)) out.append(k, v);
  return out;
}

/** #/forms... -> #/flows... (an old form opens in the builder: same id). */
export function formsRedirectHash(hash) {
  const { path, params } = parseOld(hash);
  const id = new RegExp(`^#/forms/(${UUID})$`, "i").exec(path)?.[1];
  const oldTab = params.get("tab");
  if (id) {
    const tab = FORM_TAB_TO_BUILDER[oldTab] || "build";
    return `#/flows/${id.toLowerCase()}?${carry(params, ["tab"], { tab })}`;
  }
  if (oldTab === "submissions") return `#/flows?${carry(params, ["tab"], { tab: "responses" })}`;
  if (oldTab === "unfinished") return `#/flows?${carry(params, ["tab", "status"], { tab: "responses", status: "unfinished" })}`;
  const q = carry(params, ["tab"], {}).toString();
  return `#/flows${q ? `?${q}` : ""}`;
}

/** #/grading?tab=.. -> the Flows tab that holds it. */
export function gradingRedirectHash(hash) {
  const { params } = parseOld(hash);
  const target = GRADING_TAB_TO_FLOWS[params.get("tab")] || { tab: "question-sets" };
  return `#/flows?${carry(params, ["tab"], { tab: target.tab, ...(target.extra || {}) })}`;
}

/** #/booking -> Flows › Calendars. */
export function bookingRedirectHash(hash) {
  const { params } = parseOld(hash);
  return `#/flows?${carry(params, ["tab"], { tab: "calendars" })}`;
}

// ── Who may open what (the server checks again) ─────────────────────────────
// Flows are the Website area (like Forms); question sets and host types are the
// CRM area (like Grading); Calendars are owners and admins (like Booking).
// #4820 rule: the calendars (booking settings) are owners and admins only. One
// check for the Calendars tab, the #/booking redirect's target, every Calendars
// button in the builder and the flowpanel:calendars panel.
export function canOpenCalendars(access) {
  return canOpenPage(access, "booking");
}

/** Whether a workspace panel may be drawn for this person (flowpanel:calendars follows canOpenCalendars). */
export function flowPanelAllowed(panel, access) {
  if (panel && panel.kind === "flowpanel" && panel.id === "calendars") return canOpenCalendars(access);
  return true;
}

/** The first open panel this person may not see (to close it), or -1. Nothing is closed before access is known. */
export function firstRefusedPanel(panels, access) {
  if (!access || !Array.isArray(panels)) return -1;
  return panels.findIndex((p) => !flowPanelAllowed(p, access));
}

export function flowsTabsFor(access) {
  if (!access) return [];
  const forms = canOpenPage(access, "forms");
  const grading = canOpenPage(access, "grading");
  const booking = canOpenCalendars(access);
  return FLOWS_TABS.filter((t) => {
    if (t.id === "host-types" || t.id === "question-sets") return grading;
    if (t.id === "calendars") return booking;
    return forms || grading;
  });
}

// ── The six starts ──────────────────────────────────────────────────────────
export const AUDIENCES = Object.freeze([
  { value: "host", label: "Hosts" },
  { value: "creator", label: "Creators" },
  { value: "local", label: "Locals" },
  { value: "none", label: "No one yet (no lead is made)" },
]);
export const AD_GOALS = Object.freeze([
  { value: "", label: "Not for an ad" },
  { value: "leads", label: "Leads" },
  { value: "qualified_leads", label: "Qualified leads" },
  { value: "bookings", label: "Booked calls" },
]);

export const FLOW_STARTS = Object.freeze([
  { id: "qualify_route", label: "Qualify and route", hint: "About you, a question set, then Route to a booking or a page.", steps: ["details", "questions", "route", "booking", "page"] },
  { id: "lead_form", label: "Lead form", hint: "About you, then a thank-you page.", steps: ["details", "page"] },
  { id: "question_set", label: "Question set only", hint: "Questions on their own, for a call or a link.", steps: ["questions", "page"] },
  { id: "booking_page", label: "Booking page", hint: "About you, then a shared calendar.", steps: ["details", "booking"] },
  { id: "follow_on", label: "Follow-on from a tool", hint: "Opens from a tool report; About you is prefilled.", steps: ["details", "page"], entry: "tool_report" },
  { id: "blank", label: "Blank", hint: "One page. Add the rest yourself.", steps: ["page"] },
]);

export const STEP_TYPES = Object.freeze({
  details: { label: "About you", hint: "Name, WhatsApp and email. Makes or matches a card." },
  questions: { label: "Questions", hint: "A shared question set. The score is never shown." },
  route: { label: "Route", hint: "Splits into paths by grade, answer, city or card." },
  booking: { label: "Booking", hint: "A shared calendar." },
  page: { label: "Page", hint: "Heading, text, video, list and one button." },
  handoff: { label: "Hand-off", hint: "Into Mingla Host or the Explorer app." },
});
export const STEP_TYPE_LIST = Object.freeze(Object.keys(STEP_TYPES));

/** The draft a start makes. `ctx` = { audience, hostType, adGoal }. */
export function startDefinition(startId, ctx = {}) {
  const start = FLOW_STARTS.find((s) => s.id === startId) || FLOW_STARTS[FLOW_STARTS.length - 1];
  let draft = { schema: "flow/1", steps: [], design: {}, entry_points: [], tracking: {} };
  for (const type of start.steps) draft = pushStep(draft, type);
  draft.entry_points = [start.entry === "tool_report" ? { id: "tool_report", kind: "tool_report" } : { id: "own_page", kind: "own_page" }];
  if (ctx.adGoal) draft.tracking = { ad_goal: ctx.adGoal };
  if (ctx.hostType) draft.host_type = ctx.hostType;
  return wire(draft);
}

// ── Editing steps ───────────────────────────────────────────────────────────
const ENDINGS = ["page", "booking", "handoff"];

export function nextStepId(draft, type) {
  const ids = new Set((draft.steps || []).map((s) => s.id));
  const base = type === "details" ? "about_you" : type;
  if (!ids.has(base)) return base;
  let n = 2;
  while (ids.has(`${base}_${n}`)) n += 1;
  return `${base}_${n}`;
}

/** #4847 M60: About you's "Cards" choices. Cards are made only fully graded, and link by WhatsApp, email or handle first. */
export const CARD_CHOICES = Object.freeze([
  { value: "hosts", label: "Make a Hosts card" },
  { value: "creators", label: "Make a Creators card" },
  { value: "none", label: "Keep the response only" },
]);
export function defaultCard(audience) {
  return audience === "creator" ? "creators" : audience === "local" ? "none" : "hosts";
}

export function blankStep(draft, type) {
  const id = nextStepId(draft, type);
  switch (type) {
    // #4847 M60: the only card setting is "Cards" (hosts | creators | none); a Locals flow keeps none.
    case "details": return { id, type, fields: normalizeDetailFields(["name", "whatsapp", "email"]), contact_first: true, prefill: true, save_as_you_type: true, card: defaultCard(draft?.audience), lead_label: null };
    case "questions": return { id, type, mode: "graded", question_set_id: null, question_set_version: null, one_per_screen: true, show_score: false };
    case "route": return { id, type, paths: [{ id: "path_otherwise", otherwise: true, next: null, actions: [] }] };
    case "booking": return { id, type, calendar_key: null, carry_over: { name: true, phone: true, email: true, answers: true } };
    case "page": return { id, type, blocks: [{ type: "heading", text: "" }] };
    case "handoff": return { id, type, target: "host_web" };
    default: throw new Error(`unknown step type ${type}`);
  }
}

function pushStep(draft, type) {
  return { ...draft, steps: [...(draft.steps || []), blankStep(draft, type)] };
}

/** Make every plain step point at the one after it (a Route keeps its paths). Endings point nowhere. */
export function wire(draft) {
  const steps = draft.steps || [];
  const out = steps.map((s, i) => {
    if (s.type === "route") {
      const paths = (s.paths || []).map((p) => (p.next && steps.findIndex((x) => x.id === p.next) > i ? p : { ...p, next: steps[i + 1]?.id ?? null }));
      return { ...s, paths };
    }
    const next = steps[i + 1]?.id ?? null;
    const { next: _drop, ...rest } = s;
    return next ? { ...rest, next } : rest;
  });
  return { ...draft, steps: out };
}

/** Add a step after `afterId` (or at the end). Returns { draft, id }. */
export function addStep(draft, type, afterId = null) {
  if (!STEP_TYPES[type]) throw new Error(`unknown step type ${type}`);
  if ((draft.steps || []).length >= 40) return { draft, id: null };
  const step = blankStep(draft, type);
  const steps = [...(draft.steps || [])];
  const at = afterId ? steps.findIndex((s) => s.id === afterId) : -1;
  steps.splice(at >= 0 ? at + 1 : steps.length, 0, step);
  return { draft: wire({ ...draft, steps }), id: step.id };
}

export function removeStep(draft, id) {
  const steps = (draft.steps || []).filter((s) => s.id !== id);
  if (steps.length === (draft.steps || []).length || steps.length === 0) return draft; // never leave a flow with no step
  const cleaned = steps.map((s) => (s.type === "route" ? { ...s, paths: (s.paths || []).map((p) => (p.next === id ? { ...p, next: null } : p)) } : s));
  return wire({ ...draft, steps: cleaned });
}

export function moveStep(draft, id, by) {
  const steps = [...(draft.steps || [])];
  const i = steps.findIndex((s) => s.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= steps.length) return draft;
  [steps[i], steps[j]] = [steps[j], steps[i]];
  return wire({ ...draft, steps });
}

export function updateStep(draft, id, patch) {
  return { ...draft, steps: (draft.steps || []).map((s) => (s.id === id ? { ...s, ...patch, id: s.id, type: s.type } : s)) };
}

export function stepLabel(step) {
  return STEP_TYPES[step?.type]?.label || "Step";
}

/** One line for the rail: what the step does now. */
export function stepSummary(step, ctx = {}) {
  switch (step?.type) {
    case "details": return movedFormFields(step) ? `${movedFormFields(step).length} fields, the form's own` : `${detailKeys(step.fields).length} fields${step.contact_first ? ", contact first" : ""}`;
    case "questions": return step.question_set_id ? (ctx.questionSets?.find((q) => q.id === step.question_set_id)?.name || "A question set") : "Pick a question set";
    case "route": return `${Math.max(0, (step.paths || []).length - 1)} paths and Otherwise`;
    case "booking": return step.calendar_key ? (ctx.calendars?.find((c) => c.key === step.calendar_key)?.name || step.calendar_key) : "Pick a calendar";
    case "page": return (step.blocks || []).find((b) => b.type === "heading")?.text || "A page";
    case "handoff": return HANDOFF_TARGETS.find((t) => t.value === step.target)?.label || "Hand-off";
    default: return "";
  }
}

export const HANDOFF_TARGETS = Object.freeze([
  { value: "host_web", label: "Mingla Host on the web" },
  { value: "host_app", label: "Mingla Host app" },
  { value: "explorer_app", label: "Explorer app" },
  { value: "link", label: "A link" },
]);

// ── The Route editor ────────────────────────────────────────────────────────
export const CONDITION_KINDS = Object.freeze([
  { kind: "grade", label: "Grade is", options: ["A", "B", "C"] },
  { kind: "answer", label: "An answer is", options: null },
  { kind: "host_type", label: "Host type is", options: null },
  { kind: "entry_point", label: "They came from", options: ["own_page", "website_block", "popup", "outreach_link", "ad", "qr", "tool_report", "host_app", "call", "agent"] },
  { kind: "country", label: "Country is", options: null },
  { kind: "city", label: "City is", options: null },
  { kind: "card_stage", label: "Their card is at", options: null },
  { kind: "contact_rule", label: "Contact rule is", options: ["do_not_contact", "warm_intro_only"] },
]);

/** Flow-only actions a path may carry. Moving a card's stage is not one (gap 4). */
export const ROUTE_ACTIONS = Object.freeze([
  { kind: "start_automation", label: "Start an automation" },
  { kind: "assign_if_no_owner", label: "Give it an owner if it has none" },
  { kind: "ad_event", label: "Send an ad event" },
]);

export function routePaths(step) {
  return Array.isArray(step?.paths) ? step.paths : [];
}

/** Keep Otherwise last, always, and exactly one of it. */
export function normalizeRoute(step) {
  const paths = routePaths(step);
  const others = paths.filter((p) => !p.otherwise);
  const otherwise = paths.find((p) => p.otherwise) || { id: "path_otherwise", otherwise: true, next: null, actions: [] };
  return { ...step, paths: [...others, otherwise] };
}

export function addPath(step) {
  const paths = routePaths(step);
  let n = paths.length;
  while (paths.some((p) => p.id === `path_${n}`)) n += 1;
  const fresh = { id: `path_${n}`, conditions: [{ kind: "grade", in: ["A"] }], next: null, actions: [] };
  return normalizeRoute({ ...step, paths: [...paths.filter((p) => !p.otherwise), fresh, ...paths.filter((p) => p.otherwise)] });
}

/** Otherwise cannot be deleted. Returns the step unchanged when asked to. */
export function removePath(step, pathId) {
  const target = routePaths(step).find((p) => p.id === pathId);
  if (!target || target.otherwise) return step;
  return normalizeRoute({ ...step, paths: routePaths(step).filter((p) => p.id !== pathId) });
}

export function movePath(step, pathId, by) {
  const paths = routePaths(step).filter((p) => !p.otherwise);
  const i = paths.findIndex((p) => p.id === pathId);
  const j = i + by;
  if (i < 0 || j < 0 || j >= paths.length) return step;
  [paths[i], paths[j]] = [paths[j], paths[i]];
  return normalizeRoute({ ...step, paths });
}

export function patchPath(step, pathId, patch) {
  return normalizeRoute({ ...step, paths: routePaths(step).map((p) => (p.id === pathId ? { ...p, ...patch, id: p.id, otherwise: p.otherwise } : p)) });
}

export function addAction(step, pathId, kind) {
  if (!ROUTE_ACTIONS.some((a) => a.kind === kind)) return step; // no "set the stage" action exists
  const p = routePaths(step).find((x) => x.id === pathId);
  if (!p || (p.actions || []).some((a) => a.kind === kind)) return step;
  return patchPath(step, pathId, { actions: [...(p.actions || []), { kind }] });
}

/** Paths that lead nowhere (the server also blocks publish on a dead end). */
export function deadEnds(draft) {
  const out = [];
  const ids = new Set((draft.steps || []).map((s) => s.id));
  (draft.steps || []).forEach((s, i) => {
    if (s.type === "route") {
      for (const p of routePaths(s)) if (!p.next || !ids.has(p.next)) out.push({ step: s.id, path: p.id });
    } else if (!ENDINGS.includes(s.type) && !s.next && i === (draft.steps || []).length - 1) {
      out.push({ step: s.id, path: null });
    }
  });
  return out;
}

// ── The server's checks, in words ───────────────────────────────────────────
const PROBLEM_WORDS = Object.freeze({
  not_a_flow: "This is not a flow.",
  too_large: "This flow is too big. Remove something.",
  bad_steps: "A flow needs between 1 and 40 steps.",
  bad_step_id: "A step has a name the system cannot use.",
  duplicate_step_id: "Two steps share a name.",
  bad_step_type: "A step is of a type that does not exist.",
  bad_next: "A step points somewhere it cannot go. Steps only go forward.",
  route_uses_paths: "A Route sends people on through its paths, not a Next step.",
  route_needs_otherwise_last: "Every Route needs an Otherwise path, last.",
  route_action_not_allowed: "A Route can only start an automation, give an owner or send an ad event. It cannot move a card's stage.",
  path_needs_condition: "A path needs a condition, or be the Otherwise path.",
  bad_condition: "A condition is not one the system knows.",
  bad_paths: "A Route's paths are not valid.",
  grade_without_graded_step: "A grade condition needs a graded Questions step before it.",
  no_ending: "Every way through must end on a Page, a Booking or a Hand-off.",
  button_needs_destination: "A button needs somewhere to go.",
  bad_block: "A block on a Page is not valid.",
  bad_blocks: "A Page has too many blocks.",
  bad_handoff_target: "A Hand-off needs a place to go.",
  bad_questions_mode: "A Questions step is neither graded nor plain.",
  question_set_missing: "A Questions step needs a question set that exists.",
  questions_empty: "A Questions step has no questions.",
  calendar_missing: "A Booking step needs a calendar that exists.",
  calendar_wrong_audience: "This calendar is for another audience.",
  details_needs_audience: "About you makes a lead, so pick Hosts, Creators or Locals as the audience.",
  stage_unknown: "A path names a stage that does not exist for this audience.",
  score_shown: "The score can never be shown to the visitor.",
  one_own_page: "A flow can have only one own page.",
  bad_slug: "The page address is not valid.",
  bad_entry_point: "A place the flow shows is not valid.",
  bad_entry_points: "The places the flow shows are not valid.",
});
export function problemWords(code) {
  return PROBLEM_WORDS[code] || "Something in this flow is not valid yet.";
}

/** [{ path, code }] -> [{ path, code, words, stepId }]. `path` looks like steps.2.next. */
export function describeProblems(problems, draft) {
  return (Array.isArray(problems) ? problems : []).map((p) => {
    const m = /^steps\.(\d+)/.exec(String(p?.path || ""));
    const step = m ? draft?.steps?.[Number(m[1])] : null;
    return { path: p?.path || "", code: p?.code || "", words: problemWords(p?.code), stepId: step?.id || null, stepLabel: step ? stepLabel(step) : null };
  });
}

// ── Responses ───────────────────────────────────────────────────────────────
export const RESPONSE_STATUS = Object.freeze([
  { id: "all", label: "All" },
  { id: "finished", label: "Finished" },
  { id: "unfinished", label: "Unfinished" },
  { id: "needs_grading", label: "Needs grading" },
  { id: "two_match", label: "Two cards match" },
  { id: "phone_only", label: "Phone only" },
]);
/** #4847 M60: the doors that are not flows (Flows › Responses' Source filter). */
export const RESPONSE_DOORS = Object.freeze([
  { value: "free_tools", label: "Free tools" },
  { value: "book_call", label: "Book a call" },
  { value: "explorer_app", label: "Explorer app sign-ups" },
  { value: "creator_program", label: "Creator Programme" },
]);
const DOOR_KEYS = new Set(RESPONSE_DOORS.map((d) => d.value));
/** #4847 M60: what a response's Card column says. */
export function cardWord(r) {
  const state = r?.card_state || (r?.crm_record_id ? "on_card" : null);
  if (state === "on_card") return r?.card?.name || "On a card";
  if (state === "needs_grading") return "Needs grading";
  if (state === "two_match") return "Two cards match";
  if (state === "test") return "Test";
  if (state === "no_details") return "No details";
  return "Response only";
}
/** #4847 M60: the panel id of a response: "<source>:<id>" (an old plain id still opens). */
export function responsePanelId(r) {
  const id = String(r?.response_id || r?.id || "");
  return r?.source ? `${r.source}:${id}` : id;
}
/** "<source>:<id>" or "<id>" -> { source, id }. */
export function parseResponsePanelId(value) {
  const v = String(value || "");
  const at = v.lastIndexOf(":");
  return at > 0 ? { source: v.slice(0, at), id: v.slice(at + 1) } : { source: null, id: v };
}
// #4847 retest P2-A: a response that stopped partway reads "Unfinished", the word of its filter chip.
export const RESPONSE_STATE_WORDS = Object.freeze({ finished: "Finished", in_progress: "Still going", stopped: "Unfinished", expired: "Unfinished" });

/** #4847 retest P2-B: the steps a response went through, in words from the server; never the step ids. */
export function responsePathWords(r) {
  return Array.isArray(r?.path_words) ? r.path_words.filter((w) => typeof w === "string" && w.trim() !== "") : [];
}

/**
 * #4847 retest P2-A: under Unfinished, the flow responses that answered About you and then stopped (a submission whose
 * real state is not finished). Visits that never got past About you stay in the Unfinished screen below them.
 */
export function partwayResponses(rows) {
  return (Array.isArray(rows) ? rows : []).filter((r) => r?.response_kind === "submission" && (r.state === "stopped" || r.state === "expired"));
}

export function responseFiltersFromParams(params) {
  const q = params instanceof URLSearchParams ? params : new URLSearchParams(params || "");
  // #4847 M60: the old "No card yet" chip reads Needs grading.
  const raw = q.get("status") === "no_card" ? "needs_grading" : q.get("status");
  const status = RESPONSE_STATUS.some((s) => s.id === raw) ? raw : "all";
  const grade = ["A", "B", "C"].includes(q.get("grade")) ? q.get("grade") : "";
  const src = q.get("source") || q.get("flow") || "";
  const source = DOOR_KEYS.has(src) || new RegExp(`^${UUID}$`, "i").test(src) ? src : "";
  return { status, source, flow: source, grade, entry: q.get("entry") || "", from: q.get("from") || "", to: q.get("to") || "", focus: q.get("focus") || "" };
}

/** The p_filters the RPC takes. Empty values are left out. */
export function responsesQuery(f) {
  const out = {};
  if (f.status && f.status !== "all") out.status = f.status;
  if (f.source || f.flow) out.source = f.source || f.flow;
  if (f.grade) out.grade = f.grade;
  if (f.entry) out.entry_point = f.entry;
  if (f.from) out.from = f.from;
  if (f.to) out.to = f.to;
  return out;
}

export function responsesParams(f) {
  const q = {};
  if (f.status && f.status !== "all") q.status = f.status;
  if (f.source || f.flow) q.source = f.source || f.flow;
  if (f.grade) q.grade = f.grade;
  if (f.entry) q.entry = f.entry;
  if (f.from) q.from = f.from;
  if (f.to) q.to = f.to;
  return q;
}

export function responseWho(r) {
  return r?.name || r?.email || r?.phone_e164 || "Someone who left no details";
}

// ── Links, history and the card ─────────────────────────────────────────────
export const LINK_CHANNELS = Object.freeze([
  { value: "whatsapp", label: "WhatsApp" },
  { value: "email", label: "Email" },
  { value: "instagram_dm", label: "Instagram DM" },
  { value: "tiktok_dm", label: "TikTok DM" },
  { value: "sms", label: "Text message" },
  { value: "phone", label: "Phone call" },
  { value: "in_person", label: "In person" },
]);

/**
 * Final test P0-2: the flows "Send a flow" offers. A link opens /apply/<flow key> on the website, which shows the flow
 * while it is in use, or the flow's own booking page (home_page, e.g. /schedule) while it is not. A live flow with
 * neither would open nothing, so it is not offered.
 */
export function sendableFlows(rows) {
  return (Array.isArray(rows) ? rows : []).filter((f) => f && f.kind === "flow" && f.status === "live" && (f.in_use === true || (typeof f.home_page === "string" && f.home_page.startsWith("/"))));
}

/** The public address of an outreach link. The token is shown once, when it is issued. */
export function outreachUrl(flowKey, token, origin = "https://usemingla.com") {
  return `${origin}/apply/${encodeURIComponent(flowKey)}?t=${encodeURIComponent(token)}`;
}

/** What changed between two published definitions, in words. */
export function compareDefinitions(a, b) {
  const sa = (a?.steps || []).map((s) => `${s.id}:${s.type}`);
  const sb = (b?.steps || []).map((s) => `${s.id}:${s.type}`);
  const lines = [];
  for (const s of sb) if (!sa.includes(s)) lines.push(`Added ${STEP_TYPES[s.split(":")[1]]?.label || "a step"} (${s.split(":")[0]})`);
  for (const s of sa) if (!sb.includes(s)) lines.push(`Removed ${STEP_TYPES[s.split(":")[1]]?.label || "a step"} (${s.split(":")[0]})`);
  if (JSON.stringify(a?.design || {}) !== JSON.stringify(b?.design || {})) lines.push("The design changed");
  if (JSON.stringify(a?.entry_points || []) !== JSON.stringify(b?.entry_points || [])) lines.push("Where it shows changed");
  if (JSON.stringify(a?.tracking || {}) !== JSON.stringify(b?.tracking || {})) lines.push("Ads and tracking changed");
  const common = sa.filter((s) => sb.includes(s));
  for (const key of common) {
    const id = key.split(":")[0];
    const x = (a?.steps || []).find((s) => s.id === id);
    const y = (b?.steps || []).find((s) => s.id === id);
    if (JSON.stringify({ ...x, next: null }) !== JSON.stringify({ ...y, next: null })) lines.push(`Changed ${STEP_TYPES[y?.type]?.label || "a step"} (${id})`);
  }
  return lines;
}

/** Flows list columns: "made of" as words. */
export function madeOfWords(madeOf) {
  if (!Array.isArray(madeOf) || !madeOf.length) return "Not a flow yet";
  return madeOf.map((t) => STEP_TYPES[t]?.label || t).join(" → ");
}
const ENTRY_WORDS = Object.freeze({ own_page: "Own page", website_block: "Website block", popup: "Pop-up", outreach_link: "Outreach link", ad: "Meta ad", qr: "QR", tool_report: "Tool report", host_app: "Host app", call: "On a call", agent: "Agent" });
export function entryWord(kind) {
  return ENTRY_WORDS[kind] || keyWords(kind);
}
/** #4847 retest 2: a key the Admin has no word for yet still reads as words ("thank_you" -> "Thank you"), never as a key. */
export function keyWords(key) {
  if (typeof key !== "string") return "";
  const w = key.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return w ? w[0].toUpperCase() + w.slice(1) : "";
}
/**
 * #4847 retest 2 P2-RT2-1: the step a response reached, in the words the server read from the flow (its title, a
 * page's heading, else the kind of step). Never step_reached, which is the step's id; "" when the server sent no word.
 */
export function responseStepWord(r) {
  return typeof r?.step_reached_word === "string" ? r.step_reached_word.trim() : "";
}
/** Flows list "Shows on". A flow that lives on one of the website's booking pages (home_page, e.g. /schedule) says so. */
export function showsOnWords(kinds, homePage = null) {
  const words = Array.isArray(kinds) ? kinds.map(entryWord) : [];
  if (typeof homePage === "string" && homePage.startsWith("/")) words.unshift(`The ${homePage} page`);
  return words.length ? words.join(", ") : "Not on any page";
}

/**
 * Final test P2-3: a response's answers as plain lines, question first ({question, answer}). The server resolves each
 * answer to its question's words and the chosen answer's label (flows_response_detail answer_lines); anything it could
 * not resolve is shown as plain words, never as raw JSON.
 */
export function responseAnswerLines(r) {
  const lines = Array.isArray(r?.answer_lines) ? r.answer_lines : [];
  return lines
    .filter((l) => l && typeof l.question === "string" && l.question.trim() !== "")
    .map((l) => ({ question: l.question.trim(), answer: plainAnswer(l.answer) }))
    .filter((l) => l.answer !== "");
}
function plainAnswer(v) {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.map(plainAnswer).filter(Boolean).join(", ");
  if (typeof v === "object") return Object.values(v).map(plainAnswer).filter(Boolean).join(", ");
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v).trim();
}

/** Responses: a person who reached a booking step and never booked did not finish the booking (final test P3). */
export function responseStateWord(r) {
  if (r?.did_not_book) return "Did not book";
  return RESPONSE_STATE_WORDS[r?.state] || keyWords(r?.state);
}

/** Next up: the "Leads waiting" group goes first, sorted by due (no due last). */
export function withLeadsWaiting(boxes, waiting) {
  const items = (Array.isArray(waiting) ? waiting : []).slice().sort((a, b) => {
    const x = a?.due ? Date.parse(a.due) : Infinity;
    const y = b?.due ? Date.parse(b.due) : Infinity;
    return x - y;
  });
  const rest = Array.isArray(boxes) ? boxes : [];
  if (!items.length) return rest;
  return [{ key: "leads_waiting", title: "Leads waiting", count: items.length, items, pinned: true }, ...rest];
}

// ── Live preview and ad events ──────────────────────────────────────────────
const DETAIL_FIELD = Object.freeze({
  name: { key: "name", type: "name", label: "Your name", required: true },
  whatsapp: { key: "phone", type: "phone", label: "WhatsApp number", required: true },
  email: { key: "email", type: "email", label: "Email", required: true },
  city: { key: "city", type: "short", label: "City", required: false },
  business: { key: "business", type: "short", label: "Brand or business", required: false },
  social: { key: "social", type: "social", label: "Instagram or TikTok", required: false },
});

/**
 * #4847 S9: ONE shape for About you's fields. Each field is an object { key, required, label? } and the key is one of
 * DETAILS_KEYS: exactly what the server's public projection (flows_public_definition) keeps and the website page reads.
 * A draft saved by the older builder held plain strings and "brand" (now "business"); those are read the same way and
 * written back in the one shape the next time the step is edited.
 */
export const DETAILS_KEYS = Object.freeze(["whatsapp", "email", "name", "business", "city", "social"]);
const DETAILS_REQUIRED = Object.freeze({ whatsapp: true, email: true, name: true, business: false, city: false, social: false });

export function normalizeDetailFields(fields) {
  const out = [];
  for (const f of Array.isArray(fields) ? fields : []) {
    const o = typeof f === "string" ? { key: f } : f && typeof f === "object" ? f : null;
    if (!o || typeof o.key !== "string") continue;
    const key = o.key === "brand" ? "business" : o.key;
    if (!DETAILS_KEYS.includes(key) || out.some((x) => x.key === key)) continue;
    // An object keeps its own required (the page reads a missing one the way it always has); a plain key gets its default.
    out.push(typeof f === "object" ? { ...f, key } : { key, required: DETAILS_REQUIRED[key] });
  }
  return out;
}

/** The keys About you asks, whichever shape the step holds them in (the object shape or the older plain keys). */
export function detailKeys(fields) {
  return normalizeDetailFields(fields).map((f) => f.key);
}

/** Turn one About you field on or off. Always returns the one shape; the other fields keep their own required and label. */
export function toggleDetailField(fields, key) {
  const now = normalizeDetailFields(fields);
  if (now.some((f) => f.key === key)) return now.filter((f) => f.key !== key);
  return [...now, { key, required: DETAILS_REQUIRED[key] }];
}

/** #4847 S6: a form moved to Flows asks its own fields on About you (form_fields), as the form did. */
export function movedFormFields(step) {
  return step?.type === "details" && Array.isArray(step.form_fields) && step.form_fields.length > 0 ? step.form_fields : null;
}

/** #4847 S6: what the Flows switch row says. Nothing in Admin turns it on. */
export function switchWords(sw) {
  if (!sw) return null;
  return {
    title: sw.on ? "Flows switch: on" : "Flows switch: off",
    body: sw.on
      ? "Flows that use their flow are shown to visitors. Forms moved here show as their flow only once each is switched over."
      : "Visitors see every page and form exactly as before. Flows show only after Seth's go.",
    who: sw.who || "Only Seth turns Flows on, after his walkthrough.",
    moved: `${sw.moved ?? 0} forms moved here, ${sw.made ?? 0} new flows made${(sw.left || []).length ? `, ${(sw.left || []).length} left as forms` : ""}.`,
  };
}

/** #4847 S6: why a form was not moved, in words. */
export const NOT_MOVED_WORDS = Object.freeze({
  grades_inside_the_form: "it grades inside the form",
  email_not_required: "its email is optional",
  owner_rotation_of_named_people: "new cards rotate between named people",
  owner_several_people: "new cards go to several people",
  locals_card_has_no_pipeline: "it makes Locals cards",
  link_not_https: "its link is not https",
  no_fields: "it has no fields",
});
export function notMovedWords(reasons) {
  const list = (Array.isArray(reasons) ? reasons : []).map((r) => NOT_MOVED_WORDS[r] || (String(r).startsWith("flow_check:") ? "a flow check failed" : "it could not move"));
  return list.length ? `Not moved: ${[...new Set(list)].join(", ")}. It runs as today.` : null;
}

/** The About you step as the real marketing field kit takes it (see lib/formsPreview.js previewForm). */
export function previewDefFromFlow(draft, audience, name = "") {
  const details = (draft?.steps || []).find((s) => s.type === "details");
  const moved = movedFormFields(details);
  const fields = moved || detailKeys(details?.fields).map((k) => DETAIL_FIELD[k]).filter(Boolean);
  const def = { audience: ["host", "creator", "local"].includes(audience) ? audience : "creator", fields, design: draft?.design || {}, own_page: { on: false, slug: null }, name };
  // #4847 final gate 4 P3-F5-6: a form moved to Flows is previewed as its own page, in its own words (its own page's
  // heading and lead), never the Creators defaults.
  if (!moved) return def;
  const page = draft?.own_page && typeof draft.own_page === "object" ? draft.own_page : {};
  const words = Object.fromEntries(["h", "em", "lead"].filter((k) => typeof page[k] === "string").map((k) => [k, page[k]]));
  return { ...def, moved: true, words };
}

/** The ad events a flow would send, by step (Ads and tracking reads these; it switches nothing on). */
export function adEventsFor(draft) {
  const out = [];
  for (const s of draft?.steps || []) {
    if (s.type === "details") out.push({ step: s.id, label: "About you finished", event: "Lead", note: "One Lead per response, when About you is finished." });
    if (s.type === "questions" && s.mode === "graded") out.push({ step: s.id, label: "Graded A or B", event: "Qualified lead", note: "The first time a card is graded A or B." });
    if (s.type === "booking") out.push({ step: s.id, label: "Booked a call", event: "Schedule", note: "When the booking is made." });
  }
  return out;
}

/** The own page address of a draft, or "". */
export function ownPageSlug(draft) {
  return (draft?.entry_points || []).find((e) => e.kind === "own_page")?.slug || "";
}
export function setOwnPageSlug(draft, slug) {
  const rest = (draft?.entry_points || []).filter((e) => e.kind !== "own_page");
  const eps = slug ? [{ id: "own_page", kind: "own_page", slug }, ...rest] : rest;
  return { ...draft, entry_points: eps };
}
export function hasEntry(draft, kind) {
  return (draft?.entry_points || []).some((e) => e.kind === kind);
}
export function toggleEntry(draft, kind, on) {
  const rest = (draft?.entry_points || []).filter((e) => e.kind !== kind);
  return { ...draft, entry_points: on ? [...rest, { id: kind, kind }] : rest };
}

/** A friendly slug from a name. */
export function slugify(text) {
  return String(text || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}

// ── Links from the calendar invite (growth-tools-book bookingContext.ts) ─────
/**
 * The invite links to Admin as #/work-board?view=pipeline&tab=<pipeline>&response=<submission id>,
 * or ...&demos=1 when the booking has no response. `response=<uuid>` opens that
 * response as a side panel (panels=response:<id>); `demos=1` opens Demos to link
 * (the pipeline's Needs linking filter). Every other value is kept. Anything else: null.
 */
export function workLinkRedirectHash(hash) {
  const { path, params } = parseOld(hash);
  if (path !== "#/work-board") return null;
  const response = params.get("response");
  const demos = params.get("demos");
  const validResponse = typeof response === "string" && new RegExp(`^${UUID}$`, "i").test(response);
  if (!validResponse && demos !== "1") return null;
  const out = new URLSearchParams(params);
  out.delete("response");
  out.delete("demos");
  if (validResponse) {
    const existing = (out.get("panels") || "").split(",").filter(Boolean);
    const value = `response:${response.toLowerCase()}`;
    if (!existing.includes(value)) existing.push(value);
    out.set("panels", existing.join(","));
  } else {
    // #4847 M60: Demos to link lives on Flows › Responses (the Leads list is retired).
    return "#/flows?tab=responses&source=book_call&focus=demos-to-link";
  }
  return `#/work-board?${out.toString()}`;
}

// ── S4b ─────────────────────────────────────────────────────────────────────
/** The scheduler's eight booking host types (growth-tools-book ICP_LABELS), for "Books as". */
export const BOOKING_ICPS = [
  { value: "events", label: "Events" },
  { value: "trips", label: "Trips" },
  { value: "experiences", label: "Experiences or classes" },
  { value: "restaurants", label: "A restaurant, café or diner" },
  { value: "hotels", label: "A hotel or resort" },
  { value: "art", label: "A gallery, museum or art space" },
  { value: "play", label: "A play space, bowling or arcade" },
  { value: "other", label: "Something else" },
];

/** Which zone a staff booking shows times in: the lead's when known, else yours, and the words that say which. */
export function staffBookZone(leadZone, myZone) {
  if (typeof leadZone === "string" && leadZone) return { zone: leadZone, words: `Times are in their time zone (${leadZone}).` };
  const zone = typeof myZone === "string" && myZone ? myZone : "UTC";
  return { zone, words: `Times are in your time zone (${zone}). We don't know theirs yet.` };
}

/** Open times grouped by the day they fall on in `zone`: [{ day, label, times: [{ iso, label }] }], at most `maxDays` days. */
export function slotsByDay(starts, zone, maxDays = 7) {
  const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short" });
  const keyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
  const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit" });
  const days = [];
  for (const s of Array.isArray(starts) ? starts : []) {
    const d = new Date(Number(s) * 1000);
    if (Number.isNaN(d.getTime())) continue;
    const key = keyFmt.format(d);
    let day = days.find((x) => x.day === key);
    if (!day) {
      if (days.length >= maxDays) break;
      day = { day: key, label: dayFmt.format(d), times: [] };
      days.push(day);
    }
    day.times.push({ iso: d.toISOString(), label: timeFmt.format(d) });
  }
  return days;
}

/** The words for a staff booking the server refused (it names the reason; these are the fallbacks). */
export const STAFF_BOOK_WORDS = {
  do_not_contact: "This card is Do not contact, so no demo can be booked for them.",
  no_email: "This card has no email, so the invite has nowhere to go. Add their email first.",
  slot_taken: "That time was just taken. Pick another time.",
  forbidden: "Your account can't book for cards. Ask the owner for Hosts and creators access.",
  unauthorized: "You're signed out. Sign in again and retry.",
  not_host: "Only a Hosts card can have a demo booked for it.",
  not_found: "That card is no longer here.",
};

/** What "Will it send?" says for Meta, TikTok and Reddit (yes/no only; nothing here switches anything on). */
export function willItSendRows(w) {
  const m = w?.meta || {};
  return [
    { id: "meta_pixel", label: "Meta pixel", ok: !!m.pixel, words: m.pixel ? "Set" : "Not set up" },
    { id: "meta_capi", label: "Meta server events (CAPI token)", ok: !!m.capi_token, words: m.capi_token ? "Configured" : "Not seen" },
    { id: "meta_hql", label: "Meta: HostQualifiedLead", ok: !!m.qualified_lead_on, words: m.qualified_lead_on ? "On" : "Off until switched on" },
    { id: "tiktok", label: "TikTok", ok: !!w?.tiktok?.set_up, words: w?.tiktok?.set_up ? "Set" : "Not set up" },
    { id: "reddit", label: "Reddit", ok: !!w?.reddit?.set_up, words: w?.reddit?.set_up ? "Set" : "Not set up" },
  ];
}

/** "First sale by grade" rows with a rate: [{ grade, label, responses, first_sale, rate }] (rate null with no responses). */
export function firstSaleRows(rows) {
  return (Array.isArray(rows) ? rows : []).map((r) => ({
    grade: r.grade,
    label: r.grade === "none" ? "Not graded" : `Grade ${r.grade}`,
    responses: Number(r.responses) || 0,
    first_sale: Number(r.first_sale) || 0,
    rate: Number(r.responses) > 0 ? Math.round((Number(r.first_sale) / Number(r.responses)) * 100) : null,
  }));
}

// ── #4847 S10: Follow-on from a tool (Where it shows) ───────────────────────
/** One row per free tool: whether this flow is the one it offers, or which other flow is. */
export function toolFollowOnRows(data, formId) {
  const tools = Array.isArray(data?.tools) ? data.tools : [];
  return tools.map((t) => {
    const mine = !!formId && t.form_id === formId;
    const other = !mine && t.form_id ? (t.flow_name || "another flow") : null;
    return {
      tool: t.tool,
      name: t.tool_name || t.tool,
      mine,
      other,
      words: mine ? "Offered after this tool's report" : other ? `Now offers “${other}”` : "Offers no flow",
    };
  });
}

/** #4847 retest P3: "1 card", "2 cards" (never "1 cards"); a missing count is 0 cards. */
export function cardsWord(n) {
  const k = Number.isFinite(n) ? n : 0;
  return `${k} card${k === 1 ? "" : "s"}`;
}

/**
 * #4847 M60 (Seth, 19 Dec): the countries a grader can pick are the countries of the one city list (crm_region_choices,
 * live cities first), in that order, then "Somewhere else". Never a fixed Nigeria / United States pair.
 */
export function countryChoices(cities) {
  const seen = [];
  for (const c of Array.isArray(cities) ? cities : []) if (c?.country && !seen.includes(c.country)) seen.push(c.country);
  let names = null;
  try { names = new Intl.DisplayNames(["en"], { type: "region" }); } catch { names = null; }
  return [...seen.map((code) => ({ value: code, label: names?.of(code) || code })), { value: "elsewhere", label: "Somewhere else" }];
}

// #4847 M60 (C-2): "Make a card" on a booking opens its response at the Grade block. The opener asks once; the panel
// takes the ask when it first draws (a later reopen starts closed).
const openAtGrade = new Set();
export function askOpenAtGrade(panelId) { if (panelId) openAtGrade.add(String(panelId)); }
export function takeOpenAtGrade(panelId) { return openAtGrade.delete(String(panelId || "")); }
