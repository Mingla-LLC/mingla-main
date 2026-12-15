// Issue #4847 P9 (Seth's walkthrough, 11 Dec 2026) — implementor suite.
//
// MINGLA-INVARIANT: I-ADMIN-INBOX-NAMES-CARD-ALERTS | issue #4847 | A Work board alert told through the team path
//   (a host's WhatsApp reply, a missed call, an A lead, a task) is never shown as "A teammate mentioned you": it
//   names the card and the channel ("Harmattan Night Market replied on WhatsApp") and opens that card.
// MINGLA-INVARIANT: I-ADMIN-WORK-ONE-SCREEN | issue #4847 | Work and Messages are marked data-fit-view: the shell
//   gives them exactly the screen (globals.css) and they scroll inside their own boxes. The browser check is
//   issue4847_work_fits_screen.browser.test.mjs.
// MINGLA-INVARIANT: I-ADMIN-STAGE-EDITS-ONE-PATH | issue #4847 | the Pipeline column menu and Work › Settings ›
//   Stages edit stages through the same sheet (StageSheet) and rules (lib/stageEdits): Live, legacy stages and
//   states are renamed only; a move sends every stage once.
//
//   M  Messages: card alerts, assignments and the panel target (lib/messagesModel)
//   S  stage rules (lib/stageEdits) and the automations a stage starts (lib/automationModel)
//   F  the filter row's fold (lib/fitRow)
//   W  the source: Work and Messages fit the screen, Messages has no page header, the board has its menus
//
// FAILS-ON-REVERT: delete the card-alert branch in mentionRow (lib/messagesModel.js) and M-1 to M-4 fail
// ("A teammate mentioned you"); delete stageOrderAfterMove's full-list order and S-3 fails.
//
// Run: node --test src/__tests__/issue4847_p9_fit.implementor.test.js (from mingla-admin). Hermetic.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cardAlertWords, notificationGroups, rowTarget } from "../lib/messagesModel.js";
import { afterOptions, defaultAfter, stageAbilities, stageAutomationsHref, stageOrderAfterMove } from "../lib/stageEdits.js";
import { blankAutomation, startsOnStage } from "../lib/automationModel.js";
import { fitCount } from "../lib/fitRow.js";
import { transcriptLines } from "../lib/transcriptLines.js";
import { historyDetail, historyWhat, withoutRawIds } from "../lib/channelsModel.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

const CARD = "6856cea6-494e-4099-b892-609baba498bd";
const reply = (over = {}) => ({
  id: "m1", kind: "mention", source_kind: "crm_record", event_kind: "alert", actor_name: "A teammate",
  body_excerpt: "Hi! Saw your message. Can we do a quick call Thursday?", deep_link: `https://admin.usemingla.com/#/hosts?card=${CARD}`,
  created_at: "2026-12-11T10:00:00Z", read_at: null,
  crm: { alert_kind: "follow_up", verb: "whatsapp", title: "Reply on WhatsApp: Harmattan Night Market", record_id: CARD, record_name: "Harmattan Night Market", pipeline: "hosts" },
  ...over,
});
const rowsOf = (inbox, filter = "you") => notificationGroups(inbox, filter).flatMap((g) => g.rows);

