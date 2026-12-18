// Issue #4847 P5 U7 — the Automations page (S23, S25, S31.5 to S31.10).
//
//   U7-1  what starts it: groups with counts (every group listed, booking reminders are system)
//   U7-2  status (Failing wins; system always On) and where it was made
//   U7-3  a blank automation per trigger (S31.6 opens the builder with that trigger picked)
//   U7-4  sending health per kind over 30 days (S23.16)
//   U7-5  the page: every save, publish and on/off asks a reason; the preview calls the
//         sender's own renderer (forms-admin "preview"), never a copy of it; a blank is said
//         and holds the send; system reminders have no off switch; a form's automation opens
//         in its form; the sidebar counts failing automations
//
// Run: node --test src/__tests__/issue4847_automations_page.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { blankAutomation, madeIn, sendsHealth, startsCounts, startsGroup, startsWords, statusOf } from "../lib/automationModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const PAGE = read("pages/AutomationsPage.jsx");

describe("#4847 U7 the Automations page", () => {
  const rows = [
    { id: "1", trigger: { kind: "stage_entered", pipeline: "hosts", stage: "setup" }, on: true, live_version: 2, origin: "pipeline" },
    { id: "2", trigger: { kind: "grade_set", grade: "C" }, on: false, status: "draft", origin: "grading" },
    { id: "3", form_id: "f", trigger: { kind: "form_submitted" }, on: true, live_version: 1, failing_since: "2026-12-10T10:00:00Z" },
    { id: "4", system: "booking_reminder_24h", trigger: { kind: "booking" } },
  ];
  it("U7-1 what starts it, with counts", () => {
    // [TEST-MOD #4847 S8] M55 adds the Demo outcome group (every group is listed, even at 0).
    assert.deepEqual(startsCounts(rows), { stage_entered: 1, grade_set: 1, call_outcome: 0, demo_outcome: 0, form_submitted: 1, booking: 1 });
    assert.equal(startsGroup(rows[3]), "booking");
    assert.equal(startsWords(rows[0], (p, s) => (s === "setup" ? "Setting up" : s)), "Hosts enters Setting up");
    assert.equal(startsWords(rows[1]), "Graded C");
    assert.equal(startsWords({ trigger: { kind: "call_outcome", outcome: "spoke_follow_up" } }), "Call outcome: Spoke, follow up");
  });
  it("U7-2 status and where it was made", () => {
    assert.deepEqual(rows.map(statusOf), ["On", "Draft", "Failing", "On"]);
    assert.deepEqual(rows.map(madeIn), ["Pipeline", "Grading", "Forms", "System"]);
  });
  it("U7-3 a blank automation per trigger", () => {
    assert.deepEqual(blankAutomation("call_outcome").trigger, { kind: "call_outcome", outcome: "spoke_follow_up" });
    assert.equal(blankAutomation("grade_set").origin, "grading");
    assert.deepEqual(blankAutomation().flow, { v: 1, steps: [] });
    assert.equal(blankAutomation().stops.unsub, true);
  });
  it("U7-4 sending health, 30 days", () => {
    const now = Date.parse("2026-12-11T12:00:00Z");
    const h = sendsHealth([
      { kind: "automation", status: "sent", sent_at: "2026-12-10T10:00:00Z" },
      { kind: "automation", status: "skipped", due_at: "2026-12-09T10:00:00Z" },
      { kind: "automation", status: "held", due_at: "2026-12-11T10:00:00Z" },
      { kind: "booking_reminder", status: "scheduled", due_at: "2026-12-12T10:00:00Z" },
      { kind: "automation", status: "sent", sent_at: "2026-10-01T10:00:00Z" },
    ], now);
    assert.deepEqual(h["Automation emails"], { sent: 1, skipped: 1, stopped: 0, waiting: 0, held: 1 });
    assert.deepEqual(h["Booking reminders"], { sent: 0, skipped: 0, stopped: 0, waiting: 1, held: 0 });
  });
  it("U7-5 the page", () => {
    assert.match(PAGE, /<ReasonSheet open=\{!!sheet\}/);
    assert.match(PAGE, /crm\.saveAutomation\(id, \{ \.\.\.draft, name: draft\.name\.trim\(\) \}, draft\.draft_rev, reason\)/);
    assert.match(PAGE, /crm\.publishCardAutomation\(id, draft\.draft_rev, reason\)/);
    assert.match(PAGE, /crm\.setAutomationOn\(id, sheet === "on", reason\)/);
    assert.match(PAGE, /crm\.previewAutomationEmail\(automationId, step\.id, rec \|\| null\)/);
    assert.match(read("services/crmService.js"), /functions\.invoke\("forms-admin", \{ body: \{ action: "preview"/);
    assert.match(PAGE, /data-preview-blanks=""/);
    assert.match(PAGE, /nothing goes out with a blank/);
    assert.match(PAGE, /Booking reminders cannot be switched off/);
    assert.doesNotMatch(PAGE.slice(PAGE.indexOf("function SystemEditor")), /setAutomationOn/);
    assert.match(PAGE, /href=\{`#\/forms\?form=\$\{a\.form_id\}&tab=automations`\}/);
    assert.match(read("components/layout/Sidebar.jsx"), /item\.id === "automations" \? automationsFailing/);
  });
});
