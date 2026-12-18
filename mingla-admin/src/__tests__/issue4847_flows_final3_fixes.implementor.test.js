// Issue #4847 final gate 3 (FAIL, 17 Dec 2026) — the Admin half of the fixes.
//
//   F-2  P3-F4-8 a parked host card whose next action is "mark Lost?" stays on the Work board (a person can reach the
//        prompt); other parked cards stay hidden unless Parked is switched on
//   F-1  P3-F4-7 Flows › Responses › Unfinished shows one "Finished" number: the box uses the responses' own Finished
//        count (the chip's), never the forms' weekly sessions figure beside it; the Forms page keeps its weekly figure
//
// Run: node --test src/__tests__/issue4847_flows_final3_fixes.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { finishedFigure } from "../lib/formsModel.js";
import { filterRows, keepDecisionCards } from "../lib/workFilters.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("#4847 final gate 3 fixes (Admin)", () => {
  it("F-1 one Finished number on Flows › Responses", () => {
    const stats = { started_7d: 30, finished_7d: 18 };
    assert.equal(finishedFigure(stats, 3), 3, "under Responses: the chip's count, not the weekly sessions figure");
    assert.equal(finishedFigure(stats, 0), 0);
    assert.equal(finishedFigure(stats, null), "—", "while the responses load: never the other number");
    assert.equal(finishedFigure(stats, undefined), 18, "the Forms page keeps its weekly figure");
    assert.equal(finishedFigure(undefined, undefined), 0);
    assert.match(read("components/forms/UnfinishedTab.jsx"), /<StatCard icon=\{CheckCircle2\} label="Finished" value=\{finishedFigure\(stats, finishedCount\)\} \/>/);
    assert.match(read("components/flows/ResponsesTab.jsx"), /<UnfinishedTab sessions=\{sessions\} forms=\{[^}]+\}\)\)\} finishedCount=\{read\.data\?\.counts\?\.finished \?\? null\} \/>/,
      "Responses hands its own Finished count to the box");
  });

  it("F-2 a parked card waiting on mark Lost? stays on the board", () => {
    const rows = [
      { id: "a", name: "Tunde Bello", stage: "contacted", parked_until: "2027-02-15" },
      { id: "b", name: "Ada Eze", stage: "contacted", parked_until: "2027-02-15" },
      { id: "c", name: "Kola Ade", stage: "contacted", parked_until: null },
    ];
    const marks = { a: { action: "suggest_lost" }, b: { action: "parked" } };
    const shown = filterRows(rows, {}, { keepParked: keepDecisionCards(marks) }).map((r) => r.id);
    assert.deepEqual(shown, ["a", "c"], "the decision card stays; a plainly parked card is hidden");
    assert.deepEqual(filterRows(rows, {}).map((r) => r.id), ["c"], "without the rule nothing parked shows");
    assert.deepEqual(filterRows(rows, { parked: true }, { keepParked: keepDecisionCards(marks) }).map((r) => r.id), ["a", "b", "c"]);
    assert.equal(keepDecisionCards(undefined)({ id: "a" }), false);
    assert.match(read("components/work/PipelineView.jsx"), /filterRows\(allRows, filters, \{ me, today, keepParked \}\)/);
  });
});
