// Issue #4847 M28 — a demo's "Confirm new demo" and "Reconfirm demo" are one Work card each, on the
// Work board and on the booking's host card (Tasks and plans). Pinned in source and in the pure
// model (CI has no browser).
//
//   D-1  the host card's Tasks and plans row: a small "Demo" tag and the call time (team time)
//   D-2  closing a demo task asks one choice (Confirmed / Moved / No answer), keeps the normal close
//        rules (proof, the watcher's confirm), then saves how it went; No answer offers a WhatsApp
//        (the host card's wa.me action, opened by a person, never sent by Mingla)
//   D-3  an unlinked demo task shows "Link to a host card" (the Demos host search, then the existing booking link)
//   D-4  the old Demo steps are gone from the host card's Demo section; the retired system rows and
//        the retired P7 move say so instead of offering anything
//
// Run: node --test src/__tests__/issue4847_demo_tasks.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEMO_OUTCOMES, demoCloseProblem, demoTag, demoTaskLine, isDemoTask, outcomeHistoryWords, whatsappHref,
} from "../lib/demoTaskModel.js";
import { isRetiredSystem, statusOf } from "../lib/automationModel.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const TODO = read("components/crm/HostToDoSection.jsx");
const DETAIL = read("components/ops/WorkDetail.jsx");
const PROOF = read("components/ops/ProofForm.jsx");
const PANEL = read("components/crm/RecordPanel.jsx");
const AUTOS = read("components/work/CardAutomations.jsx");
const OPS = read("services/opsService.js");
const REVIEW = read("pages/WorkReviewPage.jsx");
const AUTOPAGE = read("pages/AutomationsPage.jsx");

const confirm = { booking_id: "b1", step: "confirm", call_at: "2030-03-06T20:30:00Z", time_zone: "America/New_York",
  time_label: "3:30 pm", when_label: "Wed 6 Mar, 3:30 pm", who: "Lantern Rooftop", record: { id: "r1", name: "Lantern Room" },
  can_link: false, outcome: null, phone: "+234 000 284 8001" };
const reconfirm = { ...confirm, step: "reconfirm" };

