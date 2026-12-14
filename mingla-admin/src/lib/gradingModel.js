// Issue #4847 U6 (S8, S37) — the pure rules the Grading page uses.
//
// scoreDraft mirrors the server's grading_score (M4) so "Try a lead" (S8.17)
// shows the same score and grade the server would give, before anything is
// saved: points per answer, the A and B cut-offs, then rules (floors first,
// only on a full set; then caps, and a cap at C decides the grade even with
// answers missing). The server stays the one that grades a card.
//
// The rest turns the editor's draft into the save call's shape
// (grading_rubric_save: questions as [{key, points:[a,b,c]}], cut-offs, rules,
// grade_actions) and says what each grade does in one sentence (S37.10).

export const GRADES = Object.freeze(["A", "B", "C"]);
const RANK = { C: 1, B: 2, A: 3 };

/** A rubric version (from grading_rubrics_get) as an editable draft. */
export function draftFromVersion(live, defaults = null) {
  const v = live || {};
  return {
    questions: (v.questions || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0)).map((q) => ({
      key: q.key,
      form_wording: q.form_wording || "",
      call_wording: q.call_wording || "",
      answers: (q.answers || []).map((a) => ({ key: a.key, label: a.label || a.key, points: Number(a.points) || 0, ng_band: a.ng_band || "", us_band: a.us_band || "" })),
    })),
    cutoffs: { A: Number(v.cutoffs?.A ?? 40), B: Number(v.cutoffs?.B ?? 30) },
    rules: (v.rules || []).map((r) => ({ ...r, if: { ...(r.if || {}) } })),
    grade_actions: cloneActions(v.grade_actions || defaults || defaultActions()),
  };
}

export function defaultActions() {
  return {
    A: { dest: null, automation_id: null, notify: { to: "owner" }, call_by_minutes: 15 },
    B: { dest: null, automation_id: null, notify: { to: "none" } },
    C: { dest: null, automation_id: null, notify: { to: "none" }, park: { days: 90, until_next_paid: true } },
  };
}

function cloneActions(a) {
  return JSON.parse(JSON.stringify(a || {}));
}

/** S8.17: the score and grade the server would give these answers ({questionKey: answerKey}). */
export function scoreDraft(draft, answers) {
  const given = answers || {};
  let score = 0;
  const missing = [];
  for (const q of draft.questions || []) {
    const a = (q.answers || []).find((x) => x.key === given[q.key]);
    if (!a) missing.push(q.key);
    else score += Number(a.points) || 0;
  }
  let grade = null;
  let rule = null;
  if (missing.length === 0) {
    grade = score >= Number(draft.cutoffs?.A) ? "A" : score >= Number(draft.cutoffs?.B) ? "B" : "C";
  }
  for (const r of draft.rules || []) {
    if (!r.min || !grade || given[r.if?.question] !== r.if?.answer) continue;
    if (RANK[grade] < RANK[r.min]) { grade = r.min; rule = r.label; }
  }
  for (const r of draft.rules || []) {
    if (!r.max || given[r.if?.question] !== r.if?.answer) continue;
    if (!grade && r.max === "C") { grade = "C"; rule = r.label; }
    else if (grade && RANK[grade] > RANK[r.max]) { grade = r.max; rule = r.label; }
  }
  return { score, grade, missing, answered: (draft.questions || []).length - missing.length, rule };
}

/** The highest score the draft allows (for "A from 40" sanity hints). */
export function maxScore(draft) {
  return (draft.questions || []).reduce((n, q) => n + Math.max(0, ...(q.answers || []).map((a) => Number(a.points) || 0)), 0);
}

