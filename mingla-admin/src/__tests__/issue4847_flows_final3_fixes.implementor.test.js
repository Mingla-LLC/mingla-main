// Issue #4847 final gate 3 (FAIL, 17 Dec 2026) — the Admin half of the fixes.
//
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
});
