// Issue #4847 P9 (S35, Seth 11 Dec) — the rules for editing a pipeline's
// stages, shared by Work › Settings › Stages and the Pipeline column menu so
// both send the same calls (crm_stage_rename, crm_stage_move, crm_stage_add,
// crm_stage_set_proof, each with a reason). Pure: no React, no Supabase.
//
// The stage lists come in two shapes: the board's (crm_pipeline_def: `legacy`,
// `retired`, `auto`, `kind` only when not "stage") and Settings'
// (crm_stages_admin: `status`, `kind`, `auto`). Both are read the same way.

/** What can prove a move into a stage (crm_stage_add / crm_stage_set_proof accept these). */
export const PROOF_OPTIONS = Object.freeze([
  ["none", "Nothing"],
  ["first_touch", "A first touch logged"],
  ["linked_demo", "A linked demo"],
  ["demo_held", "A demo that took place"],
  ["demo_outcome_yes", "Demo outcome Yes"],
  ["brand_on_sale", "Brand linked and on sale"],
  ["first_paid_order", "A paid order"],
  ["agreement_signed", "A signed agreement"],
]);

export function proofWords(rule) {
  return (PROOF_OPTIONS.find(([v]) => v === rule) || [null, rule === "reason" ? "A reason" : "Nothing"])[1];
}

const isRetired = (s) => !!s && (s.retired === true || s.status === "retired");
const isLegacy = (s) => !!s && (s.legacy === true || s.status === "legacy");
const isState = (s) => !!s && s.kind === "state";
const isDerived = (s) => !!s && s.kind === "derived";

/** A board column: active, not legacy, not a state (Lost and Stopped are filters). */
export function isColumn(s) {
  return !!s && !isRetired(s) && !isLegacy(s) && !isState(s);
}

/**
 * What a person may do to one stage from its column menu, and why not.
 * Legacy and automatic stages (Live) may be renamed; they never move and
 * never take a manual proof rule. States (Lost, Stopped) stay last.
 */
export function stageAbilities(stages, id) {
  const list = (stages || []).filter((s) => !isRetired(s));
  const s = list.find((x) => x.id === id);
  if (!s) return { rename: false, left: false, right: false, proof: false, why: "This stage is not here any more." };
  const cols = list.filter(isColumn);
  const i = cols.findIndex((x) => x.id === id);
  const fixed = !!s.auto || isLegacy(s) || isState(s);
  const left = !fixed && i > 0 && !cols[i - 1].auto;
  const right = !fixed && i >= 0 && i < cols.length - 1 && !cols[i + 1].auto;
  const proof = !fixed && !isDerived(s);
  const why = s.auto ? `${s.label} moves by itself, so it can be renamed only.`
    : isLegacy(s) ? `${s.label} is an old stage kept for review, so it can be renamed only.`
      : isState(s) ? `${s.label} stays at the end, so it can be renamed only.`
        : "";
  return { rename: true, left, right, proof, why };
}

/**
 * The whole order crm_stage_move needs (every stage that is not retired,
 * exactly once) with `id` swapped with the next board column to its left
 * (dir -1) or right (dir 1). Legacy stages and states keep their places.
 * Null when the move is not allowed.
 */
export function stageOrderAfterMove(stages, id, dir) {
  const list = (stages || []).filter((s) => !isRetired(s));
  const a = stageAbilities(list, id);
  if ((dir < 0 && !a.left) || (dir > 0 && !a.right)) return null;
  const cols = list.filter(isColumn);
  const i = cols.findIndex((x) => x.id === id);
  const other = cols[i + (dir < 0 ? -1 : 1)];
  if (!other) return null;
  const ids = list.map((s) => s.id);
  const x = ids.indexOf(id);
  const y = ids.indexOf(other.id);
  [ids[x], ids[y]] = [ids[y], ids[x]];
  return ids;
}

/** Where "+ Add stage" puts a new stage by default: after the last board column. */
export function defaultAfter(stages) {
  const cols = (stages || []).filter((s) => isColumn(s) && !isDerived(s));
  return cols.length ? cols[cols.length - 1].id : null;
}

/** The stages a new one may follow (crm_stage_add takes an active stage, not a state). */
export function afterOptions(stages) {
  return (stages || []).filter((s) => isColumn(s) && !isDerived(s)).map((s) => ({ value: s.id, label: s.label }));
}

/** Automations, filtered to the ones a stage starts, with + New automation set to it. */
export function stageAutomationsHref(pipeline, stageId) {
  const q = new URLSearchParams({ starts: "stage_entered", pipeline: pipeline === "creators" ? "creators" : "hosts", stage: String(stageId || "") });
  return `#/automations?${q.toString()}`;
}
