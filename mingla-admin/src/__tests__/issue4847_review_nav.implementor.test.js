// Issue #4847 (Seth, 16 Dec): reviewing cards in fewer clicks.
//
//   N-1  the card panel steps through Work › Review's list in its order: Previous / Next, "Reviewing n of N"
//   N-2  after Confirm the next card that still needs review opens in the same panel (replace, not a new panel)
//   N-3  a refresh after a review keeps a reviewed card in its place, so Previous still reaches it
//   N-4  keys J / K / Enter only while this card's panel has focus, never while typing or in a sheet
//   N-5  one flat review block: decision first, three evidence rows then Show all, rows open on tap
//   N-6  a reviewed card outside the list goes back to normal (Undo lives in History)
//
// Run: node --test src/__tests__/issue4847_review_nav.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mergeQueue, nextToReview, queueStep, reviewQueue } from "../lib/reviewQueueNav.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const row = (id, state = "needs_review") => ({ record_id: id, pipeline: "hosts", name: id, review_state: state });

describe("#4847 Work › Review: in-panel navigation", () => {
  it("N-1 queueStep moves one either way and stops at the ends", () => {
    const rows = mergeQueue(null, "k", [row("a"), row("b"), row("c")]);
    assert.equal(queueStep(rows, "b", 1).id, "c");
    assert.equal(queueStep(rows, "b", -1).id, "a");
    assert.equal(queueStep(rows, "a", -1), null);
    assert.equal(queueStep(rows, "c", 1), null);
    assert.equal(queueStep(rows, "zz", 1), null);
  });

  it("N-2 nextToReview skips reviewed cards, wraps to an earlier one, and is null when none are left", () => {
    const rows = mergeQueue(null, "k", [row("a"), row("b", "reviewed"), row("c"), row("d")]);
    assert.equal(nextToReview(rows, "a").id, "c");
    const later = rows.map((r) => (r.id === "c" || r.id === "d" ? { ...r, reviewed: true } : r));
    assert.equal(nextToReview(later, "d").id, "a");
    assert.equal(nextToReview(later.map((r) => ({ ...r, reviewed: true })), "a"), null);
  });

  it("N-3 a refresh with the same key keeps a dropped card in place as reviewed; a new key starts again", () => {
    const first = { key: "1|open|any|0", rows: mergeQueue(null, "1|open|any|0", [row("a"), row("b"), row("c")]) };
    const after = mergeQueue(first, "1|open|any|0", [row("a"), row("c"), row("d")]);
    assert.deepEqual(after.map((r) => [r.id, r.reviewed]), [["a", false], ["b", true], ["c", false], ["d", false]]);
    assert.deepEqual(mergeQueue(first, "1|open|any|1", [row("x")]).map((r) => r.id), ["x"]);
  });

  it("N-3 the store publishes, marks and clears", () => {
    reviewQueue.publish({ key: "k", rows: [row("a"), row("b")], label: "Needs review" });
    reviewQueue.markReviewed("a");
    assert.equal(reviewQueue.state.rows[0].reviewed, true);
    reviewQueue.markReviewed("a", false);
    assert.equal(reviewQueue.state.rows[0].reviewed, false);
    reviewQueue.clear();
    assert.equal(reviewQueue.state.rows.length, 0);
  });

  it("N-1 N-2 the panel strip, the in-place step and the advance after Confirm are wired", () => {
    const s = read("components/work/CardReview.jsx");
    assert.match(s, /Reviewing \{qAt \+ 1\} of \{total\}/);
    assert.match(s, /data-review-prev=""[^>]*disabled=\{qAt <= 0\}/);
    assert.match(s, /data-review-next=""[^>]*disabled=\{qAt >= total - 1\}/);
    assert.match(s, /reviewQueue\.markReviewed\(recordId\);\s*const next = inQueue \? nextToReview\(reviewQueue\.state\.rows, recordId\) : null;/);
    assert.match(s, /if \(next\) queue\.open\(next, recordId\);/);
    assert.match(s, /queue\.nextPage\(recordId\)/);
    const page = read("pages/WorkReviewPage.jsx");
    assert.match(page, /workspace\.replace\(at, \{ kind: r\.pipeline === "creators" \? "creator" : "host", id: r\.id \}\)/);
    assert.match(page, /reviewQueue\.publish\(\{/);
    assert.match(page, /useEffect\(\(\) => \(\) => reviewQueue\.clear\(\), \[\]\);/);
    assert.match(read("hooks/useWorkspacePanels.js"), /replace\(index, panel\) \{/);
  });

  it("N-4 keys only while this panel has focus, never while typing or in a sheet", () => {
    const s = read("components/work/CardReview.jsx");
    assert.match(s, /closest\?\.\("input,textarea,select,\[contenteditable='true'\],\[aria-modal='true'\]"\)\) return;/);
    assert.match(s, /rootRef\.current\?\.closest\("\[data-workspace-panel\]"\)/);
    assert.match(s, /e\.key === "j" \|\| e\.key === "J"/);
    assert.match(s, /e\.key === "k" \|\| e\.key === "K"/);
  });

  it("N-5 N-6 one flat block, three evidence rows then Show all, and a reviewed card outside the list shows nothing", () => {
    const s = read("components/work/CardReview.jsx");
    const emb = s.slice(s.indexOf("if (embedded) {"), s.indexOf("<aside aria-label=\"Review this card\""));
    assert.ok(!/<Box /.test(emb), "no box inside the box on the card");
    assert.match(emb, /const shown = allEvidence \? ev : ev\.slice\(0, 3\);/);
    assert.match(emb, /Show all \{ev\.length\}/);
    assert.match(emb, /if \(!inQueue && !waiting\) return null;/);
    assert.match(emb, /Undo is in History\./);
  });
});
