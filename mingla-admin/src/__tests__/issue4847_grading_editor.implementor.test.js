// Issue #4847 P5 U6 — the Grading editor (S8, S37), its pure rules and its page.
//
//   G-1  Try a lead scores exactly as the server's grading_score: points, A/B cut-offs,
//        floors only on a full set, caps after, a cap at C decides even with answers missing (SC-24)
//   G-2  the save call's shape: questions as {key, points[3]}, cut-offs, rules, grade_actions (S37)
//   G-3  a draft that cannot be saved says why (cut-offs, points, a destination with no target)
//   G-4  "In one sentence" says what each grade does (S37.10)
//   G-5  the page: Save asks a reason and names version n+1 (SC-23); anyone with the area edits,
//        with a reason (Seth's answer 2): no two-named-editors check; the seven tabs; the
//        per-grade builder (send them to, starts, who is told, park)
//
// Run: node --test src/__tests__/issue4847_grading_editor.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultActions, draftChanged, draftFromVersion, draftProblems, gradeSentence, moveItem, savePayload, scoreDraft } from "../lib/gradingModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = fs.readFileSync(path.join(ROOT, "pages/GradingPage.jsx"), "utf8");

const LIVE = {
  version: 1,
  cutoffs: { A: 40, B: 30 },
  rules: [
    { if: { question: "paid", answer: "none" }, max: "C", label: "No paid sales" },
    { if: { question: "sold", answer: "big" }, min: "B", label: "Big sellers" },
  ],
  grade_actions: defaultActions(),
  questions: ["rev", "book", "paid", "sold", "dec"].map((key, i) => ({
    key, order: i + 1, form_wording: `Q ${key}`, call_wording: `Call ${key}`,
    answers: [
      { key: key === "paid" ? "lots" : key === "sold" ? "big" : "top", label: "Top", points: 10 },
      { key: "mid", label: "Middle", points: 5 },
      { key: key === "paid" ? "none" : "low", label: "Bottom", points: 0 },
    ],
  })),
};
const all = (over = {}) => ({ rev: "top", book: "top", paid: "lots", sold: "big", dec: "top", ...over });

describe("#4847 U6 the Grading editor", () => {
  it("G-1 Try a lead gives the server's score and grade", () => {
    const d = draftFromVersion(LIVE);
    assert.deepEqual([scoreDraft(d, all()).score, scoreDraft(d, all()).grade], [50, "A"]);
    assert.equal(scoreDraft(d, all({ dec: "low" })).grade, "A", "40 is A (A from 40)");
    assert.equal(scoreDraft(d, all({ dec: "low", rev: "mid" })).grade, "B", "35 is B");
    assert.equal(scoreDraft(d, all({ dec: "low", rev: "low", book: "mid", sold: "mid" })).grade, "C", "25 is C");
    const capped = scoreDraft(d, all({ paid: "none" }));
    assert.deepEqual([capped.score, capped.grade, capped.rule], [40, "C", "No paid sales"], "rules beat points");
    const early = scoreDraft(d, { paid: "none" });
    assert.deepEqual([early.grade, early.answered], ["C", 1], "a cap at C decides before every answer is in");
    const floor = scoreDraft(d, all({ rev: "low", book: "low", dec: "low", paid: "mid" }));
    assert.deepEqual([floor.score, floor.grade, floor.rule], [15, "B", "Big sellers"], "a floor lifts a full set");
    assert.equal(scoreDraft(d, { rev: "top", sold: "big" }).grade, null, "no floor on a partial set");
  });

  it("G-2 the save call's shape", () => {
    const d = draftFromVersion(LIVE);
    d.questions = moveItem(d.questions, 0, 1);
    d.questions[0].answers[0].points = 12;
    const p = savePayload(d);
    assert.deepEqual(p.questions[0], { key: "book", points: [12, 5, 0] });
    assert.deepEqual(p.questions[1], { key: "rev", points: [10, 5, 0] });
    assert.deepEqual(p.cutoffs, { A: 40, B: 30 });
    assert.deepEqual(p.rules[0], { if: { question: "paid", answer: "none" }, max: "C", label: "No paid sales" });
    assert.deepEqual(Object.keys(p.grade_actions), ["A", "B", "C"]);
    assert.deepEqual(p.grade_actions.A, { dest: null, automation_id: null, notify: { to: "owner" }, call_by_minutes: 15 });
    assert.deepEqual(p.grade_actions.C.park, { days: 90, until_next_paid: true });
    assert.equal(draftChanged(d, draftFromVersion(LIVE)), true);
    assert.equal(draftChanged(draftFromVersion(LIVE), draftFromVersion(LIVE)), false);
  });

  it("G-3 a draft that cannot be saved says why", () => {
    const d = draftFromVersion(LIVE);
    assert.deepEqual(draftProblems(d), []);
    d.cutoffs = { A: 30, B: 30 };
    d.grade_actions.A = { ...d.grade_actions.A, dest: { kind: "scheduler" } };
    d.grade_actions.C = { ...d.grade_actions.C, dest: { kind: "page", url: "http://example.test" } };
    const words = draftProblems(d).join(" ");
    assert.match(words, /Set A above B/);
    assert.match(words, /Grade A: pick a scheduler/);
    assert.match(words, /Grade C: the page link starts with https:\/\//);
  });

  it("G-4 one sentence per grade", () => {
    const lists = { schedulers: [{ key: "demo30", name: "30-minute demo · Nigeria rotation" }], automations: [{ id: "a1", name: "New A lead" }], team: [] };
    assert.equal(gradeSentence("A", { dest: { kind: "scheduler", scheduler_key: "demo30" }, automation_id: "a1", notify: { to: "owner" }, call_by_minutes: 15 }, lists),
      "An A from this rubric sees the 30-minute demo · Nigeria rotation scheduler, starts New A lead. The card owner is told by Host app push and email, with a call within 15 minutes.");
    assert.equal(gradeSentence("C", { dest: { kind: "page", url: "https://usemingla.com/start" }, notify: { to: "none" }, park: { days: 90, until_next_paid: true } }, lists),
      "A C from this rubric is sent to usemingla.com/start, and the card is parked (90 days or their next paid date). Nobody is told.");
  });

  it("G-5 the page: a reason on every save, version n+1, anyone edits, seven tabs, the grade builder", () => {
    // #4847 S4b: the save is "Save for all" (it says who it reaches); "Save as a copy" is the other way to save.
    assert.match(PAGE, /<ReasonSheet open=\{saving\} title=\{`Save \$\{name\} for all as version \$\{nextVersion\}`\}/);
    assert.match(PAGE, /crm\.saveRubric\(row\.pipeline, row\.icp, savePayload\(draft\), reason\)/);
    assert.doesNotMatch(PAGE, /Seth and Aaron|canEditRubric|only two/i, "Q15 / answer 2: no named-editor gate");
    for (const tab of ["ICPs", "Rubrics", "Question bank", "Not graded yet", "Every door", "Unfinished forms", "How grades did"]) {
      assert.ok(PAGE.includes(`"${tab}"`), `tab ${tab}`);
    }
    for (const part of ["Send them to", "Starts", "Who is told", "Park the card", "data-grade-sentence", "Try a lead"]) {
      assert.ok(PAGE.includes(part), part);
    }
    const svc = fs.readFileSync(path.join(ROOT, "services/crmService.js"), "utf8");
    assert.match(svc, /supabase\.rpc\("grading_rubric_save"/);
  });
});
