// Issue #4847 M27 — many brands and places on one card, and possible duplicates flagged and resolved, pinned
// in source and in the pure model (CI has no browser).
//
//   L-1  the header pill: "Not signed up", "On Mingla", "On Mingla · 3 brands" (linked and team brands, once)
//   L-2  the links list: kind tag, Live, Main, Make main, Remove with a reason; team brands read-only
//   L-3  the search is a standalone LinkSearch; MinglaLinkField keeps its one-brand form for older callers
//   L-4  the duplicate pill: "Possible duplicate" / "2 possible duplicates", plain reasons, Open, Merge…, Not a
//        duplicate; Merge goes through the card's own merge flow with that card chosen
//   L-5  Work › Review › Duplicates: a tab with a count, Hosts and Creators pairs, the same resolves, the empty words
//   L-6  services call the M27 RPCs; Brand and team follows the main brand and counts the rest
//   L-7  no "keep the link here only": two hosts on one brand are a team, not a duplicate
//
// Run: node --test src/__tests__/issue4847_card_links_duplicates.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  brandCount, duplicateFlagLabel, duplicateReasonWords, linkList, linkMovedWords, onMinglaHelp, onMinglaLabel, sourceWords,
} from "../lib/cardLinksModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const PANEL = read("components/crm/RecordPanel.jsx");
const FIELD = read("components/crm/MinglaLinkField.jsx");
const FLAG = read("components/crm/DuplicateFlag.jsx");
const HYGIENE = read("components/crm/RecordHygiene.jsx");
const VIEW = read("components/work/DuplicatesView.jsx");
const REVIEW = read("pages/WorkReviewPage.jsx");
const SERVICE = read("services/crmService.js");
const TEAM = read("components/crm/HostTeamSection.jsx");

const brand = (id, extra = {}) => ({ id: `l-${id}`, kind: "brand", target_id: id, name: `Brand ${id}`, is_main: false, source: "hand", sources: ["hand"], removable: true, also_on: [], ...extra });

