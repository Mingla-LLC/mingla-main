// Issue #4847 S4b — Admin side of the S4 review's answers 1 to 5 (and Books as, item 8).
//
//   B-1  Book it for them: the zone rule (theirs if known, else yours, and the words say which); open times by day
//   B-2  the card menu opens the dialog (no longer disabled); the dialog books through growth-tools-book with your
//        session (supabase.functions.invoke, never a service key) and says each refusal in plain words
//   Q-1  Question sets: Save as a copy (name + reason, flows_question_set_copy) and Save for all shows its reach
//   R-1  Results › First sale by grade reads flows_first_sale_by_grade and shows "n of m (r%)"
//   W-1  Will it send?: Meta pixel, CAPI token (yes/no), HostQualifiedLead "Off until switched on", TikTok and Reddit "Not set up"
//   D-1  autosave sends no reason (no audit row); restore still sends one
//   K-1  Host types: Books as, one of the scheduler's eight booking host types
//
// Run: node --test src/__tests__/issue4847_flows_s4b.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BOOKING_ICPS, STAFF_BOOK_WORDS, firstSaleRows, slotsByDay, staffBookZone, willItSendRows } from "../lib/flowsModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const repo = (p) => fs.readFileSync(path.resolve(ROOT, "../..", p), "utf8");

