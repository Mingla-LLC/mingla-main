// Issue #4847 final gate 4 (FAIL, 17 Dec 2026) — the Admin half of the fixes.
//
//   F-3  P3-F5-3 a parked card waiting on "mark Lost?" offers Mark Lost? on its card panel too (beside Unpark), as Next up
//        does; any other parked card offers Unpark only
//   K-2  P3-F5-6 the Flows builder previews a form moved to Flows as its own page, in its own words (moved, own page h,
//        em and lead), so the kit never falls back to the Creators heading; a flow that was never a form is unchanged
//
// FAILS-ON-REVERT: restore the 787adb6764 NextLine.jsx (Unpark only) and F-3 fails; restore its flowsModel.js or
// formsPreview.js (no moved flag) and K-2 fails.
// Run: node --test src/__tests__/issue4847_flows_final4_fixes.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parkedActions, verbWords } from "../lib/nextAction.js";
import { previewDefFromFlow } from "../lib/flowsModel.js";
import { previewForm } from "../lib/formsPreview.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("#4847 final gate 4 fixes (Admin)", () => {
  it("F-3 a parked mark Lost? card offers Mark Lost? beside Unpark on its panel", () => {
    assert.deepEqual(parkedActions({ action: "suggest_lost", verb: "suggest_lost", meta: { parked: true } }), ["suggest_lost", "unpark"]);
    assert.deepEqual(parkedActions({ action: "parked", verb: "unpark" }), ["unpark"]);
    assert.deepEqual(parkedActions(null), ["unpark"]);
    assert.equal(verbWords("suggest_lost"), "Mark Lost?");
    const line = read("components/work/NextLine.jsx");
    const parkedBranch = line.slice(line.indexOf("{parked\n"), line.indexOf(": <>", line.indexOf("{parked\n")));
    assert.match(parkedBranch, /const lostDue|lostDue && \(/, "the parked branch draws the decision when it is due");
    assert.match(parkedBranch, /data-next-do="suggest_lost" onClick=\{\(\) => setLostFor\(true\)\}/, "it opens the same Lost sheet Next up opens");
    assert.match(parkedBranch, /\{verbWords\("suggest_lost"\)\}<\/button>/);
    assert.match(parkedBranch, /whitespace-nowrap/, "one-line buttons");
    assert.match(parkedBranch, />Unpark<\/button>/, "Unpark stays");
    assert.match(line, /const lostDue = parkedActions\(n\)\.includes\("suggest_lost"\);/);
  });

  it("K-2 a moved form's preview carries its own page words and the moved flag; a plain flow does not", () => {
    const moved = {
      steps: [{ id: "about_you", type: "details", form_fields: [{ key: "email", type: "email", label: "Email", required: true }], next: "thank_you" }, { id: "thank_you", type: "page", blocks: [] }],
      design: {}, own_page: { on: true, slug: "host-night", h: "Run a night", em: "with Mingla.", lead: "Tell us about it.", bg: "night" },
    };
    const p = previewForm({ id: "f1", key: "host-night", name: "Host night form" }, previewDefFromFlow(moved, "host", "Host night form"));
    assert.equal(p.moved, true);
    assert.deepEqual(p.own_page, { h: "Run a night", em: "with Mingla.", lead: "Tell us about it." }, "its own words only");
    assert.equal(p.audience, "host");
    assert.equal(p.preview, true, "still a preview: Send never submits");
    const tool = previewForm({ id: "f2", key: "tool-venues-followups", name: "Free tool follow-ups: Venue grader" }, previewDefFromFlow({ ...moved, own_page: undefined }, "host"));
    assert.equal(tool.moved, true);
    assert.deepEqual(tool.own_page, {}, "no own words: the kit uses the tool follow-up's words by its key");
    const plain = previewForm({ id: "f3", key: "creators-call", name: "Creators call" },
      previewDefFromFlow({ steps: [{ id: "about_you", type: "details", fields: [{ key: "email", required: true }] }], design: {} }, "creator"));
    assert.equal(plain.moved, undefined);
    assert.equal(plain.own_page, undefined);
  });
});
