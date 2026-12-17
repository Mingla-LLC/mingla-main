// Issue #4847 retest 1 (FAIL, 17 Dec 2026) — the Admin half of the fixes.
//
//   U-1  P2-A someone who stopped partway reads "Unfinished"; under Unfinished, the flow responses that answered About
//        you and then stopped are listed above the old Unfinished screen
//   P-1  P2-B Path shows the steps in words from the server, never step ids
//   H-1  P3 a version with no person behind it (made by Mingla) says "Mingla", never "someone"
//   B-1  P3 Book it for them tells the board to re-read, so the card shows in Demo booked at once
//   C-1  P3 "1 card", never "1 cards"
//
// Run: node --test src/__tests__/issue4847_flows_retest_fixes.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cardsWord, partwayResponses, responsePathWords, responseStateWord } from "../lib/flowsModel.js";
import { notifyBoardChanged, subscribeBoardChanged } from "../lib/boardSignal.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("#4847 retest fixes (Admin)", () => {
  it("U-1 stopped partway reads Unfinished, and is listed under Unfinished", () => {
    assert.equal(responseStateWord({ state: "stopped" }), "Unfinished");
    assert.equal(responseStateWord({ state: "expired" }), "Unfinished");
    assert.equal(responseStateWord({ state: "stopped", did_not_book: true }), "Did not book");
    const rows = [
      { response_id: "a", response_kind: "submission", state: "stopped" },
      { response_id: "b", response_kind: "session", state: "stopped" },
      { response_id: "c", response_kind: "submission", state: "finished" },
      { response_id: "d", response_kind: "submission", state: "in_progress" },
      { response_id: "e", response_kind: "submission", state: "expired" },
    ];
    assert.deepEqual(partwayResponses(rows).map((r) => r.response_id), ["a", "e"]);
    assert.deepEqual(partwayResponses(null), []);
    const tab = read("components/flows/ResponsesTab.jsx");
    assert.match(tab, /filters\.status === "unfinished" \? \(\s*<>[\s\S]*?partwayResponses\(read\.data\?\.rows\)\.length > 0[\s\S]*?<UnfinishedTab /);
  });

  it("P-1 Path is in words, never step ids", () => {
    assert.deepEqual(responsePathWords({ path: ["about_you", "q_event_organizer"], path_words: ["About you", "The questions"] }), ["About you", "The questions"]);
    assert.deepEqual(responsePathWords({ path: ["about_you", "start_free"] }), [], "no words from the server: nothing, never the ids");
    assert.deepEqual(responsePathWords({ path_words: ["About you", "", null, 3] }), ["About you"]);
    const panel = read("components/flows/ResponsePanel.jsx");
    assert.match(panel, /\{responsePathWords\(r\)\.join\(" → "\)\}/);
    assert.doesNotMatch(panel, /r\.path\.map\(/);
  });

  it("H-1 a version made by Mingla says Mingla", () => {
    const tabs = read("components/flows/FlowTabs.jsx");
    assert.match(tabs, /\{v\.who \|\| "Mingla"\}/);
    assert.doesNotMatch(tabs, /"someone"/);
  });

  it("B-1 Book it for them re-reads the board at once", () => {
    const seen = [];
    const off = subscribeBoardChanged((p) => seen.push(p));
    notifyBoardChanged("hosts");
    off();
    notifyBoardChanged("creators");
    assert.deepEqual(seen, ["hosts"]);
    const bad = subscribeBoardChanged(() => { throw new Error("listener"); });
    const err = console.error; console.error = () => {};
    try { assert.doesNotThrow(() => notifyBoardChanged("hosts")); } finally { console.error = err; bad(); }
    assert.equal(typeof subscribeBoardChanged(null), "function");
    const panel = read("components/crm/RecordPanel.jsx");
    assert.match(panel, /<BookForThemDialog [^\n]*onBooked=\{\(\) => \{[^\n]*notifyBoardChanged\(pipeline\); \}\} \/>/);
    const board = read("components/work/PipelineView.jsx");
    assert.match(board, /useEffect\(\(\) => subscribeBoardChanged\(\(p\) => \{ if \(p === pipeline\) refetchBoard\?\.\(\{ quiet: true \}\); \}\), \[pipeline, refetchBoard\]\);/);
  });

  it("C-1 one card, two cards", () => {
    assert.equal(cardsWord(1), "1 card");
    assert.equal(cardsWord(0), "0 cards");
    assert.equal(cardsWord(2), "2 cards");
    assert.equal(cardsWord(undefined), "0 cards");
    const page = read("pages/GradingPage.jsx");
    assert.doesNotMatch(page, /\} cards ·/);
    assert.equal((page.match(/\{cardsWord\(r\.cards\)\}/g) || []).length, 2);
  });
});
