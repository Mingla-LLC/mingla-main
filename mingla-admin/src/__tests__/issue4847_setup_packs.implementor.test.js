// Issue #4847 B2 — setup packs and setup requests in Admin, pinned in source and in the pure model (CI has no browser).
//
//   S-1  the model: link and reminder lines, item sources, channel choices and their reasons, Send allowed only for a
//        live pack, a picked open channel, a From and no blank; review ticks (empty fields on, overwrites off) and the
//        Apply payload (only ticked fields, edited words, files by id); the pack editor's reorder, custom items, save shape
//   S-2  the card: the Setup strip in the slot under the tabbed box; Send setup request in the ⋯ menu, Next up and the
//        card email's templates; setup is a workspace and side panel kind (Review and apply)
//   S-3  Work › Settings › Setup packs: items, email words with {setup_link}, WhatsApp template states, reminders, preview,
//        publish with a note, history, Run reminders now
//   S-4  the services call the RPCs and the setup-request function by name; nothing writes a brand but setup_apply
//
// Run: node --test src/__tests__/issue4847_setup_packs.implementor.test.js (from mingla-admin).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CARD_EMAIL_TEMPLATES, CUSTOM_KINDS, SETUP_TOKENS, applyPayload, briefText, canSend, channelChoices, itemSource, itemsForSave,
  linkLine, moveItem, newCustomItem, reminderLine, sortTargets, startTicks, viaWords,
} from "../lib/setupModel.js";
import { WORKSPACE_KINDS, parsePanelValue } from "../lib/workspacePanels.js";
import { SIDE_KINDS } from "../lib/panelStack.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const PANEL = read("components/crm/RecordPanel.jsx");
const STRIP = read("components/setup/SetupStrip.jsx");
const SHEET = read("components/setup/SendSetupSheet.jsx");
const REVIEW = read("components/setup/SetupReviewPanel.jsx");
const PACKS = read("components/setup/SetupPacksSection.jsx");
const SERVICE = read("services/setupService.js");
const NEXT = read("components/work/NextUp.jsx");
const MAIL = read("components/work/CardEmailSheet.jsx");
const SETTINGS = read("pages/WorkSettingsPage.jsx");
const SIDE = read("components/panels/SidePanel.jsx");

const req = (over = {}) => ({ state: "sent", sent_via: ["email"], sent_at: "2026-12-03T10:00:00Z", days_left: 29, reminders_sent: 0, next_reminder_at: "2026-12-06T10:00:00Z", ...over });

