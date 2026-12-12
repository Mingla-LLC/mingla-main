// Issue #4847 P5 Part A — the conductor's NEEDS WORK list on the P4 Work pages,
// pinned in source so CI (which has no browser) catches a slide back. The
// browser half is issue4847_button_overflow.browser.test.mjs (run locally).
//
//   A-1  Pipeline: one header per column (the ink bar); the stage strip is one
//        summary box (S3.4), not a second grey header row per column
//   A-2  Pipeline cards carry no unlabeled "Move…" select
//   A-3  labels are never cut: card names and notes wrap, the host panel's
//        stage row wraps instead of truncating "Book a demo" / "Stage …",
//        filter buttons say their whole label, the header search is not cut
//   A-4  with a panel open only the board and panels move sideways: the
//        title, the view tabs and the filters carry ws-pin, which the shell
//        keeps in place (--ws-x, --ws-w)
//   A-5  under 600px the Work header wraps so the four view tabs have a row
//   A-6  U9 Add a host (S27.10 to S27.12): one tap per ICP plus + New ICP…, and the
//        card needs its name plus one way to reach them
//
// Run: node --test src/__tests__/issue4847_p5_work_fixes.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const PIPE = read("components/work/PipelineView.jsx");
const CARD = PIPE.slice(PIPE.indexOf("function BoardCard("), PIPE.indexOf("export function PipelineView("));

describe("#4847 P5 Part A: the Work pages", () => {
  it("A-1 each column has one header: its name, its count (conversion on hover) and its menu", () => {
    // [TEST-MOD #4847] P9 (Seth 11 Dec, "the heading and filters are taking up so much space"): the stage strip
    // only repeated each column's count; it is gone, and the conversion moved onto the column's count (title).
    assert.doesNotMatch(PIPE, /data-stage-strip/);
    assert.equal((PIPE.match(/<header className="relative shrink-0 rounded-t-\[8px\] bg-\[var\(--a-head\)\]/g) || []).length, 1);
    assert.match(PIPE, /<span className="tabular-nums" title=\{conv \|\| undefined\}>\{c\.cards\.length\}<\/span>/);
  });

  it("A-2 a pipeline card has no move select of its own", () => {
    assert.doesNotMatch(CARD, /<select/);
    assert.doesNotMatch(CARD, /Move…/);
  });

  it("A-3 names, notes and button labels are never cut", () => {
    assert.doesNotMatch(CARD, /truncate/);
    assert.match(CARD, /data-card-name="" className="w-full min-w-0 break-words/);
    const panel = read("components/crm/RecordPanel.jsx");
    assert.match(panel, /data-record-section="stage" className="mt-2(?:\.5)? flex min-w-0 flex-wrap/);
    assert.doesNotMatch(panel, /<span className="truncate">(Book a demo|Mark signed|Move to)/);
    const filters = read("components/work/FilterBar.jsx");
    assert.doesNotMatch(filters, /max-w-\[14rem\] items-center gap-1 truncate/);
    const kit = read("components/work/WorkKit.jsx");
    assert.doesNotMatch(kit.slice(kit.indexOf("export function Chip("), kit.indexOf("export const SOURCE_WORDS")), /truncate/);
    assert.doesNotMatch(read("components/layout/Header.jsx"), /hidden truncate md:inline">\{searchLabel\}/);
    for (const f of ["components/work/NextUp.jsx", "components/work/CallsView.jsx"]) {
      assert.doesNotMatch(read(f), /className="truncate text-\[15px\] font-semibold/, f);
    }
  });

  it("A-4 the title, tabs and filters stay put while the board scrolls sideways", () => {
    // [TEST-MOD #4847] P9 (S0.9, Seth 11 Dec): Work is one fixed screen. The board scrolls sideways inside its
    // own box, so the title, the tabs and the filters stay put without the old ws-pin offset, and an open panel
    // sits at the right beside the view (not after a wide view). issue4847_p9_fit W-1, W-2 hold the new shape.
    const page = read("pages/WorkBoardPage.jsx");
    assert.match(page, /<div className="min-w-0 shrink-0"><PageHeader title="Work"/);
    assert.match(page, /data-work-frame="" className="min-w-0 shrink-0"><WorkHeader/);
    assert.doesNotMatch(page, /data-wide-view|ws-pin/);
    assert.doesNotMatch(PIPE, /data-wide-view|ws-pin/);
    assert.match(PIPE, /<FilterBar scope="pipeline"/);
    assert.match(PIPE, /data-board-scroll="" className="relative min-h-0 min-w-0 flex-1 overflow-x-auto/);
  });

  it("A-5 under 600px the four Work views take their own row", () => {
    const page = read("pages/WorkBoardPage.jsx");
    assert.match(page, /<PageHeader title="Work" phoneWrap inline=/);
    assert.match(page, /aria-label="Work views" className="[^"]*max-\[599\.98px\]:order-last max-\[599\.98px\]:w-full/);
    assert.match(read("components/ui/PageHeader.jsx"), /phoneWrap \? "max-\[599\.98px\]:h-auto max-\[599\.98px\]:flex-wrap/);
  });

  it("A-6 Add a host: ICP chips with + New ICP…, and a name plus one way to reach them", () => {
    const form = read("components/crm/AddRecordForm.jsx");
    assert.match(form, /if \(requireReach && values\.identifiers\.length === 0\) \{\s*setError\("Add one way to reach them: a phone number, an email or a handle\."\);/);
    assert.match(form, /data-new-icp=""[\s\S]{0,400}?>\+ New ICP…<\/button>/);
    assert.match(form, /data-icp-chip=\{i\.id\}/);
    assert.match(PIPE, /icpChips requireReach/);
    assert.match(PIPE, /crm\.icpAdd\(pipeline, label, null, reason\)/);
  });
});
