// Issue #4847 P7 — Work › Review (S41), the data-move tools, and the P6 review nits, pinned in source
// and in the pure models (CI has no browser; the browser half is run locally, see the P7 report).
//
//   R-1  the page is a route (Work › Review) for the Hosts and Creators area, opened from Work and Pipeline
//   R-2  the queue: batches with done of total, the evidence filter, a page of 25 with ticks (S41.10)
//   R-3  the card: evidence opens in place, the suggestion names its proof, Confirm, Another stage only
//        where proof exists (others say what is missing), Undo for 10 seconds on the toast (S41.5 to S41.9)
//   R-4  every write goes through crmService to the crm_review_* / crm_4847_* functions
//   R-5  the words: evidence summary, the page-at-a-time stage, the batch button
//   R-6  the host card: the old stage struck through until the batch closes, Undo review on the card and
//        in History (S41.9, S41.12)
//   R-7  the WhatsApp import sits in Review › Tools, not in Automations › Health (U8)
//   R-8  Next up lateness reads hours past 60 minutes ("6 h late", never "368 min late")
//   R-10 U10: the Forms qualifier block in the builder: one per form, Host and Creator only, ask or one ICP
//   R-11 branch steps in the card builder: Yes and No paths, the card conditions, moves within a path
//   R-9  E6: Email on a card sends through Mingla (admin-send-email card_send), tracked; the mail app stays a choice
//
// Run: node --test src/__tests__/issue4847_p7_review.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bulkStageFor, evidenceSummary, needsWords, reviewBatchButton } from "../lib/reviewModel.js";
import { callByWords, durationWords } from "../lib/nextUp.js";
import { canAddType, newField, qualifierPatch, validationLine } from "../lib/formsModel.js";
import { cardBranchLine, insertStep, moveStepInList, newCardBranch, CARD_BRANCH_ON } from "../lib/flowModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("#4847 P7 Work › Review", () => {
  it("R-1 a route for the Hosts and Creators area, linked from Work and from the Pipeline banner", () => {
    assert.match(read("App.jsx"), /"work-review": WorkReviewPage/);
    assert.match(read("lib/access.js"), /"work-review": AREA\.CRM/);
    assert.match(read("lib/constants.js"), /\{ id: "work-review", label: "Review" \}/);
    assert.match(read("pages/WorkBoardPage.jsx"), /data-work-review-link=""[\s\S]*carryPanels\("#\/work-review"/);
    const p = read("components/work/PipelineView.jsx");
    assert.match(p, /data-review-banner=""/);
    assert.match(p, />Open Review<\/a>/);
  });

  it("R-2 the queue: live batches, filters, and a page of 25 with ticks", () => {
    const s = read("pages/WorkReviewPage.jsx");
    assert.match(s, /const PAGE = 25;/);
    assert.match(s, /data-review-batch=\{b\.batch\}/);
    assert.match(s, /reviewBatchButton\(b\)/);
    assert.match(s, /\["none", "No evidence"\]/);
    assert.match(s, /type="checkbox" aria-label=\{`Tick \$\{r\.name\}`\}/);
    assert.match(s, /crm\.reviewConfirmBulk\(\[\.\.\.ticked\], pipe, bulkStage\.stage, reason\)/);
    assert.ok(!/\b(79|131|641|725|581)\b/.test(s), "no hard-coded batch counts (S41.2: read live)");
  });

  it("R-3 the card: evidence in place, proof named, Confirm, Another stage with what is missing, Undo on the toast", () => {
    // Seth 13 Dec: the review moved onto the host card (CardReview, embedded); a Review row opens the card.
    const s = read("components/work/CardReview.jsx");
    const page = read("pages/WorkReviewPage.jsx");
    assert.match(page, /onClick=\{\(\) => openCard\(r\)\}/);
    // [TEST-MOD #4847] M60: a row opens its card bound to the Work › Review list (lib/listNav.js).
    assert.match(page, /openListRow\(REVIEW_LIST, \{ kind: kindOf\(r\.pipeline\), id: r\.record_id \}, ws\.open\)/);
    assert.match(page, /addEventListener\("crm:review-changed"/);
    assert.match(read("components/crm/RecordPanel.jsx"), /<CardReview key=\{`review:\$\{record\.id\}:\$\{pipeline\}`\} recordId=\{record\.id\} pipeline=\{pipeline\} embedded/);
    assert.match(s, /if \(!inQueue && !waiting\) return null;/,
      "Seth 16 Dec: outside the Review list only a card waiting for review shows the box; once reviewed the card goes back to normal (Undo is in History)");
    assert.match(s, /dispatchEvent\(new CustomEvent\("crm:review-changed"\)\)/);
    assert.match(s, /aria-expanded=\{open === e\.id\}/);
    assert.match(s, /data-review-suggestion=""/);
    assert.match(s, /` · proof: \$\{sug\.proof\}` : " · no proof found"/);
    assert.match(s, /data-review-confirm=""/);
    assert.match(s, /disabled=\{!o\.ok \|\| !c\.can_confirm\}/);
    assert.match(s, /` · needs \$\{needsWords\(o\)\}`/);
    assert.match(s, /duration: 10_000/);
    assert.match(s, /action: \{ label: "Undo"/);
    assert.match(s, /An agent may suggest; only a person confirms\./);
    assert.match(s, /line-through/);
  });

  it("R-4 every write goes through crmService", () => {
    const svc = read("services/crmService.js");
    for (const fn of ["crm_review_queue", "crm_review_card", "crm_review_confirm", "crm_review_confirm_bulk", "crm_review_undo", "crm_review_undo_batch",
      // [TEST-MOD #4847] M60: the leads move and the by-hand lead link are retired; the link-only catch-up replaces them.
      "crm_4847_move_demo_cards", "card_links_catch_up", "crm_4847_move_runs", "crm_4847_move_undo"]) {
      assert.ok(svc.includes(`supabase.rpc("${fn}"`), fn);
    }
    assert.ok(!/supabase\.rpc\(/.test(read("pages/WorkReviewPage.jsx")), "the page never calls the server itself");
  });

  it("R-5 the words", () => {
    assert.equal(evidenceSummary({ email: 2, call: 1, whatsapp: 0, note: 0, demo: 0, order: 0 }), "2 emails · 1 call");
    assert.equal(evidenceSummary({}), "no evidence");
    assert.equal(evidenceSummary({ note: 1, order: 1 }), "1 note or touch · paid orders");
    // #4847 P8 (M22): a linked brand on sale is evidence and is named, never counted as a number.
    assert.equal(evidenceSummary({ order: 1, brand: 1 }), "paid orders · brand on sale");
    assert.equal(evidenceSummary({ brand: 1 }), "brand on sale");
    assert.deepEqual({ ...bulkStageFor(3) }, { stage: "prospect", label: "New lead" });
    assert.deepEqual({ ...bulkStageFor(4) }, { stage: "lost", label: "Lost" });
    assert.equal(bulkStageFor(1), null);
    assert.equal(needsWords({ needs_rule: "demo_held", needs: "a linked demo that has taken place" }), "a held demo");
    assert.equal(needsWords({ needs: "a signed agreement" }), "a signed agreement");
    assert.equal(reviewBatchButton({ batch: 2, label: "Replied, Contacted", done: 3, total: 131 }), "2 · Replied, Contacted · 3 of 131");
  });

  it("R-6 the host card: old stage struck through while the batch is open; Undo review on the card and in History", () => {
    const h = read("components/work/HostOverview.jsx");
    assert.match(h, /row\.review_state === "reviewed" && row\.review_batch_open && row\.legacy_stage && row\.legacy_stage !== row\.stage/);
    assert.match(h, /line-through/);
    assert.match(h, /\{h\.review_id && <span><ReviewUndoButton/);
    assert.match(h, /crm\.reviewUndo\(recordId, pipeline, reason\)/);
  });

  it("R-7 the WhatsApp import sits in Review › Tools", () => {
    const h = read("components/work/ChannelsHealth.jsx");
    const health = h.slice(0, h.indexOf("export function WhatsAppImport"));
    assert.ok(!health.includes("data-wa-import"), "Health no longer carries the import");
    assert.match(health, /Work › Review › Tools/);
    assert.match(read("pages/WorkReviewPage.jsx"), /<WhatsAppImport \/>/);
  });

  it("R-9 Email on a card sends through Mingla and is tracked; the mail app stays a choice", () => {
    const h = read("components/work/HostOverview.jsx");
    assert.match(h, /data-card-email-open=""[^>]*onClick=\{\(\) => setMail\(email\)\}/);
    assert.match(h, /<CardEmailSheet open=\{!!mail\}/);
    const sheet = read("components/work/CardEmailSheet.jsx");
    // TEST-MOD #4847: the rich composer sends a document, From and a send key (Gmail send).
    // #4847 M38: plus the signature picked and the email a reply answers.
    assert.match(sheet, /sendCardEmail\(\{ recordId, pipeline, subject: subject\.trim\(\), document, from, sendKey, signature: signatureParam\(sigPicked\), replyTo: replyTo\?\.id \|\| null, brandId \}\)/);
    assert.match(sheet, />Use my mail app<\/a>/);
    assert.match(sheet, /e\?\.words \|\|/);
    assert.match(read("services/adminSendEmailService.js"), /action: "card_send", record_id: recordId/);
  });

  it("R-10 the qualifier block in the Forms builder", () => {
    const fields = [{ key: "email", type: "email", label: "Email", required: true }];
    assert.equal(canAddType(fields, "qualifier", "host"), true);
    assert.equal(canAddType(fields, "qualifier", "local"), false, "Locals have no rubric");
    const q = newField("qualifier", fields);
    assert.deepEqual({ type: q.type, required: q.required, mode: q.mode }, { type: "qualifier", required: true, mode: "ask" });
    assert.equal(canAddType([...fields, q], "qualifier", "host"), false, "one per form");
    assert.deepEqual(qualifierPatch("fixed", [{ id: "restaurant_bar", label: "Restaurant or bar" }]), { mode: "fixed", icp: "restaurant_bar" });
    assert.deepEqual(qualifierPatch("ask", []), { mode: "ask", icp: undefined });
    assert.match(validationLine("qualifier"), /never sees a grade/);
    const tab = read("components/forms/FieldsTab.jsx");
    assert.match(tab, /data-qualifier-props=""/);
    assert.match(tab, /canAddType\(fields, t, def\.audience\)/);
  });

  it("R-11 branch steps in the card automation builder", () => {
    assert.deepEqual(CARD_BRANCH_ON.map((b) => b.id), ["replied", "booked", "uploads_done", "grade", "opened_last", "clicked_last"]);
    let flow = { v: 1, steps: [{ id: "e1", type: "email" }] };
    const b = newCardBranch(flow);
    assert.deepEqual({ type: b.type, cond: b.cond, yes: b.yes, no: b.no }, { type: "branch", cond: { on: "replied", op: "is" }, yes: [], no: [] });
    flow = insertStep(flow, [], 1, b);
    flow = insertStep(flow, [b.id, "yes"], 0, { id: "t1", type: "task" });
    flow = insertStep(flow, [b.id, "yes"], 1, { id: "t2", type: "task" });
    flow = moveStepInList(flow, "t2", -1);
    assert.deepEqual(flow.steps[1].yes.map((s) => s.id), ["t2", "t1"], "a step moves inside its own path");
    assert.equal(cardBranchLine({ on: "grade", op: "is_not", value: "A" }), "Not: The card's grade is A?");
    const page = read("pages/AutomationsPage.jsx");
    assert.match(page, /const ADDABLE = CARD_STEP_TYPES\.map\(/, "branch is addable");
    assert.match(page, /data-branch-path=\{`\$\{s\.id\}:\$\{side\}`\}/);
    assert.match(page, /depth < CARD_BRANCH_MAX_DEPTH/);
  });

  it("R-12 a Work card's title and its link chips wrap, never cut (the open demo cards carry long titles)", () => {
    const board = read("components/ops/WorkBoard.jsx");
    assert.ok(!/line-clamp-2[^"]*\$\{WORDS\}`\}>\{card\.title\}/.test(board), "the title is not clamped");
    const chips = read("components/ops/CardSubtasks.jsx");
    const lc = chips.slice(chips.indexOf("export function LinkChips"), chips.indexOf("export function LinkChips") + 1400);
    assert.ok(!lc.includes("truncate"), "link chip labels are not truncated");
  });

  it("R-8 Next up lateness reads hours past 60 minutes", () => {
    const due = new Date("2026-12-11T09:00:00Z").toISOString();
    const at = new Date(due).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    assert.equal(callByWords(due, Date.parse(due) + 368 * 60000), `Call by ${at} · 6 h late`);
    assert.equal(callByWords(due, Date.parse(due) + 45 * 60000), `Call by ${at} · 45 min late`);
    assert.equal(callByWords(due, Date.parse(due) - 12 * 60000), `Call by ${at} · 12 min left`);
    assert.equal(callByWords(due, Date.parse(due) - 150 * 60000), `Call by ${at} · 2 h left`);
    assert.equal(durationWords(60), "60 min");
    assert.equal(durationWords(61), "1 h");
    assert.ok(!/min late`/.test(read("components/work/NextUp.jsx")), "NextUp has no minutes-only wording of its own");
  });
});