describe("M: Messages names a card alert for what it is", () => {
  it("M-1 a host's WhatsApp reply reads as a reply from that card, on WhatsApp", () => {
    const [row] = rowsOf({ mentions: [reply()] });
    assert.equal(row.title, "Harmattan Night Market replied on WhatsApp");
    assert.equal(row.label, "WhatsApp reply");
    assert.equal(row.sourceWords, "WhatsApp");
    assert.equal(row.detail, "Hi! Saw your message. Can we do a quick call Thursday?");
    assert.doesNotMatch(`${row.title} ${row.label}`, /mentioned you|teammate/i);
  });
  it("M-2 two replies on one card are one row with +1 more; it opens the host card as a panel", () => {
    const rows = rowsOf({ mentions: [reply(), reply({ id: "m2", body_excerpt: "Perfect, talk then." })] });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].more.length, 1);
    assert.deepEqual(rowTarget(rows[0]), { panel: { kind: "host", id: CARD } });
  });
  it("M-3 an older server without the crm key still never says mentioned you, and finds the card in the link", () => {
    const [row] = rowsOf({ mentions: [reply({ crm: undefined })] });
    assert.equal(row.title, "A card needs you");
    assert.equal(row.recordId, CARD);
    assert.doesNotMatch(row.label, /Mentioned/);
  });
  it("M-4 a missed WhatsApp call, an A lead and a task say what they are", () => {
    assert.equal(cardAlertWords(reply({ crm: { alert_kind: "missed_wa_call", record_name: "Lantern Room" } })).title, "Missed WhatsApp call from Lantern Room");
    assert.equal(cardAlertWords(reply({ crm: { alert_kind: "a_lead", title: "A lead: Lantern Room", record_name: "Lantern Room" } })).label, "A lead");
    assert.equal(cardAlertWords(reply({ crm: { alert_kind: "task", title: "Build page: all five uploads are in for Lantern Room" } })).title, "Build page: all five uploads are in for Lantern Room");
  });
  it("M-5 an assignment reads as one, and a real mention still reads as a mention", () => {
    const rows = rowsOf({ mentions: [
      { id: "a1", kind: "mention", source_kind: "crm_record", event_kind: "assigned", actor_name: "Bola", body_excerpt: "Bola gave you Lantern Room.", created_at: "2026-12-11T09:00:00Z", read_at: null, deep_link: "https://admin.usemingla.com/#/work-board?view=next_up" },
      { id: "n1", kind: "mention", source_kind: "work_card", event_kind: "mention", actor_name: "Kemi", body_excerpt: "@you look", card_id: "c1", created_at: "2026-12-11T08:00:00Z", read_at: null },
    ] });
    assert.equal(rows.find((r) => r.key === "m-a1").label, "Assigned to you");
    assert.equal(rows.find((r) => r.key === "m-n1").title, "Kemi mentioned you");
  });
});

// The board's shape (crm_pipeline_def) for Hosts.
const HOSTS = [
  { id: "prospect", label: "New lead" }, { id: "contacted", label: "Reaching out", proof: "first_touch" },
  { id: "replied", label: "Replied", legacy: true, shown_in: "contacted" }, { id: "meeting", label: "Demo booked", proof: "linked_demo" },
  { id: "demo_held", label: "Demo held", proof: "demo_held" }, { id: "setup", label: "Setting up", proof: "demo_outcome_yes" },
  { id: "onboarded", label: "Onboarded", legacy: true, shown_in: "setup" }, { id: "live", label: "Live", auto: true, proof: "brand_on_sale" },
  { id: "first_sale", label: "First sale", proof: "first_paid_order" }, { id: "selling", label: "Selling", proof: "first_paid_order" },
  { id: "lost", label: "Lost", kind: "state", terminal: true },
];