describe("S-1 the setup model", () => {
  it("says the link's state in words", () => {
    assert.equal(linkLine(null), "No link yet. It works 30 days, no sign-in.");
    assert.equal(linkLine(req()), "Sent by email 3 Dec · not opened yet · expires in 29 days");
    assert.equal(linkLine(req({ state: "opened", first_opened_at: "2026-12-04T09:00:00Z", days_left: 1 })), "Opened 4 Dec · expires in 1 day");
    assert.equal(linkLine(req({ state: "expired", expires_at: "2026-12-01T09:00:00Z" })), "The link expired on 1 Dec. A new link stops the old one.");
    assert.equal(viaWords(["email", "whatsapp_manual"]), "email and WhatsApp (sent by hand)");
    assert.equal(reminderLine(req()), "Reminder 6 Dec");
    assert.equal(reminderLine(req({ reminders_sent: 1, last_reminder_at: "2026-12-06T10:00:00Z", next_reminder_at: "2026-12-10T10:00:00Z" })), "Reminder 1 sent 6 Dec · next 10 Dec");
    assert.equal(reminderLine(req({ state: "done" })), "");
  });
  it("says where an item came from", () => {
    assert.equal(itemSource({ done: true, source: "link", at: "2026-12-04T09:00:00Z" }), "From link · 4 Dec");
    assert.equal(itemSource({ done: true, source: "on_mingla", source_words: "On Mingla" }), "On Mingla");
    assert.equal(itemSource({ done: true, source: "whatsapp_reply", source_words: "WhatsApp reply" }), "WhatsApp reply");
    assert.equal(itemSource({ done: false, asked: true }), "Waiting");
    assert.equal(itemSource({ done: false, skipped: true }), "Skipped");
    assert.deepEqual(sortTargets({ items: [{ key: "logo", label: "Logo", file_target: true }, { key: "about", label: "About", file_target: false }] }), [{ key: "logo", label: "Logo" }]);
  });
  it("offers a channel only when it can go, and says why not", () => {
    const blocked = channelChoices({ email: { ok: false, why: "This card has no email address." }, whatsapp: { ok: false, manual: true, why: "WhatsApp isn't switched on yet." } });
    assert.deepEqual(blocked.email, { can: false, why: "This card has no email address." });
    assert.equal(blocked.whatsapp.can, true);
    assert.equal(blocked.whatsapp.manual, true);
    const channels = { email: { ok: true }, whatsapp: { ok: false, manual: false, why: "They sent STOP on WhatsApp." } };
    const pack = { id: "p", draft_only: false };
    assert.equal(canSend({ pack, channels, picked: ["email"], blanks: [], from: "a@usemingla.com" }), true);
    assert.equal(canSend({ pack, channels, picked: ["email"], blanks: ["first_name"], from: "a@usemingla.com" }), false, "a blank blocks Send");
    assert.equal(canSend({ pack, channels, picked: ["email"], blanks: [], from: "" }), false, "email needs a From");
    assert.equal(canSend({ pack, channels, picked: ["whatsapp"], blanks: [], from: "" }), false, "STOP blocks WhatsApp");
    assert.equal(canSend({ pack: { id: "p", draft_only: true }, channels, picked: ["email"], blanks: [], from: "a@usemingla.com" }), false, "a draft pack can't be sent");
  });
  it("starts the review with empty fields ticked and overwrites off, and applies only the ticked ones", () => {
    const changes = [
      { field: "bio", tick: true, overwrites: false, value: "Six courses.", new: "Six courses." },
      { field: "tagline", tick: false, overwrites: true, value: "New line", new: "New line" },
      { field: "logo", tick: true, overwrites: false, file_id: "f-1", new: "logo.png" },
      { field: "address", tick: true, overwrites: false, value: { text: "12 Demo Road" }, new: "12 Demo Road" },
    ];
    const ticks = startTicks(changes);
    assert.deepEqual(ticks, { bio: true, tagline: false, logo: true, address: true });
    assert.deepEqual(applyPayload(changes, ticks, { bio: "Six courses, edited." }), [
      { field: "bio", value: "Six courses, edited." }, { field: "logo", file_id: "f-1" }, { field: "address", value: "12 Demo Road" },
    ]);
    assert.equal(briefText("Lantern Room", [{ label: "Tables", text: "Seats 2, How many 6" }, { label: "Menu", files: 1 }]),
      "Build brief: Lantern Room\n- Tables: Seats 2, How many 6\n- Menu: 1 file in the Library");
  });
  it("edits a pack: reorder within a section, custom items, the save shape", () => {
    const items = [{ key: "logo", section: "page" }, { key: "about", section: "page" }, { key: "menu", section: "offering" }];
    assert.deepEqual(moveItem(items, "about", -1).map((i) => i.key), ["about", "logo", "menu"]);
    assert.deepEqual(moveItem(items, "about", 1).map((i) => i.key), ["logo", "about", "menu"], "never crosses into another section");
    const c = newCustomItem("Parking spaces", "number", "page");
    assert.equal(c.key, "custom_parking_spaces");
    assert.equal(CUSTOM_KINDS.includes("pointer"), false, "a custom item is never a pointer");
    assert.deepEqual(itemsForSave([{ key: "logo", required: true, off: false, label: "Logo", kind: "file" }, c]), [
      { key: "logo", required: true, off: false },
      { key: "custom_parking_spaces", custom: true, section: "page", label: "Parking spaces", hint: null, example: null, kind: "number", options: {}, required: false, off: false },
    ]);
    assert.ok(SETUP_TOKENS.some((t) => t.value === "{setup_link}"));
    assert.deepEqual(CARD_EMAIL_TEMPLATES.map((t) => t.id), ["setup_request"]);
  });
});

