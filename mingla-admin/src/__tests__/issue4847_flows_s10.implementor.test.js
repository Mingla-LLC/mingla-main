// Issue #4847 S10 — Admin side of "every free-tool report makes or matches a card".
//
//   T-1  Flows › Where it shows › Tool report follow-on: one row per free tool, saying whether it offers this flow,
//        another flow, or none; picking asks why and calls tool_follow_on_set (null to stop)
//   W-1  Work › Settings › Call schedule: the Review tool lead switch, off by default in words, owner/admin only,
//        a reason both ways (tool_cards_settings_set), and nothing turns it on by itself
//
// Run: node --test src/__tests__/issue4847_flows_s10.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toolFollowOnRows } from "../lib/flowsModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const FLOW = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

describe("#4847 S10 follow-on from a tool", () => {
  it("T-1 each tool says whether it offers this flow, another one, or none", () => {
    const rows = toolFollowOnRows({ tools: [
      { tool: "venues", tool_name: "Venue Website Grader", form_id: FLOW, flow_name: "Book a call" },
      { tool: "events", tool_name: "Event Turnout Predictor", form_id: OTHER, flow_name: "Events follow-on" },
      { tool: "trips", tool_name: "Quote Any Trip", form_id: null },
    ] }, FLOW);
    assert.deepEqual(rows.map((r) => [r.tool, r.mine, r.other]), [["venues", true, null], ["events", false, "Events follow-on"], ["trips", false, null]]);
    assert.equal(rows[0].words, "Offered after this tool's report");
    assert.equal(rows[1].words, "Now offers “Events follow-on”");
    assert.equal(rows[2].words, "Offers no flow");
    assert.deepEqual(toolFollowOnRows(null, FLOW), []);
  });
  it("T-1 the picker shows under Tool report follow-on, asks why, and sends this flow or nothing", () => {
    const tabs = read("components/flows/FlowTabs.jsx");
    assert.match(tabs, /hasEntry\(draft, "tool_report"\) && <ToolFollowOnPicker form=\{form\} canEdit=\{canEdit\} \/>/);
    const picker = read("components/flows/ToolFollowOnPicker.jsx");
    assert.match(picker, /<ReasonSheet/);
    assert.match(picker, /setToolFollowOn\(asking\.tool, asking\.on \? form\.id : null, reason\)/);
    assert.match(picker, /Never for a card marked Do not contact/);
    assert.match(read("services/flowsService.js"), /rpc\("tool_follow_on_set", \{ p_tool: tool, p_form_id: formId, p_reason: reason \}\)/);
  });
});

describe("#4847 S10 Review tool lead (Work › Settings)", () => {
  const src = read("components/work/ToolCardsSetting.jsx");
  it("W-1 the switch sits in the Call schedule tab and reads the server", () => {
    assert.match(read("pages/WorkSettingsPage.jsx"), /\{tab === "calls" && <ToolCardsSetting \/>\}/);
    assert.match(read("services/crmService.js"), /supabase\.rpc\("tool_cards_settings_get"\)/);
    assert.match(src, /const on = !!d\.next_action_on;/);
    assert.match(src, /\{on \? "Task on" : "No task"\}/);
  });
  it("W-1 both directions ask why; only the owner or an admin can press it", () => {
    assert.match(src, /onClick=\{\(\) => setAsking\(!on\)\}/);
    assert.match(src, /crm\.setToolCardsNextAction\(asking, reason\)/);
    assert.match(src, /disabled=\{!can\}/);
    assert.match(src, /Only the owner or an admin can change this\./);
    // No needReason={false}: the reason box is always there.
    assert.doesNotMatch(src, /needReason=\{false\}/);
    assert.match(read("services/crmService.js"), /rpc\("tool_cards_settings_set", \{ p_on: on, p_reason: reason \}\)/);
  });
});