describe("S: stages from the board follow the S35 rules", () => {
  it("S-1 Live (automatic), a legacy stage and Lost are renamed only, and say why", () => {
    for (const id of ["live", "replied", "lost"]) {
      const a = stageAbilities(HOSTS, id);
      assert.deepEqual([a.rename, a.left, a.right, a.proof], [true, false, false, false], id);
      assert.ok(a.why.length > 0, id);
    }
  });
  it("S-2 a plain stage moves both ways and takes a proof rule; the first cannot go left, and nothing swaps past Live", () => {
    assert.deepEqual(Object.values(stageAbilities(HOSTS, "demo_held")).slice(0, 4), [true, true, true, true]);
    assert.equal(stageAbilities(HOSTS, "prospect").left, false);
    assert.equal(stageAbilities(HOSTS, "setup").right, false, "Live is to its right");
    assert.equal(stageAbilities(HOSTS, "first_sale").left, false, "Live is to its left");
  });
  it("S-3 a move sends every stage once, swapping only the two columns (legacy and Lost keep their places)", () => {
    const ids = stageOrderAfterMove(HOSTS, "demo_held", -1);
    assert.deepEqual(ids, ["prospect", "contacted", "replied", "demo_held", "meeting", "setup", "onboarded", "live", "first_sale", "selling", "lost"]);
    assert.equal(stageOrderAfterMove(HOSTS, "live", 1), null);
    assert.equal(stageOrderAfterMove(HOSTS, "prospect", -1), null);
  });
  it("S-4 Settings' shape (status, kind, auto) reads the same", () => {
    const admin = HOSTS.map((s) => ({ ...s, status: s.legacy ? "legacy" : "active", kind: s.kind || "stage", legacy: undefined }));
    assert.deepEqual(stageOrderAfterMove(admin, "demo_held", 1), ["prospect", "contacted", "replied", "meeting", "setup", "demo_held", "onboarded", "live", "first_sale", "selling", "lost"]);
  });
  it("S-5 + Add stage goes after the last column by default and never after Lost or a legacy stage", () => {
    assert.equal(defaultAfter(HOSTS), "selling");
    assert.deepEqual(afterOptions(HOSTS).map((o) => o.value), ["prospect", "contacted", "meeting", "demo_held", "setup", "live", "first_sale", "selling"]);
  });
  it("S-6 Automations for this stage: filtered to Stage entered on that stage, and + New starts there", () => {
    assert.equal(stageAutomationsHref("hosts", "demo_held"), "#/automations?starts=stage_entered&pipeline=hosts&stage=demo_held");
    const list = [
      { id: "a", trigger: { kind: "stage_entered", pipeline: "hosts", stage: "demo_held" } },
      { id: "b", trigger: { kind: "stage_entered", pipeline: "creators", stage: "demo_held" } },
      { id: "c", trigger: { kind: "grade_set", grade: "A" } },
    ];
    assert.deepEqual(startsOnStage(list, "hosts", "demo_held").map((a) => a.id), ["a"]);
    assert.deepEqual(blankAutomation("stage_entered", { pipeline: "creators", stage: "posted" }).trigger, { kind: "stage_entered", pipeline: "creators", stage: "posted" });
    assert.deepEqual(blankAutomation("stage_entered").trigger, { kind: "stage_entered", pipeline: "hosts", stage: "contacted" });
  });
});

describe("F: the filter row folds what does not fit", () => {
  it("F-1 everything fits: all drawn, no Filters button", () => {
    assert.equal(fitCount([100, 80, 80], 300, 90, 6), 3);
  });
  it("F-2 too wide: the leading controls that fit beside Filters", () => {
    assert.equal(fitCount([176, 90, 90, 90, 90], 400, 92, 6), 2);
    assert.equal(fitCount([176, 90], 120, 92, 6), 0);
  });
});

