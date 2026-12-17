// Issue #4847 final test (FAIL, 17 Dec 2026) — the Admin half of the fixes.
//
//   R-1  P2-3 a response's answers are plain lines (the question's words and the answer chosen), never raw JSON
//   R-2  P3 a person who reached the booking and never booked shows "Did not book", not "Finished"
//   L-1  P3 the Flows list says a flow lives on the website's booking page (/schedule) instead of "Not on any page"
//   O-1  P3 Needs an outcome says "no owner" for an unowned card (the server sends no name, never "A teammate")
//   G-1  P2-1 the card's grade comes from the card read (crm_record_get carries it; the panel reads record.grade)
//
// Run: node --test src/__tests__/issue4847_flows_final_fixes.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RESPONSE_STATE_WORDS, outreachUrl, responseAnswerLines, responseStateWord, sendableFlows, showsOnWords } from "../lib/flowsModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = path.resolve(ROOT, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("#4847 final test fixes (Admin)", () => {
  it("R-1 answers are question and answer in words; nothing is JSON", () => {
    const lines = responseAnswerLines({ answer_lines: [
      { question: "What do you run?", answer: "Events" },
      { question: "Roughly how much do you take in a month?", answer: "The top band" },
      { question: "Social", answer: { platform: "instagram", handle: "@harmattan" } },
      { question: "Days", answer: ["Fri", "Sat"] },
      { question: "  ", answer: "dropped: no question" },
      { question: "Empty", answer: "" },
    ] });
    assert.deepEqual(lines, [
      { question: "What do you run?", answer: "Events" },
      { question: "Roughly how much do you take in a month?", answer: "The top band" },
      { question: "Social", answer: "instagram, @harmattan" },
      { question: "Days", answer: "Fri, Sat" },
    ]);
    assert.deepEqual(responseAnswerLines({ answers: { q_events: { dec: "b" } } }), [], "no lines from the server: nothing raw is shown");
    const panel = read("components/flows/ResponsePanel.jsx");
    assert.match(panel, /responseAnswerLines\(r\)\.map\(\(line, i\) =>/);
    assert.doesNotMatch(panel, /answerWords\(|Object\.entries\(r\.answers\)/, "the stored answers are never printed as they are");
  });

  it("R-2 reached the booking and never booked: Did not book", () => {
    assert.equal(responseStateWord({ state: "finished", did_not_book: true }), "Did not book");
    assert.equal(responseStateWord({ state: "finished", did_not_book: false }), RESPONSE_STATE_WORDS.finished);
    assert.equal(responseStateWord({ state: "stopped" }), "Unfinished"); // [TEST-MOD #4847 retest P2-A] the word of its filter chip
    for (const f of ["components/flows/ResponsePanel.jsx", "components/flows/ResponsesTab.jsx"]) {
      assert.match(read(f), /<Badge variant=\{r\.state === "finished" && !r\.did_not_book \? "live" : "draft"\}>\{responseStateWord\(r\)\}<\/Badge>/, f);
    }
  });

  it("L-1 a flow on the /schedule page says so", () => {
    assert.equal(showsOnWords([], "/schedule"), "The /schedule page");
    assert.equal(showsOnWords(["outreach_link"], "/schedule/creators"), "The /schedule/creators page, Outreach link");
    assert.equal(showsOnWords([], null), "Not on any page");
    assert.equal(showsOnWords(["own_page"]), "Own page");
    assert.match(read("pages/FlowsPage.jsx"), /showsOnWords\(f\.shows_on, f\.home_page\)/);
    const m56 = fs.readFileSync(path.join(REPO, "supabase/migrations/20290207104847_issue_4847_m56_flows_migrate_forms.sql"), "utf8");
    assert.match(m56, /'home_page', CASE f\.key WHEN 'book-a-call-website' THEN '\/schedule'/);
  });

  it("O-1 an unowned card says no owner", () => {
    assert.match(read("components/work/NeedsOutcomeList.jsx"), /it\.owner_name \? ` · \$\{it\.owner_name\}` : " · no owner"/);
    const m55 = fs.readFileSync(path.join(REPO, "supabase/migrations/20290206104847_issue_4847_m55_demo_outcomes_touches.sql"), "utf8");
    assert.match(m55, /'owner_name', CASE WHEN o\.owner_email IS NULL THEN NULL ELSE public\.ops_name\(o\.owner_email\) END/);
  });

  it("G-1 the card's grade is on the card read", () => {
    assert.match(read("components/crm/RecordPanel.jsx"), /<GradeDisc grade=\{record\.grade\} \/>/);
    const m53 = fs.readFileSync(path.join(REPO, "supabase/migrations/20290204104847_issue_4847_m53_flows_admin_reads.sql"), "utf8");
    assert.match(m53, /'record', public\.crm_record_json\(v_rec\) \|\| COALESCE\(\(SELECT jsonb_build_object\('grade', x\.grade, 'grade_source', x\.grade_source\)/);
  });

  it("P0-2 Send a flow builds the one flow address the website resolves (/apply/<flow key>?t=<token>)", () => {
    assert.equal(outreachUrl("book-a-call-website", "T".repeat(43)), `https://usemingla.com/apply/book-a-call-website?t=${"T".repeat(43)}`);
  });

  it("P0-2 Send a flow offers only a flow whose link opens now (in use, or with its own booking page)", () => {
    const rows = [
      { id: "1", kind: "flow", status: "live", in_use: true, home_page: null },
      { id: "2", kind: "flow", status: "live", in_use: false, home_page: "/schedule" },
      { id: "3", kind: "flow", status: "live", in_use: false, home_page: null },
      { id: "4", kind: "flow", status: "draft", in_use: false, home_page: "/schedule" },
      { id: "5", kind: "form", status: "live", in_use: false },
    ];
    assert.deepEqual(sendableFlows(rows).map((f) => f.id), ["1", "2"]);
    assert.deepEqual(sendableFlows(null), []);
    assert.match(read("components/flows/CardFlowActions.jsx"), /const flows = sendableFlows\(read\.data\?\.rows\);/);
  });
});