/** Problems that stop a save, in words (the server checks the same and more). */
export function draftProblems(draft) {
  const out = [];
  const A = Number(draft.cutoffs?.A);
  const B = Number(draft.cutoffs?.B);
  if (!Number.isInteger(A) || !Number.isInteger(B) || B < 0 || A <= B) out.push("Set A above B, both whole numbers from 0.");
  if (!(draft.questions || []).length) out.push("Add at least one question.");
  for (const q of draft.questions || []) {
    if ((q.answers || []).some((a) => !Number.isInteger(Number(a.points)) || Number(a.points) < 0 || Number(a.points) > 100)) out.push(`Points for “${q.form_wording || q.key}” are whole numbers from 0 to 100.`);
  }
  for (const g of GRADES) {
    const a = draft.grade_actions?.[g];
    if (!a) { out.push(`Say what grade ${g} does.`); continue; }
    if (a.dest?.kind === "scheduler" && !a.dest.scheduler_key) out.push(`Grade ${g}: pick a scheduler.`);
    if (a.dest?.kind === "page" && !/^https:\/\//.test(a.dest.url || "")) out.push(`Grade ${g}: the page link starts with https://.`);
    if (a.dest?.kind === "message" && !a.dest.template) out.push(`Grade ${g}: pick a message.`);
    if (a.notify?.to === "person" && !a.notify.email) out.push(`Grade ${g}: pick who is told.`);
  }
  return out;
}

/** grading_rubric_save's arguments from a draft. */
export function savePayload(draft) {
  return {
    questions: (draft.questions || []).map((q) => ({ key: q.key, points: (q.answers || []).map((a) => Number(a.points) || 0) })),
    cutoffs: { A: Number(draft.cutoffs.A), B: Number(draft.cutoffs.B) },
    rules: (draft.rules || []).map((r) => (r.max ? { if: r.if, max: r.max, label: r.label } : { if: r.if, min: r.min, label: r.label })),
    grade_actions: GRADES.reduce((acc, g) => {
      const a = draft.grade_actions[g] || {};
      const row = { dest: a.dest || null, automation_id: a.automation_id || null, notify: a.notify || { to: "none" } };
      if (a.call_by_minutes) row.call_by_minutes = Number(a.call_by_minutes);
      if (a.park) row.park = { days: Number(a.park.days) || 90, until_next_paid: !!a.park.until_next_paid };
      acc[g] = row;
      return acc;
    }, {}),
  };
}

/** True when the draft differs from what was loaded. */
export function draftChanged(draft, original) {
  return JSON.stringify(savePayload(draft)) !== JSON.stringify(savePayload(original));
}

/** Moves item i by `by` places (reorder, S8.14). */
export function moveItem(list, i, by) {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const next = list.slice();
  const [x] = next.splice(i, 1);
  next.splice(j, 0, x);
  return next;
}

const NOTIFY_WORDS = { owner: "the card owner", rotation: "the lead rotation", none: "" };

/** S37.10: what this grade does, in one plain sentence. */
export function gradeSentence(grade, action, { schedulers = [], automations = [], team = [] } = {}) {
  const a = action || {};
  const parts = [];
  const d = a.dest;
  if (d?.kind === "scheduler") {
    const s = schedulers.find((x) => x.key === d.scheduler_key);
    parts.push(`sees the ${s ? s.name : d.scheduler_key} scheduler`);
  } else if (d?.kind === "page") parts.push(`is sent to ${String(d.url || "").replace(/^https:\/\//, "")}`);
  else if (d?.kind === "message") parts.push("gets a message");
  else parts.push("goes nowhere new");
  const auto = automations.find((x) => x.id === a.automation_id);
  if (auto) parts.push(`starts ${auto.name}`);
  let told = "";
  if (a.notify?.to === "person") {
    const p = team.find((t) => t.email === a.notify.email);
    told = p?.display_name || p?.name || a.notify.email || "";
  } else told = NOTIFY_WORDS[a.notify?.to] || "";
  const tail = [];
  if (a.park) tail.push(`the card is parked (${a.park.days || 90} days${a.park.until_next_paid ? " or their next paid date" : ""})`);
  let s = `${grade === "A" ? "An" : "A"} ${grade} from this rubric ${parts.join(", ")}`;
  if (tail.length) s += `, and ${tail.join(", ")}`;
  s += told ? `. ${told.charAt(0).toUpperCase()}${told.slice(1)} is told by Host app push and email` : ". Nobody is told";
  if (a.call_by_minutes && grade === "A") s += `, with a call within ${a.call_by_minutes} minutes`;
  return `${s}.`;
}
