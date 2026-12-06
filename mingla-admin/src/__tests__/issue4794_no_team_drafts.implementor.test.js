// Issue #4794 Phase 1: team drafts are retired from Mingla Admin. Agents show
// drafts in chat; only confirmed sends are logged on the record.
//
// INVARIANT I-4794-NO-TEAM-DRAFTS: Admin and the team connector never store, list or count message drafts; agents show drafts in chat and only confirmed sends are logged (crm_record_log / log_activity). Enforced by this test.
//
// SC-1: no file under mingla-admin/src (tests aside) names a team-draft symbol.
// SC-2: #/drafts, #/drafts?record=<id>, #/work-board?drafts=all and
//       #/work-board?draft=<id> open the Work board with no drawer.
// SC-4: the To review count is needs_person_mine + wording_mine.
// SC-5: Connect an agent lists no Drafts group.
//
// FAILS-ON-REVERT: import draftService (or any SC-1 symbol) anywhere in Admin,
// put "drafts" back in SIDE_KINDS, read draft/record/drafts in parseWorkView,
// or add the Drafts rows back to AGENT_ABILITIES, and a check below goes red.
//
// Run: node --test src/__tests__/issue4794_no_team_drafts.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RETIRED_PAGE_REDIRECTS, redirectHash } from "../lib/adminRoutes.js";
import { parseWorkView } from "../lib/workViews.js";
import { SIDE_KINDS, parseSide, parseSideValue, sideHref } from "../lib/panelStack.js";
import { AGENT_ABILITIES } from "../lib/agentConnect.js";
import { PLAN_TOOLS } from "../lib/opsModel.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, "..");
const ID = "47940000-0000-4000-8000-000000000001";

// Every team-draft name SC-1 forbids, as it would appear in code.
const FORBIDDEN = [
  /team_draft/,
  /draftService/,
  /\buseDrafts\b/,
  /useDraftCounts/,
  /useRecordDraftCount/,
  /DraftCountProvider/,
  /DraftsPage/,
  /DraftCard\b/,
  /DraftItem\b/,
  /splitDrafts/,
  /draftItemTitle/,
  /DraftNeeded/,
  /draft_needed/,
  /mingla:drafts-changed/,
  /\bsave_drafts\b|\bupdate_draft\b|\blist_drafts\b|\bwithdraw_drafts\b/,
  /lib\/draftModel/,
];

function sourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(jsx?|tsx?|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("#4794 SC-1: Admin names no team-draft symbol", () => {
  it("no source file under src (tests aside) names one", () => {
    const files = sourceFiles(SRC);
    assert.ok(files.length > 200, `only ${files.length} source files were read`);
    const hits = [];
    for (const file of files) {
      const text = fs.readFileSync(file, "utf8");
      for (const re of FORBIDDEN) {
        if (re.test(text)) hits.push(`${path.relative(SRC, file)}: ${re}`);
      }
    }
    assert.deepEqual(hits, []);
  });
  it("the deleted files stay deleted", () => {
    for (const rel of [
      "pages/DraftsPage.jsx",
      "components/drafts",
      "services/draftService.js",
      "hooks/useDrafts.js",
      "hooks/useDraftCounts.js",
      "lib/draftModel.js",
      "components/ops/DraftNeededList.jsx",
    ]) {
      assert.equal(fs.existsSync(path.join(SRC, rel)), false, rel);
    }
  });
});

describe("#4794 SC-2: old draft links open the Work board", () => {
  it("#/drafts and #/drafts?record=<id> go to Work", () => {
    assert.equal(RETIRED_PAGE_REDIRECTS.drafts.page, "work-board");
    assert.match(redirectHash("#/drafts"), /^#\/work-board\b/);
    assert.match(redirectHash(`#/drafts?record=${ID}`), /^#\/work-board\b/);
  });
  it("the board ignores draft, record and drafts=all", () => {
    for (const search of ["drafts=all", `draft=${ID}`, `record=${ID}`, `draft=${ID}&record=${ID}&drafts=all`]) {
      const view = parseWorkView(search);
      assert.equal(view.view, "board", search);
      assert.ok(!("draft" in view) && !("record" in view) && !("allDrafts" in view), search);
    }
    const page = fs.readFileSync(path.join(SRC, "pages/WorkBoardPage.jsx"), "utf8");
    assert.ok(!/view\.draft|view\.record|view\.allDrafts/.test(page), "the Work page opens no draft drawer");
  });
  it("a stored or linked drafts panel opens nothing; the rest still open", () => {
    assert.equal(SIDE_KINDS.includes("drafts"), false);
    assert.equal(parseSideValue("drafts:all"), null);
    assert.equal(parseSide(`side=drafts:${ID}`), null);
    assert.deepEqual(parseSide(`side=host:${ID}`), { kind: "host", id: ID });
    assert.equal(sideHref({ kind: "drafts", id: ID }), "");
  });
});

describe("#4794 SC-3 / SC-4: no draft tile, chip, pill or count", () => {
  const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
  it("Home has no Drafts waiting tile; the record panel no drafts chip; the board no Draft ready", () => {
    assert.ok(!/Drafts waiting|Draft counts may be out of date/.test(read("pages/RoleHomePage.jsx")));
    assert.ok(!/drafts? waiting|kind: "drafts"/.test(read("components/crm/RecordPanel.jsx")));
    assert.ok(!/Draft ready|All my message drafts|draftsReady/.test(read("components/ops/WorkBoard.jsx")));
  });
  it("the To review count is the cards waiting for a person plus the wording cards", () => {
    const hook = read("hooks/useReviewCount.js");
    assert.match(hook, /total: needsPerson \+ wording,/);
    assert.ok(!/draft_needed_mine|draftNeeded|drafts\.data/.test(hook));
  });
});

describe("#4794 rule 8: the queues only the Drafts page drew are deleted", () => {
  it("ReviewQueue is gone and WordingQueue.jsx keeps only the card the work card draws", () => {
    assert.equal(fs.existsSync(path.join(SRC, "components/ops/ReviewQueue.jsx")), false);
    const wording = fs.readFileSync(path.join(SRC, "components/ops/WordingQueue.jsx"), "utf8");
    assert.ok(!/export function WordingQueue\b/.test(wording));
    assert.match(wording, /export function WordingCard\(/);
  });
});

describe("#4794 SC-5: Connect an agent lists no Drafts group", () => {
  it("no ability is a draft tool or in a Drafts group; plan steps name none", () => {
    assert.ok(!AGENT_ABILITIES.some((a) => a.group === "Drafts"));
    for (const tool of ["save_drafts", "update_draft", "list_drafts", "withdraw_drafts"]) {
      assert.ok(!AGENT_ABILITIES.some((a) => a.tool === tool), tool);
      assert.ok(!PLAN_TOOLS.includes(tool), tool);
    }
  });
  it("log_activity says a follow-up is logged only after a confirmed send (C-2)", () => {
    const log = AGENT_ABILITIES.find((a) => a.tool === "log_activity");
    assert.match(log.detail, /follow-up only after you confirm it was sent \(confirmed_sent, confirmed_how\)/);
  });
});