describe("W: Work and Messages are one fixed screen", () => {
  const css = read("globals.css");
  const work = read("pages/WorkBoardPage.jsx");
  const msgs = read("pages/MessagesPage.jsx");
  const pipe = read("components/work/PipelineView.jsx");
  it("W-1 the shell gives a data-fit-view page exactly the screen; its wrappers pass the height down", () => {
    assert.match(css, /\[data-workspace-view\]:has\(\[data-fit-view\]\) \{[^}]*flex: 1 1 0%;[^}]*overflow: hidden;/);
    assert.match(css, /\[data-workspace-frame\] :where\(\*\):has\(\[data-fit-view\]\) \{[^}]*min-height: 0;/);
    assert.match(read("components/layout/AppShell.jsx"), /data-workspace-frame=""/);
  });
  it("W-2 Work is a fit view; its views scroll inside themselves, not the page", () => {
    assert.match(work, /data-work-page=\{view\.view\} data-fit-view=""/);
    assert.doesNotMatch(work, /data-wide-view/);
    assert.match(pipe, /data-board-scroll="" className="relative min-h-0 min-w-0 flex-1 overflow-x-auto overflow-y-hidden/);
    assert.match(pipe, /data-column-body="" className="relative flex min-h-0 flex-1 flex-col gap-1\.5 overflow-y-auto/);
  });
  it("W-3 Messages has no page header, fills the screen edge to edge, and lists its inboxes beside the list", () => {
    assert.doesNotMatch(msgs, /PageHeader/);
    assert.match(msgs, /data-fit-view="" data-bleed=""/);
    assert.match(msgs, /aria-label="Inboxes"/);
  });
  it("W-4 the board has a menu on every column and ends in + Add stage, through the shared sheet", () => {
    assert.match(pipe, /<ColumnMenu pipeline=\{pipeline\} stage=\{c\}/);
    assert.match(pipe, /data-add-stage=""/);
    assert.match(pipe, /<StageSheet /);
    assert.match(read("pages/WorkSettingsPage.jsx"), /<StageSheet /);
    assert.match(read("services/crmService.js"), /supabase\.rpc\("crm_stage_set_proof"/);
  });
});

// #4847 P9, Seth's card-panel feedback (11 Dec): the transcript, one History, the uploader.
describe("C: the card panel", () => {
  const read2 = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
  it("C-1 a transcript reads as Host and Mingla lines; an unlabelled line continues the turn", () => {
    assert.deepEqual(transcriptLines("Host: yes, set us up.\nMingla: Great, I will send the form\nby email today.\n\nhost: thanks"), [
      { speaker: "Host", text: "yes, set us up." },
      { speaker: "Mingla", text: "Great, I will send the form by email today." },
      { speaker: "Host", text: "thanks" },
    ]);
    assert.deepEqual(transcriptLines(""), []);
  });
  it("C-2 Read transcript is one toggle on every call row: collapsed first, aria-expanded, a 320px box", () => {
    const row = read2("components/work/CallRow.jsx");
    assert.match(row, /aria-expanded=\{open \? "true" : "false"\}/);
    assert.match(row, /\{open \? "Hide transcript" : "Read transcript"\}/);
    assert.match(row, /useState\(false\)/);
    assert.match(row, /max-h-\[320px\][^"]*overflow-y-auto/);
    for (const f of ["components/work/CallRow.jsx", "components/work/CallsView.jsx", "components/work/NextUp.jsx"]) assert.match(read2(f), /<TranscriptToggle callId=/, f);
  });
  it("C-3 History replaces Activity: one composer, one list, no second note box, no raw ids", () => {
    const panel = read2("components/crm/RecordPanel.jsx");
    assert.doesNotMatch(panel, /aria-label="Activity"|Add a note for the team|<ActivityLog|ACTIVITY_FILTERS/);
    assert.equal((panel.match(/<LogForm /g) || []).length, 1);
    // #4847 M38: History opens an email's thread beside the card (onOpenSide).
    assert.match(panel, /<HistorySection recordId=\{record\.id\} tick=\{[^}]+\} embedded onOpenSide=\{onOpenSide\} \/>/);
    assert.equal(fs.existsSync(path.join(SRC, "components/crm/ActivityLog.jsx")), false);
    assert.equal(withoutRawIds("Message: wa:7a98e369-298d-49a8-9b1c-5fcd15f48a6f"), "Message:");
    assert.equal(historyDetail({ detail: "Sent wamid.HBgLMjM0ODAxMjM0NTY3FQIAERgSQ0 ok" }), "Sent ok");
    assert.equal(historyWhat({ kind: "touch", channel: "whatsapp", direction: "inbound", what: "Inbound whatsapp" }), "WhatsApp · they replied");
    assert.equal(historyWhat({ kind: "touch", channel: "phone", direction: "outbound", what: "Outbound phone" }), "Call · we called");
    assert.equal(historyWhat({ kind: "change", what: "file add" }), "File added");
  });
  it("C-4 Files and links: one drop line (Browse, Add link), a drag-over state, a moving bar while uploading, a list with remove", () => {
    const f = read2("components/ops/CardFiles.jsx");
    assert.match(f, /Drop files here or/);
    assert.match(f, />Browse<\/button>/);
    assert.match(f, /data-over=\{over \? "true" : "false"\}/);
    assert.match(f, /Drop to upload/);
    assert.match(f, /role="progressbar"/);
    assert.match(f, /<FileChip key=\{f\.id\}/);
    assert.doesNotMatch(f, /Drop files or click to upload|Add a link<\/button>/);
  });
});
