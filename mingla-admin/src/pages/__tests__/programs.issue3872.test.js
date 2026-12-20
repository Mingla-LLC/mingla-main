// Issue #3872 — the Programs group: Creators, Gigs, Mingla Locals and
// Disputes, each on its own page and calling the agreed server contract.
// Gig budget levels are retired: a gig carries the exact pay the host set.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { NAV_GROUPS } from "../../lib/constants.js";
import { redirectHash } from "../../lib/adminRoutes.js";

const root = path.resolve(import.meta.dirname, "../..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const code = (file) => read(file).replace(/^\s*\/\/.*$/gm, "");

const service = code("services/creatorProgramsService.js");
const creators = code("components/programs/CreatorProgramSection.jsx") /* [TEST-MOD #4847] M60 */;
const gigs = code("pages/ProgramGigsPage.jsx");
const locals = code("pages/locals/LocalsPanel.jsx");
const disputes = code("pages/ProgramDisputesPage.jsx");
const app = code("App.jsx");

// #4130 + #3872: the four pages sit right under Hosts and creators in the
// Outreach group (no separate Programs group), each still its own page.
// #4847 S1: Creators and Mingla Locals moved into Work › Pipeline (tabs
// Creators and Locals); Gigs and Disputes stay their own pages in Outreach.
test("Gigs and Disputes sit in Outreach; Creators and Mingla Locals open in Work › Pipeline", () => {
  const group = NAV_GROUPS.find((g) => g.label === "Outreach");
  assert.ok(group, "Outreach group");
  assert.equal(NAV_GROUPS.some((g) => g.label === "Programs"), false);
  const ids = group.items.map((i) => `${i.id}:${i.label}`);
  assert.ok(ids.includes("program-gigs:Gigs") && ids.includes("program-disputes:Disputes"));
  assert.equal(ids.some((i) => i.startsWith("program-creators") || i.startsWith("program-locals")), false);
  for (const [id, page] of [["program-gigs", "ProgramGigsPage"], ["program-disputes", "ProgramDisputesPage"]]) {
    assert.match(app, new RegExp(`"${id}": ${page},`));
  }
  assert.equal(redirectHash("#/program-creators"), "#/work-board?view=pipeline&tab=creators");
  assert.equal(redirectHash("#/program-locals"), "#/work-board?view=pipeline&tab=locals");
  assert.equal(NAV_GROUPS.flatMap((g) => g.items).some((i) => i.id === "gig-queue"), false, "the stacked page is gone from the menu");
  // #4130 + #3872: the old address is a retired id in lib/adminRoutes.js, query kept.
  assert.equal(redirectHash("#/gig-queue"), "#/program-disputes", "old #/gig-queue links open Disputes");
  assert.equal(redirectHash("#/gig-queue?gig=g1"), "#/program-disputes?gig=g1");
  assert.equal(fs.existsSync(path.join(root, "pages/GigQueuePage.jsx")), false);
});

// [TEST-MOD #4847] M60 (spec 6.3): the Programs › Creators page is retired; the queue feeds the Creators board's "New in
// the programme" column and Programme filter (Work › Pipeline), and the decisions are made in the record's panel.
test("Creators: pipeline from admin_creator_queue, decisions through admin_creator_decide, ok:false is a failure", () => {
  assert.match(service, /rpc\(name, params\)/);
  assert.match(service, /"admin_creator_queue", \{ p_status: status \}/);
  assert.match(service, /write\("admin_creator_decide", \{\s*p_creator_id: creatorId,\s*p_decision: decision,\s*p_note:/);
  assert.match(service, /data\.ok === false\) throw new ProgramWriteError/);
  // #4402: five columns (Asked for more has its own) and a full-page record.
  for (const words of ["Needs a person", "Setting up", "Waiting on creator", "Verified", "Declined or suspended"]) assert.match(read("lib/creatorPrograms.js"), new RegExp(`label: "${words}"`));
  assert.match(read("components/work/PipelineView.jsx"), /CREATOR_COLUMNS/);
  assert.match(creators, /aria-label="Setup checks"/);
  assert.match(creators, /title="History"/);
  assert.match(creators, /decisionNoteError\(kind, reason\)/, "a missing reason blocks Decline or Suspend before any call");
  assert.match(creators, /decisionNoteError\("ask_more", askNote\)/, "a missing note blocks Ask for more before any call");
  assert.match(creators, /setError\(programErrorMessage\(cause\)\)/, "a failed decision shows in its dialog");
});

test("Gigs: read-only list with plain state words, the gig's pay and the shared timeline in a drawer", () => {
  assert.match(gigs, /contractStateWord\(row\.state\)/);
  assert.match(gigs, /getContractWorkspace\(gig\.contract_id\)/);
  assert.match(gigs, /<GigTimeline /);
  assert.match(gigs, /Read-only\. Mingla watches; the two parties run the deal\./);
  assert.doesNotMatch(gigs, /supabase\.rpc\(|\.functions\.invoke\(/, "the Gigs page writes nothing");
  assert.match(gigs, /payUpToWord\(row\.pay_up_to_minor, row\.pay_currency \?\? row\.currency\)/);
  assert.match(code("pages/crm/GigTimeline.jsx"), /gigEventWord\(event\.kind\)/);
  assert.doesNotMatch(code("pages/crm/GigTimeline.jsx"), /replaceAll\("_"/);
});

test("Budget levels are gone: no ranges editor, tab, table read or save call", () => {
  assert.equal(fs.existsSync(path.join(root, "pages/programs")), false, "the ranges editor folder still exists");
  for (const [name, source] of [["service", service], ["gigs page", gigs], ["lib", code("lib/creatorPrograms.js")]]) {
    assert.doesNotMatch(source, /budget/i, `${name} still mentions budget levels`);
  }
  assert.doesNotMatch(gigs, /tab=|<Tabs /, "the Gigs page keeps no second tab");
});

test("Mingla Locals: city programs and six operations tabs keep the existing decisions", () => {
  assert.match(service, /write\("local_city_program_save", \{[\s\S]*p_monthly_rate_minor: monthlyRateMinor,\s*p_payout_currency: payoutCurrency,/);
  assert.doesNotMatch(service, /p_monthly_usd_minor/);
  assert.match(locals, /active · .*reserved · .*total/);
  assert.match(locals, /"Open" : "Paused"/);
  assert.match(locals, /label="Paid in"|>Paid in</);
  for (const tab of ["messages", "applications", "picks", "reviews", "payouts", "city-programs"]) assert.match(locals, new RegExp(`id: "${tab}"`));
  for (const rpc of ["local_application_decide", "local_review_decide", "local_month_void", "local-payout", "admin_local_queue"]) assert.match(service, new RegExp(rpc));
  assert.match(locals, /Invite to sign agreement/);
  assert.match(locals, /Only the applicant can sign and activate the reserved seat/);
  assert.doesNotMatch(locals, /Approved agreement version|Seat Local/);
  assert.match(locals, /Create city program/);
  assert.match(locals, /Open applications immediately/);
  assert.match(code("pages/ProgramLocalsPage.jsx"), /Mingla—not the place/);
  assert.doesNotMatch(locals, /\$150|Monthly USD|\.toFixed\(/, "no hard-coded USD rate or minor-unit maths on screen");
});

test("Disputes: escalated only, evidence pack, three outcomes through the existing decide path", () => {
  assert.match(service, /"admin_gig_queue"/);
  assert.match(service, /functions\.invoke\("gig-dispute-resolve"/);
  for (const label of ["Release fee", "Partial refund", "Full refund"]) assert.match(disputes, new RegExp(label));
  assert.match(disputes, /Evidence pack/);
  for (const row of ["Terms", "Locked script", "Delivered video", "Offers"]) assert.match(disputes, new RegExp(`label="${row}"`));
  assert.match(disputes, /refundPercentToBps\(refundPercent\)/, "admins type a percentage, never basis points");
  assert.doesNotMatch(disputes, /basis points/i);
  assert.match(disputes, /This can't be undone\./);
});
