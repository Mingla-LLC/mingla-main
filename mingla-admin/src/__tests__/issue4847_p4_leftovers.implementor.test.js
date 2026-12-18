// Issue #4847 P5 — the P4 leftovers and U10's links.
//
//   L-1  Tasks › Show › Up for grabs: open cards nobody owns (S15, S18.1)
//   L-2  Standup (S18.6): Up for grabs first; each row adds "Due today or overdue"
//   L-3  the host card: Lost in one pipeline only; the Automation box (what runs, next send,
//        Open automation); the Demo steps box (tick with a reason)
//   L-4  Team dashboard sets the weekly call target, with a reason (S4.1)
//   L-5  Forms (S20.8, S20.9): Copy link, a tagged link for an ad or a post, Copy link on each row
//
// Run: node --test src/__tests__/issue4847_p4_leftovers.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WORK_SHOW, periodRows, periodWindow, workFilter } from "../lib/workViews.js";
import { campaignSlug, formLink, taggedLink } from "../lib/formLinks.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

describe("#4847 P5 the P4 leftovers", () => {
  it("L-1 Up for grabs on Tasks", () => {
    assert.ok(WORK_SHOW.some((o) => o.value === "up_for_grabs" && o.label === "Up for grabs"));
    const cards = [{ id: 1, status: "todo", owners: [] }, { id: 2, status: "doing", owners: [{ email: "a@x.test" }] }, { id: 3, status: "done", owners: [] }];
    assert.deepEqual(workFilter(cards, { show: "up_for_grabs", type: "all" }).map((c) => c.id), [1]);
  });

  it("L-2 Standup: Up for grabs first, and due today or overdue", () => {
    const win = periodWindow("today", new Date(2026, 11, 11, 10, 0));
    const today = win.dueBy;
    const cards = [
      { id: 1, number: 1, title: "Nobody's", status: "doing", owners: [], due_on: today },
      { id: 2, number: 2, title: "Ada's late", status: "todo", owners: [{ email: "ada@x.test" }], due_on: "2026-12-01" },
      { id: 3, number: 3, title: "Ada's later", status: "todo", owners: [{ email: "ada@x.test" }], due_on: "2027-01-01" },
    ];
    const { rows, totals } = periodRows(cards, win, [{ email: "ada@x.test", name: "Ada" }]);
    assert.equal(rows[0].name, "Up for grabs");
    assert.deepEqual(rows[0].due.map((c) => c.id), [1]);
    assert.deepEqual(rows.find((r) => r.email === "ada@x.test").due.map((c) => c.id), [2]);
    assert.equal(totals.due, 2);
    const week = periodRows(cards, periodWindow("week", new Date(2026, 11, 11)), []);
    assert.equal("due" in week.totals, false, "the week view is unchanged");
    assert.match(read("components/ops/WorkViews.jsx"), /\{ key: "due", label: "Due today or overdue" \}/);
  });

  it("L-3 the host card: Lost in one pipeline, Automation and Demo steps", () => {
    const ho = read("components/work/HostOverview.jsx");
    assert.match(ho, /data-lost-in=\{row\.pipeline\} onClick=\{\(\) => pick\("lost"\)\}/);
    assert.match(ho, /<Box title="Automation"><CardAutomations recordId=\{record\.id\} \/><\/Box>/);
    // TEST-MOD #4847 M28: the Demo steps box is gone; a demo's Confirm and Reconfirm are Work cards in
    // the host card's Tasks and plans (issue4847_demo_tasks.implementor.test.js pins them).
    assert.doesNotMatch(ho, /DemoSteps/);
    const ca = read("components/work/CardAutomations.jsx");
    assert.match(ca, /crm\.fetchAutomationSends\(null, recordId, 50\)/);
    assert.doesNotMatch(ca, /export function DemoSteps/);
    assert.match(read("services/crmService.js"), /supabase\.rpc\("crm_record_demo_steps"/);
  });

  it("L-4 Team dashboard sets the weekly call target with a reason", () => {
    assert.match(read("pages/TeamDashboardPage.jsx"), /<CallTargets \/>/);
    assert.match(read("components/work/CallTargets.jsx"), /crm\.setCallTarget\(email, Number\(value\), reason\)/);
    assert.match(read("services/crmService.js"), /supabase\.rpc\("outreach_call_target_set"/);
  });

  it("L-5 Forms: Copy link and the tagged link", () => {
    assert.equal(formLink("supper-club"), "https://usemingla.com/apply/supper-club");
    assert.equal(campaignSlug(" Lagos December! "), "lagos-december");
    assert.equal(taggedLink("supper-club", "instagram", "Lagos December"), "https://usemingla.com/apply/supper-club?utm_source=instagram&utm_medium=social&utm_campaign=lagos-december");
    assert.equal(taggedLink("supper-club", "nowhere", "x"), "");
    const tab = read("components/forms/OwnPageTab.jsx");
    assert.match(tab, /data-copy-form-link=""/);
    assert.match(tab, /data-copy-tagged-link=""/);
    assert.match(read("pages/FlowsPage.jsx"), /<CopyFormLink slug=\{f\.key\} \/>/);   // #4847 S6: the list is Flows
  });
});
