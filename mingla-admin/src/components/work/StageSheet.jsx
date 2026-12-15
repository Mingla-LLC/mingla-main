// Issue #4847 P9 (S35, Seth 11 Dec) — the one sheet that edits a pipeline's
// stages, from Work › Settings › Stages and from a Pipeline column's menu.
// Every change asks a reason (the server refuses without one) and becomes a
// version you can restore. The calls are the S35 ones in services/crmService.
import { useState } from "react";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { PROOF_OPTIONS, afterOptions, defaultAfter } from "../../lib/stageEdits";
import { ReasonSheet } from "./WorkKit";

const FIELD = "min-h-11 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] font-normal text-[var(--a-ink)]";
const TITLES = { rename: "Rename stage", add: "Add a stage", retire: "Retire stage", move: "Move stage", restore: "Restore this version", proof: "Edit proof rule" };

/**
 * `sheet`: null, or { kind: "rename" | "add" | "move" | "proof" | "retire" |
 * "restore", stage, ids (move), version (restore), dir (move: -1 left, 1
 * right) }. `stages`: the pipeline's stages (either shape, lib/stageEdits).
 * `onDone(words, result)` after a save; `onCancel()`.
 */
export function StageSheet(props) {
  const { sheet } = props;
  if (!sheet) return null;
  // A new sheet starts from its own stage (the key resets the fields).
  return <StageSheetBody key={`${sheet.kind}:${sheet.stage?.id || ""}:${sheet.version?.id || ""}:${(sheet.ids || []).join(",")}`} {...props} />;
}

function StageSheetBody({ pipeline, stages, sheet, onDone, onCancel }) {
  const [label, setLabel] = useState(() => (sheet.kind === "rename" ? sheet.stage?.label || "" : ""));
  const [proof, setProof] = useState(() => (sheet.kind === "proof" ? sheet.stage?.proof_rule || sheet.stage?.proof || "none" : "none"));
  const [after, setAfter] = useState(() => defaultAfter(stages) || "");
  const kind = sheet.kind;
  const s = sheet.stage;
  const run = async (task, words) => {
    try { const res = await task(); onDone(words, res); return ""; }
    catch (e) { return errorWords(e); }
  };
  const intro = kind === "retire" ? `Cards in ${s.label} must be moved first, and automations that start on it must point elsewhere.`
    : kind === "move" ? `Move ${s.label} one place to the ${sheet.dir < 0 ? "left" : "right"}. The board's columns follow.`
      : kind === "restore" ? "Puts this version of the stages back."
        : kind === "proof" ? `What a card needs before it can move into ${s.label}. Cards already there stay.`
          : kind === "add" ? "A new column on the board. Filters, Next up, Review and automations offer it at once." : "";
  return (
    <ReasonSheet open title={TITLES[kind]} saveLabel={kind === "retire" ? "Retire" : kind === "add" ? "Add stage" : "Save"}
      extraValid={kind === "rename" || kind === "add" ? label.trim().length > 0 && (kind !== "add" || !!after) : true}
      intro={intro}
      onCancel={onCancel}
      onSave={(reason) => {
        if (kind === "rename") return run(() => crm.stageRename(pipeline, s.id, label.trim(), s.hint || null, reason), `Renamed ${s.label} → ${label.trim()}`);
        if (kind === "add") return run(() => crm.stageAdd(pipeline, label.trim(), after, null, proof, reason), `Added ${label.trim()}`);
        if (kind === "retire") return run(() => crm.stageRetire(pipeline, s.id, reason), `Retired ${s.label}`);
        if (kind === "move") return run(() => crm.stageMove(pipeline, sheet.ids, reason), `Moved ${s.label}`);
        if (kind === "proof") return run(() => crm.stageSetProof(pipeline, s.id, proof, reason), `${s.label} now needs: ${(PROOF_OPTIONS.find(([v]) => v === proof) || [null, proof])[1]}`);
        if (kind === "restore") return run(() => crm.stageRestore(sheet.version.id, reason), "Restored");
        return Promise.resolve("");
      }}>
      {(kind === "rename" || kind === "add") && (
        <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">Name
          <input data-stage-name="" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} className={FIELD} />
        </label>
      )}
      {kind === "add" && (
        <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">Put it after
          <select data-stage-after="" value={after} onChange={(e) => setAfter(e.target.value)} className={FIELD}>
            {afterOptions(stages).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
      )}
      {(kind === "add" || kind === "proof") && (
        <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">What proves a move into it
          <select data-stage-proof="" value={proof} onChange={(e) => setProof(e.target.value)} className={FIELD}>
            {PROOF_OPTIONS.map(([v, w]) => <option key={v} value={v}>{w}</option>)}
          </select>
        </label>
      )}
    </ReasonSheet>
  );
}