describe("#4847 S4b Book it for them", () => {
  it("B-1 times show in the lead's zone when known, else yours, and the words say which", () => {
    assert.deepEqual(staffBookZone("Africa/Lagos", "America/New_York"), { zone: "Africa/Lagos", words: "Times are in their time zone (Africa/Lagos)." });
    const mine = staffBookZone(null, "America/New_York");
    assert.equal(mine.zone, "America/New_York");
    assert.match(mine.words, /your time zone \(America\/New_York\)\. We don't know theirs/);
    assert.equal(staffBookZone("", "").zone, "UTC");
  });
  it("B-1 open times are grouped by the day they fall on in that zone", () => {
    // 2027-03-01 23:30 UTC is 00:30 on 2 March in Lagos (UTC+1), so it lands on the second day there.
    const a = Date.UTC(2027, 2, 1, 10, 0) / 1000;
    const b = Date.UTC(2027, 2, 1, 23, 30) / 1000;
    const lagos = slotsByDay([a, b], "Africa/Lagos");
    assert.deepEqual(lagos.map((d) => [d.day, d.times.map((t) => t.label)]), [["2027-03-01", ["11:00"]], ["2027-03-02", ["00:30"]]]);
    assert.equal(slotsByDay([a, b], "UTC").length, 1);
    assert.equal(lagos[0].times[0].iso, new Date(a * 1000).toISOString());
    assert.equal(slotsByDay([a, a + 86400, a + 2 * 86400], "UTC", 2).length, 2, "at most maxDays days");
  });
  it("B-2 the menu item is live and opens the dialog; the dialog books with your own session", () => {
    const panel = read("components/crm/RecordPanel.jsx");
    assert.match(panel, /onClick=\{\(\) => \{ close\(\); setBookFor\(true\); \}\}>Book it for them…<\/MenuItem>/);
    assert.doesNotMatch(panel, /BOOK_FOR_THEM_NEEDS/);
    assert.match(panel, /<BookForThemDialog open=\{bookFor\}/);
    const svc = read("services/flowsService.js");
    assert.match(svc, /functions\.invoke\("growth-tools-book", \{ body: \{ action: "staff_book", record_id: recordId, start: startIso, time_zone: timeZone \} \}\)/);
    assert.match(svc, /action: "slots", audience: "host", shape: "compact"/);
    assert.doesNotMatch(svc, /service_role|SERVICE_ROLE/i, "never the service role from the browser");
    const dialog = read("components/flows/CardFlowActions.jsx");
    assert.match(dialog, /const recordId = record\?\.id \|\| null;[\s\S]*staffBookPrepare\(recordId\)/);
    assert.match(dialog, /data-book-refused/);
  });
  it("B-2 every refusal has plain words (Do not contact, no email, a taken slot, no access)", () => {
    for (const k of ["do_not_contact", "no_email", "slot_taken", "forbidden"]) assert.ok(STAFF_BOOK_WORDS[k]?.length > 10, k);
    assert.match(STAFF_BOOK_WORDS.do_not_contact, /Do not contact/);
    assert.match(STAFF_BOOK_WORDS.slot_taken, /Pick another time/);
  });
});

describe("#4847 S4b Question sets, Results, Will it send, drafts, Books as", () => {
  it("Q-1 Save as a copy asks a name and a reason; Save for all shows who it reaches", () => {
    const g = read("pages/GradingPage.jsx");
    assert.match(g, /data-save-copy=""/);
    assert.match(g, /copyQuestionSet\(row\.pipeline, row\.icp, copyName\.trim\(\), reason, changed \? savePayload\(draft\) : null\)/);
    assert.match(g, /saveLabel="Save for all"/);
    assert.match(g, /questionSetReach\(row\.pipeline, row\.icp\)/);
    assert.match(g, /This changes it for \$\{reach\.cards\}/);
    const svc = read("services/flowsService.js");
    assert.match(svc, /rpc\("flows_question_set_copy", \{ p_pipeline: pipeline, p_from_icp: fromIcp, p_label: label, p_reason: reason, p_draft: draft \}\)/);
    assert.match(svc, /rpc\("flows_question_set_reach", \{ p_pipeline: pipeline, p_icp: icp \}\)/);
  });
  it("R-1 First sale by grade: n of m with a rate, Not graded for none, no rate with no responses", () => {
    const rows = firstSaleRows([{ grade: "A", responses: 4, first_sale: 1 }, { grade: "none", responses: 0, first_sale: 0 }]);
    assert.deepEqual(rows, [
      { grade: "A", label: "Grade A", responses: 4, first_sale: 1, rate: 25 },
      { grade: "none", label: "Not graded", responses: 0, first_sale: 0, rate: null },
    ]);
    const t = read("components/flows/FlowTabs.jsx");
    assert.match(t, /firstSaleByGrade\(form\.id, days\)/);
    assert.doesNotMatch(t, /Mingla does not record a first sale/);
  });
  it("W-1 Will it send?: Meta, TikTok and Reddit as yes/no; HostQualifiedLead is Off until switched on", () => {
    const off = willItSendRows({ meta: { pixel: true, capi_token: false, qualified_lead_on: false }, tiktok: { set_up: false }, reddit: { set_up: false } });
    assert.deepEqual(off.map((r) => [r.id, r.words]), [
      ["meta_pixel", "Set"], ["meta_capi", "Not seen"], ["meta_hql", "Off until switched on"], ["tiktok", "Not set up"], ["reddit", "Not set up"],
    ]);
    assert.equal(willItSendRows({ meta: { qualified_lead_on: true } })[2].words, "On");
    assert.equal(willItSendRows(null).every((r) => r.ok === false), true);
    assert.match(read("components/flows/FlowTabs.jsx"), /willItSendRows\(others\.data\)/);
    // The server answers yes/no only (the SQL suite checks no id or token comes back).
    const m54 = repo("supabase/migrations/20290205104847_issue_4847_m54_flows_followons.sql");
    assert.match(m54, /'capi_token', EXISTS/);
  });
  it("D-1 an autosave sends no reason; a restore still sends one", () => {
    const svc = read("services/flowsService.js");
    assert.match(svc, /export const AUTOSAVE_REASON = null;/);
    assert.match(read("components/flows/FlowBuilder.jsx"), /saveFlowDraft\(flowId, cur\.rev, sent, AUTOSAVE_REASON\)/);
    assert.match(read("components/flows/FlowTabs.jsx"), /saveFlowDraft\(form\.id, rev, restoring\.definition, `Restored version \$\{restoring\.version\}: \$\{reason\}`/);
  });
  it("K-1 Books as offers exactly the scheduler's eight booking host types", () => {
    assert.deepEqual(BOOKING_ICPS.map((b) => b.value), ["events", "trips", "experiences", "restaurants", "hotels", "art", "play", "other"]);
    const ctx = repo("supabase/functions/growth-tools-book/bookingContext.ts");
    const icps = ctx.match(/export const ICP_VALUES = \[([^\]]+)\]/)[1].match(/"([a-z]+)"/g).map((x) => x.replace(/"/g, ""));
    assert.deepEqual(BOOKING_ICPS.map((b) => b.value), icps, "the same list as the booking function");
    const g = read("pages/GradingPage.jsx");
    assert.match(g, /setBooksAs\(sheet\.pipeline, sheet\.id, booksAs, reason\)/);
    assert.match(g, /data-books-as-edit=\{r\.icp\}/);
  });
});
