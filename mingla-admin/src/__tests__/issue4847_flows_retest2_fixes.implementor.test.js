// Issue #4847 retest 2 (FAIL, 17 Dec 2026) — the Admin half of the fixes.
//
//   S-1  P2-RT2-1 the Response panel's line under the name names the step reached in words from the server
//        (step_reached_word), never the step's id ("reached book")
//   S-2  the sweep: a state or an entry point the Admin has no word for yet reads as words, never as its key
//
// Run: node --test src/__tests__/issue4847_flows_retest2_fixes.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { entryWord, keyWords, responseStateWord, responseStepWord } from "../lib/flowsModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("#4847 retest 2 fixes (Admin)", () => {
  it("S-1 the panel line names the step reached in words, never its id", () => {
    assert.equal(responseStepWord({ step_reached: "book", step_reached_word: "The booking" }), "The booking");
    assert.equal(responseStepWord({ step_reached: "book" }), "", "no word from the server: nothing, never the id");
    assert.equal(responseStepWord({ step_reached_word: "  Pick a time " }), "Pick a time");
    assert.equal(responseStepWord(null), "");
    const panel = read("components/flows/ResponsePanel.jsx");
    assert.match(panel, /responseStepWord\(r\) \? ` · Last step: \$\{responseStepWord\(r\)\}` : ""/);
    // No component under Flows › Responses prints a stored step id.
    for (const f of ["components/flows/ResponsePanel.jsx", "components/flows/ResponsesTab.jsx"]) {
      assert.doesNotMatch(read(f), /\{r\.step_reached\b|\$\{r\.step_reached\}|r\.ending\b|r\.path\.map\(|r\.card_action|r\.routing_status/, `${f} prints a stored key`);
    }
  });

  it("S-2 an unknown state or entry point reads as words, never as its key", () => {
    assert.equal(keyWords("thank_you"), "Thank you");
    assert.equal(keyWords("SOME-new_way"), "Some new way");
    assert.equal(keyWords(null), "");
    assert.equal(entryWord("ad"), "Meta ad");
    assert.equal(entryWord("partner_link"), "Partner link");
    assert.equal(responseStateWord({ state: "stopped" }), "Unfinished");
    assert.equal(responseStateWord({ state: "half_way" }), "Half way");
  });
});