describe("S-2 the card", () => {
  it("draws the Setup strip in the slot under the tabbed box", () => {
    assert.match(PANEL, /data-setup-slot="[^"]*"[^>]*>\s*<SetupStrip record=\{record\}/);
    assert.match(STRIP, /record\.stage/);
    assert.match(STRIP, /It’s the…/);
    assert.match(STRIP, /Review and apply/);
    assert.match(STRIP, /New link/);
    assert.match(STRIP, /Copy setup link/);
  });
  it("opens Send setup request from the ⋯ menu, Next up and the card email's templates", () => {
    assert.match(PANEL, /Send setup request…/);
    assert.match(PANEL, /askSetupSend\(record\.id\)/);
    assert.match(NEXT, /send_setup/);
    assert.match(NEXT, /review_setup/);
    assert.match(NEXT, /ws\.open\(\{ kind: "setup", id: item\.record_id \}\)/);
    assert.match(NEXT, /data-build-brief/);
    // #4847 M40: the template loads into the card email itself (editable), and sends through setup-request.
    assert.match(MAIL, />Template\n/);
    assert.match(MAIL, /None, write it yourself/);
    assert.match(MAIL, /sendSetupRequest\(\{ recordId, packId: setup\.pack\.id, channels: \["email"\]/);
    assert.ok(!/askSetupSend/.test(MAIL), "choosing the template no longer closes the sheet");
  });
  it("Review and apply is a workspace and side panel kind", () => {
    assert.ok(WORKSPACE_KINDS.includes("setup"));
    assert.ok(SIDE_KINDS.includes("setup"));
    assert.deepEqual(parsePanelValue("setup:4847b2a0-0000-4000-a000-00000000000a"), { kind: "setup", id: "4847b2a0-0000-4000-a000-00000000000a", collapsed: false });
    assert.match(SIDE, /case "setup"/);
    assert.match(REVIEW, /Undo last apply/);
    assert.match(REVIEW, /would replace · off/);
  });
  it("the sheet blocks Send on a blank, a draft pack or a blocked channel and uses a send key", () => {
    assert.match(SHEET, /canSend\(/);
    assert.match(SHEET, /const \[sendKey\] = useState\(\(\) => blockId\(\)\)/);
    assert.match(SHEET, /<EmailPreviewPane [\s\S]*whatsapp=\{whatsapp\}/, "Desktop, Mobile and WhatsApp in the shared pane");
    assert.match(SHEET, /Open in WhatsApp/);
    assert.match(SHEET, /Makes a new link \(the old one stops\)/);
  });
});

describe("S-3 Work › Settings › Setup packs", () => {
  it("is a Work settings tab with the editor, publish and the reminder run", () => {
    assert.match(SETTINGS, /\["setup", "Setup packs"\]/);
    assert.match(SETTINGS, /<SetupPacksSection \/>/);
    for (const w of ["Add standard item", "Add custom item", "Before the button", "After the button", "Approval state", "Reminder days", "Published versions", "Run reminders now", "Save draft"]) {
      assert.ok(PACKS.includes(w), w);
    }
    assert.match(PACKS, /Publish v\{nextVersion\}/);
    assert.match(PACKS, /never collected/);
  });
});

describe("S-4 the services", () => {
  it("calls the RPCs and the function by name; only setup_apply writes a brand", () => {
    for (const rpc of ["setup_packs_list", "setup_pack_get", "setup_pack_save", "setup_pack_publish", "setup_template_set_state", "setup_strip", "setup_link_renew", "setup_sort_file", "setup_review_get", "setup_apply_undo"]) {
      assert.ok(SERVICE.includes(`"${rpc}"`), rpc);
    }
    assert.match(SERVICE, /functions\/v1\/setup-request/);
    for (const a of ["preview", "send", "apply", "sweep", "pack_preview"]) assert.ok(SERVICE.includes(`action: "${a}"`), a);
    assert.doesNotMatch(SERVICE + REVIEW, /from\("brands"\)/);
  });
});