describe("#4847 M28 demo tasks", () => {
  it("D-1 the host card row shows a Demo tag and the call time", () => {
    assert.equal(demoTag(confirm).label, "Demo · 3:30 pm", "one short chip: the day is in the title already");
    assert.equal(demoTag(reconfirm).label, "Demo · 3:30 pm");
    assert.match(demoTag(confirm).help, /Demo call Wed 6 Mar, 3:30 pm \(team time\)/);
    assert.equal(demoTag({ booking_id: "b" }).label, "Demo", "no time known: the tag alone");
    assert.equal(demoTag(null), null);
    assert.equal(demoTag({}), null, "only a real demo (with its booking) is tagged");
    assert.equal(isDemoTask({ demo: confirm }), true);
    assert.equal(isDemoTask({ demo: null }), false);
    assert.match(TODO, /import \{ demoTag \} from "\.\.\/\.\.\/lib\/demoTaskModel";/);
    assert.match(TODO, /const demo = demoTag\(card\.demo\);/);
    assert.match(TODO, /\{demo && <span data-demo-tag="" data-demo-time=\{demo\.time \|\| undefined\} data-help=\{demo\.help\}[^>]*>\{demo\.label\}<\/span>\}/);
    assert.match(TODO, /\$\{demo \? "min-w-\[7rem\]" : ""\}/, "the title keeps room beside the tag");
  });

  it("D-2 closing asks how it went, keeps the close rules, writes History and offers WhatsApp after No answer", () => {
    assert.deepEqual(DEMO_OUTCOMES.map((o) => o.label), ["Confirmed", "Moved", "No answer"]);
    assert.equal(demoCloseProblem(confirm, ""), "Pick how it went: Confirmed, Moved or No answer.");
    assert.equal(demoCloseProblem(confirm, "moved"), "");
    assert.equal(demoCloseProblem(null, ""), "", "an ordinary card closes as before");
    assert.equal(outcomeHistoryWords("confirm", "confirmed"), "Confirmed the new demo: they're still coming.");
    assert.equal(outcomeHistoryWords("reconfirm", "confirmed"), "Reconfirmed the demo: they're still coming.");
    assert.equal(outcomeHistoryWords("reconfirm", "moved"), "Reconfirmed the demo: they asked to move it.");
    assert.equal(outcomeHistoryWords("reconfirm", "no_answer"), "Tried to reconfirm the demo: no answer.");
    assert.equal(whatsappHref("+234 000 284 8001"), "https://wa.me/2340002848001");
    assert.equal(whatsappHref(""), "", "no number, no WhatsApp button");
    // The close form: one choice for demo tasks only, then the usual proof form, held until picked.
    assert.match(DETAIL, /\{demo && \(\s*<fieldset data-demo-outcome=""/);
    assert.match(DETAIL, /role="radiogroup" aria-label="How did it go\?"/);
    assert.match(DETAIL, /DEMO_OUTCOMES\.map\(\(o\) => \(/);
    assert.match(DETAIL, /<ProofForm busy=\{busy === "close"\} disabled=\{locked\} blocked=\{demo \? demoCloseProblem\(demo, outcome\) : ""\}/);
    assert.match(PROOF, /if \(proof\.length && !blocked\) onSubmit\(proof, result\.trim\(\)\);/);
    assert.match(PROOF, /disabled=\{disabled \|\| busy \|\| proof\.length === 0 \|\| !!blocked\}/);
    // The normal close path is unchanged (moveWork / closeWork); how it went is saved after it.
    assert.match(DETAIL, /if \(demo && demoCloseProblem\(demo, outcome\)\) return;/);
    assert.match(DETAIL, /ops\.moveWork\(card\.id, to\.id, card\.revision, \{ proof, result: result \|\| null, closeChildren \}\)/);
    assert.match(DETAIL, /await ops\.demoOutcome\(card\.id, outcome\);/);
    assert.match(OPS, /export const demoOutcome = \(id, outcome\) => call\(\(\) => supabase\.rpc\("ops_work_demo_outcome", \{ p_card_id: id, p_outcome: outcome \}\)\);/);
    // No answer: a link the person opens. Mingla sends nothing.
    assert.match(DETAIL, /setAfterNoAnswer\(outcome === "no_answer" \? \{ href: whatsappHref\(demo\.phone\) \} : null\);/);
    assert.match(DETAIL, /<a href=\{afterNoAnswer\.href\} target="_blank" rel="noreferrer" data-demo-whatsapp=""[^>]*>Send a WhatsApp<\/a>/);
    assert.doesNotMatch(DETAIL, /whatsapp_send|sendWhatsApp/, "nothing is sent automatically");
  });

  it("D-3 an unlinked demo task offers Link to a host card, through the booking link", () => {
    assert.equal(demoTaskLine(confirm), "Confirm the new demo · call Wed 6 Mar, 3:30 pm (New York time)");
    assert.equal(demoTaskLine(reconfirm), "Reconfirm the demo · call Wed 6 Mar, 3:30 pm (New York time)");
    assert.match(DETAIL, /const demo = read\.data\?\.demo \|\| null;/);
    assert.match(DETAIL, /<section data-demo-task="" aria-label="Demo"/);
    assert.match(DETAIL, /\) : demo\.can_link \? \(\s*<Button[^>]*data-demo-link-host=""[\s\S]*?onClick=\{\(\) => setLinkingHost\(true\)\}>Link to a host card<\/Button>/);
    assert.match(DETAIL, /\{demo && linkingHost && \([\s\S]*?<RecordPicker kinds=\{DEMO_HOST_KIND\}/, "the Demos › Needs linking host search");
    assert.match(DETAIL, /const DEMO_HOST_KIND = \[\{ value: "host", label: "Host" \}\];/);
    assert.match(DETAIL, /await demoLink\(demo\.booking_id, pick\.id, "picked"\);/, "the existing booking -> card link (crm_demo_link)");
    assert.match(DETAIL, /<SideLink side=\{\{ kind: "host", id: demo\.record\.id \}\}/, "a linked task opens its host card");
  });

  it("D-4 Demo steps are gone from the host card; retired rows and the retired move say so", () => {
    assert.doesNotMatch(PANEL, /DemoSteps/, "the Demo section no longer lists demo steps");
    assert.doesNotMatch(AUTOS, /export function DemoSteps/, "the unused component is deleted");
    assert.doesNotMatch(AUTOS, /fetchDemoSteps/);
    assert.doesNotMatch(REVIEW, /<MoveTool title="Demo Work cards"/, "the retired P7 move is not offered");
    assert.equal(statusOf({ system: true, name: "Retired: Reconfirm demo is a Work card now", on: true }), "Retired");
    assert.equal(statusOf({ system: true, name: "Booking reminder: 2 hours before", on: true }), "On");
    assert.equal(isRetiredSystem({ system_key: "booking_confirmation" }), true);
    assert.equal(isRetiredSystem({ system_key: "booking_reminder_24h" }), false);
    assert.match(AUTOPAGE, /\{retired \? <Chip tone="plain">Retired<\/Chip> : <Chip tone="ink">Always on<\/Chip>\}/);
    assert.match(AUTOPAGE, /\{!retired && <button type="button" onClick=\{\(\) => setSaving\(true\)\}/);
  });
});