describe("#4847 M27 card links and duplicates", () => {
  it("L-1 the header pill counts every brand once, linked or on the team", () => {
    assert.equal(onMinglaLabel([], { brand_id: null }), "Not signed up");
    assert.equal(onMinglaLabel([brand("a", { is_main: true })], {}), "On Mingla");
    const three = [brand("a", { is_main: true }), brand("b"), { ...brand("c"), id: null, source: "team", sources: ["team"], team_role: "brand_owner", removable: false }];
    assert.equal(onMinglaLabel(three, {}), "On Mingla · 3 brands");
    assert.equal(brandCount([brand("a"), brand("a")], {}), 1, "a brand both linked and on the team counts once");
    assert.equal(onMinglaLabel(null, { brand_id: "x" }), "On Mingla", "an answer without links still reads the main brand");
    const placeOnly = [{ id: "p1", kind: "place", target_id: "p", name: "Lantern Hall", is_main: true }];
    assert.equal(onMinglaLabel(placeOnly, {}), "Not signed up");
    assert.match(onMinglaHelp(placeOnly, {}), /Linked to the place Lantern Hall/);
    assert.match(onMinglaHelp(three, {}), /on 3 Mingla brands\. The main brand decides Live/);
    assert.match(PANEL, /<Popover label=\{onMinglaLabel\(current\.data\?\.links, record\)\}[^>]*dataAttr="header-on-mingla"/);
    assert.match(PANEL, /help=\{onMinglaHelp\(current\.data\?\.links, record\)\}/);
    // An older answer shape ({ brand, place }) still reads.
    assert.deepEqual(linkList({ brand: { id: "b", name: "B", is_live: true } }).map((l) => [l.kind, l.is_main]), [["brand", true]]);
  });

  it("L-2 the links list: tag, Live, Main, Make main, Remove with a reason; team brands have no Remove", () => {
    assert.match(FIELD, /export function CardLinksList\(/);
    assert.match(FIELD, /\{l\.kind === "brand" \? "Brand" : "Place"\}/);
    assert.match(FIELD, /<Badge variant="success">Live<\/Badge>/);
    assert.match(FIELD, /data-link-main=""[\s\S]*?>Main<\/span>/);
    assert.match(FIELD, />Make main<\/button>/);
    assert.match(FIELD, /\{l\.id && l\.removable !== false && \(/, "Remove only on a stored link");
    assert.match(FIELD, /placeholder="Why remove it\?"/);
    assert.match(FIELD, /disabled=\{disabled \|\| !reason\.trim\(\) \|\| busy === l\.id\}/, "Remove needs a reason");
    assert.match(FIELD, /data-link-also-on=""/);
    assert.equal(sourceWords({ sources: ["team"], team_role: "event_manager" }), "On the team · Events");
    assert.equal(sourceWords({ sources: ["hand", "team"], team_role: "brand_owner" }), "On the team · Owner");
    assert.equal(sourceWords({ source: "auto", sources: ["auto"] }), "Linked by itself");
    assert.match(read("lib/cardLinksModel.js"), /TEAM_HELP = "They're on this brand's team in Mingla\."/);
    assert.match(PANEL, /onAdd=\{\(kind, row\) => runLink\(`add:\$\{row\.id\}`, \(\) => addCardLink\(record\.id, kind, row\.id\)/);
    assert.match(PANEL, /onSetMain=\{\(l\) => runLink\(l\.id, \(\) => setMainCardLink\(record\.id, l\.id\)/);
    assert.match(PANEL, /onRemove=\{\(l, why\) => runLink\(l\.id, \(\) => removeCardLink\(record\.id, l\.id, why\)/);
  });

  it("L-3 the search stands alone; the older one-brand form still works", () => {
    assert.match(FIELD, /export function LinkSearch\(\{ disabled = false, saving = false, onPick, onCancel = null/);
    assert.match(FIELD, /export function MinglaLinkField\(/);
    assert.match(FIELD, /onSave\(kind === "brand" \? \{ brand_id: row\.id \} : \{ place_pool_id: row\.id \}\)/);
    assert.match(FIELD, />\s*Add a brand or place\s*</);
  });

  it("L-4 the duplicate pill and its resolves", () => {
    assert.equal(duplicateFlagLabel([]), "");
    assert.equal(duplicateFlagLabel([{}]), "Possible duplicate");
    assert.equal(duplicateFlagLabel([{}, {}]), "2 possible duplicates");
    assert.equal(duplicateReasonWords({ reason: "shared_phone" }), "Same phone");
    assert.equal(duplicateReasonWords({ reason: "shared_email" }), "Same email");
    assert.equal(duplicateReasonWords({ reason: "same_account" }), "Same Mingla account");
    assert.equal(duplicateReasonWords({ reason: "similar_name" }), "Similar name");
    assert.match(FLAG, /dataAttr="header-duplicates"/);
    assert.match(FLAG, /bg-\[var\(--color-warning-50\)\]/, "amber");
    assert.match(FLAG, /<SideLink side=\{side\(d\)\}[^>]*>Open<\/SideLink>/);
    assert.match(FLAG, />Merge…<\/button>/);
    assert.match(FLAG, />Not a duplicate<\/button>/);
    assert.match(FLAG, /dismissDuplicate\(record\.id, d\.record_id, reason\.trim\(\)\)/);
    assert.match(FLAG, /undismissDuplicate\(record\.id, d\.record_id\)/, "Undo on the toast");
    assert.match(PANEL, /<DuplicateFlag record=\{record\} duplicates=\{current\.data\?\.duplicates\}/);
    assert.match(PANEL, /onMerge=\{\(pick\) => setHygieneAsk\(\{ mode: "merge", tick: Date\.now\(\), pick \}\)\}/);
    assert.match(HYGIENE, /if \(request\.mode === "merge"\) openMerge\(request\.pick \|\| null\);/);
    assert.match(HYGIENE, /if \(preset && !rows\.some\(\(r\) => r\.id === preset\.id\)\) rows\.unshift\(preset\);/);
  });

  it("L-5 Work › Review › Duplicates", () => {
    assert.match(REVIEW, /\["duplicates", "Duplicates"\]/);
    assert.match(REVIEW, /counts=\{\{ duplicates: dupCount \}\}/);
    assert.match(REVIEW, /tab === "duplicates" \? <DuplicatesView/);
    assert.match(VIEW, /crm\.duplicatePairs\("hosts"\)/);
    assert.match(VIEW, /crm\.duplicatePairs\("creators"\)/);
    assert.match(VIEW, />No possible duplicates\.<\/p>/);
    assert.match(VIEW, /<MergePairSheet pair=\{merge\.pair\}/);
    assert.match(VIEW, /crm\.dismissDuplicate\(a\.id, b\.id, reason\)/);
    assert.match(VIEW, />Merge…<\/button>/);
    assert.match(VIEW, />Not a duplicate<\/button>/);
    assert.match(HYGIENE, /export function MergePairSheet\(/);
    assert.match(HYGIENE, /mergeRecords\(kept\.id, drop\.id, newRequestKey\(\)\)/);
  });

  it("L-6 services and the Brand and team block", () => {
    for (const fn of ["crm_record_link_add", "crm_record_link_remove", "crm_record_link_set_main", "crm_duplicate_dismiss", "crm_duplicate_undismiss"]) {
      assert.match(SERVICE, new RegExp(`supabase\\.rpc\\("${fn}"`), fn);
    }
    assert.match(TEAM, /\{moreBrands > 0 \? "Main brand" : "Brand"\}/);
    assert.match(TEAM, /Also on \{moreBrands\} more/);
    // [TEST-MOD #4847 B1] the "Brand / Main brand" block left the host card: the brands are in the Brands tab, the team in Contacts.
    assert.ok(!/<HostTeamSection/.test(PANEL));
    assert.match(PANEL, /<HostContacts record=\{record\}/);
    assert.deepEqual(linkMovedWords({ moved_to: "live", record: { name: "Harmattan Club" } }, { stage: "setup" }), { variant: "success", title: "Harmattan Club moved to Live" });
    assert.equal(linkMovedWords({ moved_to: "setup", record: { name: "H" } }, { stage: "live" }).variant, "warning");
    assert.equal(linkMovedWords({ moved_to: null }, {}), null);
  });

  it("L-7 two hosts on one brand are not a duplicate; nothing offers to unlink a team member's brand", () => {
    assert.ok(!/Keep (the )?link (here )?only/i.test(FLAG + VIEW), "no keep-the-link-here-only");
    assert.ok(!/shared_brand|shared_place/.test(FLAG + VIEW + read("lib/cardLinksModel.js")));
    assert.match(VIEW, /Two hosts on one brand are not listed/);
  });
});

describe("#4847 duplicates: Compare (Seth 13 Dec)", () => {
  it("Compare opens both cards side by side", () => {
    const v = fs.readFileSync(path.join(ROOT, "components/work/DuplicatesView.jsx"), "utf8");
    assert.match(v, /data-duplicate-compare=""/);
    assert.match(v, /ws\.closeAll\(\); ws\.open\(\{ kind, id: pair\.a\.id \}\); ws\.open\(\{ kind, id: pair\.b\.id \}\);/);
  });
});
